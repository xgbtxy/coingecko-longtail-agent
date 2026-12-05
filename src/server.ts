import http from "node:http";
import { handleWeb, type ServerOpts } from "./app.js";

export type { ServerOpts };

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
      body = "";
      for await (const c of req) body += c;
    }
    const r = await handleWeb(new Request(url, { method: req.method, headers, body }), o);
    const outHeaders: Record<string, string> = {};
    r.headers.forEach((v, k) => { outHeaders[k] = v; });
    res.writeHead(r.status, outHeaders);
    res.end(await r.text());
  });
}
