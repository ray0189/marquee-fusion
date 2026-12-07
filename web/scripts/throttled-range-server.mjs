// Local media server emulating a CDN: HTTP Range, per-request latency, a shared bandwidth cap and
// request accounting (GET /__stats, POST /__reset). Benchmark-only; serves bench-media/ and never
// talks to a provider. Usage: node scripts/throttled-range-server.mjs [port] [mbps] [latencyMs]
import { createServer } from "node:http";
import { appendFileSync, createReadStream, statSync } from "node:fs";
import { join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
const [port = 5190, mbps = 200, latency = 40] = process.argv.slice(2).map(Number);
const root = fileURLToPath(new URL("../bench-media/", import.meta.url));
let stats = { requests: 0, bytes: 0, ranges: [] };
let nextSlot = Date.now();
const bytesPerMs = mbps * 1e6 / 8 / 1000;
createServer((req, res) => {
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Range, Content-Type");
  res.setHeader("Access-Control-Expose-Headers", "Content-Range, Content-Length, Accept-Ranges");
  if (req.method === "OPTIONS") return res.end();
  if (req.url === "/__stats") return res.end(JSON.stringify({ ...stats, ranges: stats.ranges }));
  if (req.url === "/__report" && req.method === "POST") {
    let body = ""; req.on("data", d => body += d);
    return req.on("end", () => { appendFileSync(new URL("../bench-media/reports.jsonl", import.meta.url), body.trim() + "\n"); res.end("ok"); });
  }
  if (req.url === "/__reset") { stats = { requests: 0, bytes: 0, ranges: [] }; nextSlot = Date.now(); return res.end("ok"); }
  const file = join(root, normalize(decodeURIComponent(req.url.split("?")[0])).replace(/^(\.\.[/\\])+/, ""));
  let size; try { size = statSync(file).size; } catch { res.statusCode = 404; return res.end(); }
  if (req.method === "HEAD") {
    stats.requests++; stats.heads = (stats.heads ?? 0) + 1;
    res.writeHead(200, { "Content-Length": size, "Accept-Ranges": "bytes", "Content-Type": "application/octet-stream" });
    return void setTimeout(() => res.end(), latency);
  }
  const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
  const start = m ? +m[1] : 0, end = m && m[2] ? Math.min(+m[2], size - 1) : size - 1;
  stats.requests++; stats.ranges.push([start, end, Date.now()]);
  setTimeout(() => {
    res.writeHead(m ? 206 : 200, { "Content-Length": end - start + 1, "Accept-Ranges": "bytes", "Content-Type": "application/octet-stream",
      ...(m ? { "Content-Range": `bytes ${start}-${end}/${size}` } : {}) });
    const stream = createReadStream(file, { start, end, highWaterMark: 256 * 1024 });
    stream.on("data", chunk => {
      stats.bytes += chunk.length;
      const now = Date.now(); nextSlot = Math.max(nextSlot, now) + chunk.length / bytesPerMs;
      const wait = nextSlot - now;
      if (wait > 2) { stream.pause(); setTimeout(() => stream.resume(), wait); }
      res.write(chunk);
    });
    stream.on("end", () => res.end());
    req.on("close", () => stream.destroy());
  }, latency);
}).listen(port, "0.0.0.0", () => console.log(`range server :${port} ${mbps} Mb/s ${latency} ms`));
