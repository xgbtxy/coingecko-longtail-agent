import http from "node:http";
import { handleWeb, type ServerOpts } from "./app.js";

export type { ServerOpts };

const MAX_HTTP_BODY_BYTES = 65_536;

export function createApp(o: ServerOpts) {
  return http.createServer(async (req, res) => {
    const url = `http://localhost${req.url ?? "/"}`;
    const headers = new Headers();
    for (const [k, v] of Object.entries(req.headers)) {
      if (typeof v === "string") headers.set(k, v);
      else if (Array.isArray(v)) headers.set(k, v.join(", "));
    }
    let body: string | undefined;
    if (req.method && !["GET", "HEAD"].includes(req.method)) {
      const chunks: Buffer[] = [];
      let total = 0;
      for await (const c of req) {
        const buf = Buffer.isBuffer(c) ? c : Buffer.from(c);
        total += buf.length;
        if (total > MAX_HTTP_BODY_BYTES) {
          res.writeHead(413, { "content-type": "application/json", "access-control-allow-origin": "*" });
          res.end(JSON.stringify({ error: "request body exceeds 64KB limit" }));
          return;
        }
        chunks.push(buf);
      }
      body = Buffer.concat(chunks).toString("utf8");
    }
    const r = await handleWeb(new Request(url, { method: req.method, headers, body }), o);
    const outHeaders: Record<string, string> = {};
    r.headers.forEach((v, k) => { outHeaders[k] = v; });
    res.writeHead(r.status, outHeaders);
    res.end(await r.text());
  });
}
