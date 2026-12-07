import { MEMO_PROGRAM_ID } from "./memo.js";

const B58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const B58_MAP = new Map<string, bigint>(
  [...B58_ALPHABET].map((ch, idx) => [ch, BigInt(idx)]),
);

/** Solana network packet MTU limit for serialized transactions. */
export const SOLANA_PACKET_DATA_SIZE = 1232;

/** Encode raw bytes into Bitcoin/Solana Base58. */
export function encodeBase58(bytes: Uint8Array): string {
  if (bytes.length === 0) return "";
  let zeros = 0;
  while (zeros < bytes.length && bytes[zeros] === 0) zeros++;

  let num = 0n;
  for (const b of bytes) {
    num = (num << 8n) | BigInt(b);
  }

  const chars: string[] = [];
  while (num > 0n) {
    const rem = Number(num % 58n);
    chars.push(B58_ALPHABET[rem]);
    num /= 58n;
  }
  chars.reverse();
  return "1".repeat(zeros) + chars.join("");
}

/** Decode a Base58 string into raw bytes. Throws on any non-Base58 character. */
export function decodeBase58(input: string): Uint8Array {
  if (typeof input !== "string" || input.length === 0) {
    throw new Error("Base58 input must be a non-empty string");
  }
  let zeros = 0;
  while (zeros < input.length && input[zeros] === "1") zeros++;

  let num = 0n;
  for (let i = 0; i < input.length; i++) {
    const digit = B58_MAP.get(input[i]);
    if (digit === undefined) {
      throw new Error(`Invalid Base58 character "${input[i]}" at index ${i}`);
    }
    num = num * 58n + digit;
  }

  const tail: number[] = [];
  while (num > 0n) {
    tail.push(Number(num & 0xffn));
    num >>= 8n;
  }
  tail.reverse();

  const out = new Uint8Array(zeros + tail.length);
  for (let i = 0; i < tail.length; i++) {
    out[zeros + i] = tail[i];
  }
  return out;
}

/** Validate and decode a 32-byte Base58 Solana public key or blockhash. */
export function decodeSolanaPubkey(address: string): Uint8Array {
  if (typeof address !== "string") {
    throw new Error("Solana public key must be a Base58 string");
  }
  const clean = address.trim();
  if (!clean || clean !== address || clean.length < 32 || clean.length > 44) {
    throw new Error("Invalid Solana Base58 public key length");
  }
  const bytes = decodeBase58(clean);
  if (bytes.length !== 32) {
    throw new Error(`Invalid Solana Base58 public key (expected 32 bytes, got ${bytes.length})`);
  }
  return bytes;
}

export function isValidSolanaPubkey(address: string): boolean {
  try {
    return decodeSolanaPubkey(address).length === 32;
  } catch {
    return false;
  }
}

/** Encode an integer 0..65535 using Solana's short_vec (compact-u16) format. */
export function encodeCompactU16(value: number): Uint8Array {
  if (!Number.isInteger(value) || value < 0 || value > 0xffff) {
    throw new Error(`compact-u16 value out of range: ${value}`);
  }
  const out: number[] = [];
  let rem = value;
  for (;;) {
    let elem = rem & 0x7f;
    rem >>= 7;
    if (rem === 0) {
      out.push(elem);
      break;
    }
    elem |= 0x80;
    out.push(elem);
  }
  return Uint8Array.from(out);
}

/** Decode a Solana short_vec (compact-u16) integer starting at `offset`. */
export function decodeCompactU16(
  bytes: Uint8Array,
  offset = 0,
): { value: number; bytesRead: number } {
  let value = 0;
  let size = 0;
  for (;;) {
    if (offset + size >= bytes.length) {
      throw new Error("Unexpected end of buffer while reading compact-u16");
    }
    const elem = bytes[offset + size];
    if (size === 2 && (elem & 0xfc) !== 0) {
      throw new Error("compact-u16 overflow beyond u16 range");
    }
    value |= (elem & 0x7f) << (size * 7);
    size += 1;
    if ((elem & 0x80) === 0) {
      if (size > 1 && elem === 0) {
        throw new Error("Non-canonical overlong compact-u16 encoding");
      }
      break;
    }
    if (size >= 3) {
      throw new Error("compact-u16 exceeded maximum 3-byte representation");
    }
  }
  if (value > 0xffff) {
    throw new Error(`Decoded compact-u16 exceeds 65535: ${value}`);
  }
  return { value, bytesRead: size };
}

export function uint8ToBase64(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin);
}

export function base64ToUint8(base64: string): Uint8Array {
  const bin = atob(base64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

export function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function concatBytes(parts: readonly Uint8Array[]): Uint8Array {
  let total = 0;
  for (const p of parts) total += p.length;
  const out = new Uint8Array(total);
  let offset = 0;
  for (const p of parts) {
    out.set(p, offset);
    offset += p.length;
  }
  return out;
}

export interface BuildMemoTxInput {
  feePayer: string;
  recentBlockhash: string;
  memoUtf8: string;
  memoProgramId?: string;
}

/**
 * Serializes a 100% valid unsigned Solana Legacy Transaction (Base64) anchoring
 * a UTF-8 Memo v2 payload. Zero private keys: the 64-byte signature slot is all
 * zeros so the end-user's Blink/Action wallet signs and submits it directly.
 *
 * Wire layout:
 *   [compact-u16(1)][64 zero sig bytes]
 *   [header: 1, 0, 1]
 *   [compact-u16(2)][feePayer 32B][MemoSq4g... 32B]
 *   [recentBlockhash 32B]
 *   [compact-u16(1)][progIdx=1][compact-u16(0) accounts][compact-u16(len)][memo UTF-8 bytes]
 */
export function buildUnsignedMemoTransaction(input: BuildMemoTxInput): string {
  const programIdStr = input.memoProgramId ?? MEMO_PROGRAM_ID;
  const feePayerBytes = decodeSolanaPubkey(input.feePayer);
  const memoProgramBytes = decodeSolanaPubkey(programIdStr);
  if (bytesEqual(feePayerBytes, memoProgramBytes)) {
    throw new Error("feePayer cannot equal the Memo v2 program address");
  }
  const blockhashBytes = decodeSolanaPubkey(input.recentBlockhash);
  const memoBytes = new TextEncoder().encode(input.memoUtf8);
  if (memoBytes.length === 0 || memoBytes.length > 566) {
    throw new Error(`Memo UTF-8 byte length must be between 1 and 566 (got ${memoBytes.length})`);
  }

  const sigCount = encodeCompactU16(1);
  const emptySignature = new Uint8Array(64); // 64 zero bytes (unsigned slot)

  const header = Uint8Array.from([
    1, // numRequiredSignatures: feePayer
    0, // numReadonlySignedAccounts
    1, // numReadonlyUnsignedAccounts: Memo v2 program
  ]);
  const accountCount = encodeCompactU16(2);
  const ixCount = encodeCompactU16(1);
  const ixProgramIdIndex = Uint8Array.from([1]);
  const ixAccountsCount = encodeCompactU16(0);
  const ixDataLen = encodeCompactU16(memoBytes.length);

  const wire = concatBytes([
    sigCount,
    emptySignature,
    header,
    accountCount,
    feePayerBytes,
    memoProgramBytes,
    blockhashBytes,
    ixCount,
    ixProgramIdIndex,
    ixAccountsCount,
    ixDataLen,
    memoBytes,
  ]);

  if (wire.length > SOLANA_PACKET_DATA_SIZE) {
    throw new Error(`Serialized transaction (${wire.length}B) exceeds Solana MTU (${SOLANA_PACKET_DATA_SIZE}B)`);
  }
  return uint8ToBase64(wire);
}

export interface DecodedLegacyInstruction {
  programIdIndex: number;
  programId: string;
  accountKeyIndexes: number[];
  data: Uint8Array;
  dataUtf8: string;
}

export interface DecodedSolanaLegacyTx {
  byteLength: number;
  signatures: Uint8Array[];
  isUnsigned: boolean;
  header: {
    numRequiredSignatures: number;
    numReadonlySignedAccounts: number;
    numReadonlyUnsignedAccounts: number;
  };
  accountKeys: string[];
  accountKeyBytes: Uint8Array[];
  recentBlockhash: string;
  recentBlockhashBytes: Uint8Array;
  instructions: DecodedLegacyInstruction[];
}

/** Strictly decodes a Base64-encoded Solana Legacy Transaction back into structured fields. */
export function deserializeSolanaLegacyTx(base64Tx: string): DecodedSolanaLegacyTx {
  const bytes = base64ToUint8(base64Tx);
  let offset = 0;

  const sigCount = decodeCompactU16(bytes, offset);
  offset += sigCount.bytesRead;

  const signatures: Uint8Array[] = [];
  for (let i = 0; i < sigCount.value; i++) {
    if (offset + 64 > bytes.length) throw new Error("Truncated signature slot");
    signatures.push(bytes.slice(offset, offset + 64));
    offset += 64;
  }

  if (offset >= bytes.length) throw new Error("Missing Solana message header");
  if ((bytes[offset] & 0x80) !== 0) {
    throw new Error("Expected Legacy Solana message, found versioned message prefix");
  }
  if (offset + 3 > bytes.length) throw new Error("Truncated Solana message header");
  const header = {
    numRequiredSignatures: bytes[offset],
    numReadonlySignedAccounts: bytes[offset + 1],
    numReadonlyUnsignedAccounts: bytes[offset + 2],
  };
  offset += 3;

  if (header.numRequiredSignatures === 0) {
    throw new Error("Solana transaction requires at least 1 signature in header");
  }
  if (sigCount.value !== header.numRequiredSignatures) {
    throw new Error(
      `Signature count (${sigCount.value}) does not match header.numRequiredSignatures (${header.numRequiredSignatures})`,
    );
  }
  if (header.numReadonlySignedAccounts >= header.numRequiredSignatures) {
    throw new Error("header.numReadonlySignedAccounts must be less than header.numRequiredSignatures (feePayer must be writable)");
  }

  const acctCount = decodeCompactU16(bytes, offset);
  offset += acctCount.bytesRead;
  if (acctCount.value < header.numRequiredSignatures + header.numReadonlyUnsignedAccounts) {
    throw new Error(
      `Account key count (${acctCount.value}) is less than required signatures + readonly unsigned accounts (${header.numRequiredSignatures + header.numReadonlyUnsignedAccounts})`,
    );
  }
  const accountKeyBytes: Uint8Array[] = [];
  const accountKeys: string[] = [];
  for (let i = 0; i < acctCount.value; i++) {
    if (offset + 32 > bytes.length) throw new Error("Truncated account key table");
    const key = bytes.slice(offset, offset + 32);
    accountKeyBytes.push(key);
    accountKeys.push(encodeBase58(key));
    offset += 32;
  }

  if (offset + 32 > bytes.length) throw new Error("Truncated recentBlockhash");
  const recentBlockhashBytes = bytes.slice(offset, offset + 32);
  const recentBlockhash = encodeBase58(recentBlockhashBytes);
  offset += 32;

  const ixCount = decodeCompactU16(bytes, offset);
  offset += ixCount.bytesRead;
  const instructions: DecodedLegacyInstruction[] = [];
  const decoder = new TextDecoder("utf-8", { fatal: true });

  for (let i = 0; i < ixCount.value; i++) {
    if (offset >= bytes.length) throw new Error("Truncated instruction programIdIndex");
    const programIdIndex = bytes[offset++];
    if (programIdIndex >= accountKeys.length) {
      throw new Error(`Instruction programIdIndex ${programIdIndex} out of bounds (${accountKeys.length})`);
    }
    const ixAccLen = decodeCompactU16(bytes, offset);
    offset += ixAccLen.bytesRead;
    if (offset + ixAccLen.value > bytes.length) throw new Error("Truncated instruction accounts");
    const accountKeyIndexes: number[] = [];
    for (let j = 0; j < ixAccLen.value; j++) {
      const idx = bytes[offset++];
      if (idx >= accountKeys.length) {
        throw new Error(`Instruction account index ${idx} out of bounds (${accountKeys.length})`);
      }
      accountKeyIndexes.push(idx);
    }
    const dataLen = decodeCompactU16(bytes, offset);
    offset += dataLen.bytesRead;
    if (offset + dataLen.value > bytes.length) throw new Error("Truncated instruction data");
    const data = bytes.slice(offset, offset + dataLen.value);
    offset += dataLen.value;
    instructions.push({
      programIdIndex,
      programId: accountKeys[programIdIndex],
      accountKeyIndexes,
      data,
      dataUtf8: decoder.decode(data),
    });
  }

  if (offset !== bytes.length) {
    throw new Error(`Trailing ${bytes.length - offset} unexpected byte(s) after Solana Legacy Transaction`);
  }

  const isUnsigned = signatures.length > 0 && signatures.every((sig) => sig.every((b) => b === 0));
  return {
    byteLength: bytes.length,
    signatures,
    isUnsigned,
    header,
    accountKeys,
    accountKeyBytes,
    recentBlockhash,
    recentBlockhashBytes,
    instructions,
  };
}
