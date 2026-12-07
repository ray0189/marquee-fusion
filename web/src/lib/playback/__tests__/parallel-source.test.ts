import { describe, expect, it } from "vitest";
import { ParallelReadAhead } from "../../fusion/parallel-source";

const SIZE = 64 * 1024;
const CHUNK = 4 * 1024;
const file = new Uint8Array(SIZE).map((_, i) => i % 251);

/** A server answering Range requests; `tweak` can rewrite an answer. */
function server(tweak?: (start: number, end: number, n: number) => Response | null) {
  const calls: Array<{ start: number; end: number; aborted: () => boolean }> = [];
  let open = 0, peak = 0;
  const fetcher = (async (_url: string, init: RequestInit) => {
    const [, a, b] = /bytes=(\d+)-(\d+)/.exec((init.headers as Record<string, string>).Range)!;
    const start = +a, end = +b + 1;
    calls.push({ start, end, aborted: () => !!init.signal?.aborted });
    open++; peak = Math.max(peak, open);
    await new Promise((r) => setTimeout(r, 5));
    open--;
    const custom = tweak?.(start, end, calls.length);
    if (custom) return custom;
    return new Response(file.slice(start, end), { status: 206, headers: { "content-range": `bytes ${start}-${end - 1}/${SIZE}`, etag: '"v1"' } });
  }) as unknown as typeof fetch;
  return { fetcher, calls, peak: () => peak };
}

const inner = () => {
  const reads: Array<[number, number]> = [];
  return { reads, src: { getSize: async () => SIZE, close() {}, read: async (o: number, l: number) => { reads.push([o, l]); return file.slice(o, o + l).buffer; } } };
};

async function playThrough(pr: ParallelReadAhead, from = 0, to = SIZE, step = 1024) {
  for (let o = from; o < to; o += step) {
    const got = new Uint8Array(await pr.read(o, Math.min(step, to - o)));
    expect(got).toEqual(file.slice(o, o + got.length)); // never a wrong byte, whatever path served it
  }
}

describe("parallel read-ahead", () => {
  it("serves sequential reads from verified parallel ranges, within the connection and memory limits", async () => {
    const s = server(), i = inner();
    const pr = new ParallelReadAhead(i.src, "u", { chunkBytes: CHUNK, maxBytes: 8 * CHUNK, fetcher: s.fetcher });
    await playThrough(pr);
    expect(pr.hits).toBeGreaterThan(pr.misses);
    expect(s.peak()).toBeLessThanOrEqual(8);
    expect(pr.heldBytes).toBeLessThanOrEqual(8 * CHUNK);
  });

  it("adds connections while that raises throughput", async () => {
    // Each range takes 20 ms however many run at once, so more connections means more bytes per second.
    const big = new Uint8Array(4 << 20).map((_, k) => k % 253), C = 32 << 10;
    const fetcher = (async (_u: string, init: RequestInit) => {
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec((init.headers as Record<string, string>).Range)!;
      await new Promise((r) => setTimeout(r, 20));
      return new Response(big.slice(+a, +b + 1), { status: 206, headers: { "content-range": `bytes ${a}-${b}/${big.length}` } });
    }) as unknown as typeof fetch;
    const src = { getSize: async () => big.length, close() {}, read: async (o: number, l: number) => big.slice(o, o + l).buffer };
    const pr = new ParallelReadAhead(src, "u", { chunkBytes: C, maxBytes: 64 * C, fetcher, adaptWindowMs: 60 });
    for (let o = 0; o < big.length; o += 8192) await pr.read(o, 8192);
    expect(pr.activeConnections).toBeGreaterThan(2);
    expect(pr.activeConnections).toBeLessThanOrEqual(8);
  });

  it("stays between 1 and 8 connections", () => {
    const pr = new ParallelReadAhead(inner().src, "u", { maxConnections: 20, minConnections: 0 });
    expect(pr.maxConnections).toBe(8);
    expect(pr.minConnections).toBe(1);
  });

  it("rejects a 200 (whole file) answer and switches the parallel path off", async () => {
    const s = server(() => new Response(file, { status: 200 })), i = inner();
    const pr = new ParallelReadAhead(i.src, "u", { chunkBytes: CHUNK, fetcher: s.fetcher });
    await playThrough(pr, 0, 16 * CHUNK);
    expect(pr.disabled).toMatch(/did not match/);
  });

  it("rejects a Content-Range for other bytes", async () => {
    const s = server((st, en) => new Response(file.slice(st, en), { status: 206, headers: { "content-range": `bytes ${st + 1}-${en}/${SIZE}` } }));
    const pr = new ParallelReadAhead(inner().src, "u", { chunkBytes: CHUNK, fetcher: s.fetcher });
    await playThrough(pr, 0, 16 * CHUNK);
    expect(pr.disabled).toMatch(/did not match/);
  });

  it("stops when the file's identity changes mid-play", async () => {
    const s = server((st, en) => st >= 8 * CHUNK ? new Response(file.slice(st, en), { status: 206, headers: { "content-range": `bytes ${st}-${en - 1}/${SIZE}`, etag: '"v2"' } }) : null);
    const pr = new ParallelReadAhead(inner().src, "u", { chunkBytes: CHUNK, fetcher: s.fetcher });
    await playThrough(pr);
    expect(pr.disabled).toMatch(/changed/);
  });

  it("backs off on a provider rate limit", async () => {
    let t = 0;
    let limited = false;
    const s = server((st) => !limited && st === CHUNK && (limited = true) ? new Response("slow down", { status: 429, headers: { "retry-after": "10" } }) : null);
    const pr = new ParallelReadAhead(inner().src, "u", { chunkBytes: CHUNK, fetcher: s.fetcher, now: () => t });
    await playThrough(pr, 0, 8 * CHUNK);
    expect(pr.activeConnections).toBeLessThan(4); // halved from the starting 4
    const before = s.calls.length;
    await playThrough(pr, 8 * CHUNK, 12 * CHUNK); // still paused: no new range requests
    expect(s.calls.length).toBe(before);
    t = 11_000;
    await playThrough(pr, 12 * CHUNK, SIZE);
    expect(s.calls.length).toBeGreaterThan(before);
  });

  it("cancels in-flight ranges on a seek and on close", async () => {
    const s = server();
    const pr = new ParallelReadAhead(inner().src, "u", { chunkBytes: CHUNK, maxBytes: 4 * CHUNK, fetcher: s.fetcher });
    await pr.read(0, 512); await pr.read(512, 512); await pr.read(1024, 512);
    const pending = s.calls.slice();
    await pr.read(SIZE - 1024, 512); // far seek
    expect(pending.some((c) => c.start >= 2 * CHUNK && c.aborted())).toBe(true);
    await pr.read(SIZE - 512, 256); await pr.read(SIZE - 256, 256);
    const inFlight = s.calls.slice(-1)[0];
    pr.close();
    expect(inFlight.aborted()).toBe(true);
    expect(pr.heldBytes).toBe(0);
  });
});

import { deliveryOf } from "../diagnostics";
describe("delivery diagnostics", () => {
  it("says whether media comes from the CDN or the relay, never showing the link", () => {
    expect(deliveryOf("/api/media/abc.def")).toBe("Server relay (fallback)");
    expect(deliveryOf("https://cdn.example/dl/1?exp=2")).toBe("Direct from provider CDN");
    expect(deliveryOf(undefined)).toBeUndefined();
  });
});

describe("stuck ranges", () => {
  it("a range that never finishes is cancelled and the wrapped source answers", async () => {
    const SIZE2 = 16 * 1024, C = 1024, data = new Uint8Array(SIZE2).map((_, k) => k % 7);
    const fetcher = ((_u: string, init: RequestInit) => new Promise((_res, rej) => {
      init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError")));
    })) as unknown as typeof fetch; // the relay accepts and never sends
    const src = { getSize: async () => SIZE2, close() {}, read: async (o: number, l: number) => data.slice(o, o + l).buffer };
    const pr = new ParallelReadAhead(src, "u", { chunkBytes: C, fetcher, chunkTimeoutMs: 30 });
    for (let o = 0; o < SIZE2; o += 512) expect(new Uint8Array(await pr.read(o, 512))).toEqual(data.slice(o, o + 512));
    expect(pr.disabled).toMatch(/repeated/);
  });
});

describe("no duplicate downloads", () => {
  it("plays a file through once: total bytes fetched stay at the file size, the wrapped stream is halted", async () => {
    const s = server(), i = inner();
    let halts = 0;
    const src = { ...i.src, haltStreaming: () => { halts++; } };
    const pr = new ParallelReadAhead(src, "u", { chunkBytes: CHUNK, maxBytes: 8 * CHUNK, fetcher: s.fetcher });
    await playThrough(pr);
    const fetched = s.calls.reduce((t, c) => t + (c.end - c.start), 0);
    const viaInner = i.reads.reduce((t, [, l]) => t + l, 0);
    expect(fetched + viaInner).toBeLessThanOrEqual(SIZE * 1.15); // only the two probe reads before engaging
    expect(halts).toBeGreaterThanOrEqual(1);
  });

  it("a timed-out piece is read once by the wrapped source, which is then halted", async () => {
    const i = inner();
    let halts = 0, stuck = true;
    const src = { ...i.src, haltStreaming: () => { halts++; } };
    const base = server().fetcher;
    const fetcher = ((u: string, init: RequestInit) => {
      const start = +/bytes=(\d+)/.exec((init.headers as Record<string, string>).Range)![1];
      if (start === 4 * CHUNK && stuck) {
        stuck = false;
        return new Promise((_r, rej) => init.signal?.addEventListener("abort", () => rej(new DOMException("aborted", "AbortError"))));
      }
      return base(u, init);
    }) as unknown as typeof fetch;
    const pr = new ParallelReadAhead(src, "u", { chunkBytes: CHUNK, maxBytes: 8 * CHUNK, fetcher, chunkTimeoutMs: 40 });
    await playThrough(pr);
    const innerBytes = i.reads.filter(([o]) => o >= 2 * CHUNK).reduce((t, [, l]) => t + l, 0);
    expect(innerBytes).toBeLessThanOrEqual(CHUNK); // just the stuck piece's bytes, nothing streamed ahead
    expect(halts).toBeGreaterThanOrEqual(2);
    expect(pr.disabled).toBeNull();
  });
});


describe("parallel read-ahead throughput", () => {
  it("reports measured bytes and a non-zero rate once ranges arrive", async () => {
    const { ParallelReadAhead } = await import("../../fusion/parallel-source");
    const size = 64 << 20;
    let clock = 0;
    const fetcher = (async (_u: string, init?: RequestInit) => {
      const [, a, b] = /bytes=(\d+)-(\d+)/.exec((init!.headers as Record<string, string>).Range)!;
      clock += 100;
      return new Response(new Uint8Array(+b - +a + 1), { status: 206, headers: { "content-range": `bytes ${a}-${b}/${size}` } });
    }) as typeof fetch;
    const inner = { read: async (_o: number, l: number) => new ArrayBuffer(l), getSize: async () => size, close() {} };
    const pr = new ParallelReadAhead(inner, "/api/media/x", { fetcher, now: () => clock, maxBytes: 32 << 20 });
    for (let o = 0; o < 16 << 20; o += 1 << 20) await pr.read(o, 1 << 20);
    expect(pr.bytesFetched).toBeGreaterThan(0);
    expect(pr.throughputBps).toBeGreaterThan(0);
  });
});

describe("one range transport budget", () => {
  it("splits one memory budget between the engine window and the read-ahead", async () => {
    const { rangeTransport } = await import("../../fusion/parallel-source");
    let innerMB = -1;
    const desktop = { userAgent: "Mozilla/5.0 (Windows NT 10.0)", maxTouchPoints: 0 };
    const t = rangeTransport((mb) => { innerMB = mb; return { read: async () => new ArrayBuffer(0), getSize: async () => 1, close() {} }; }, "/m", 64, desktop);
    expect(innerMB).toBe(40); // 160 / 4
    expect(t.parallel.maxBytes).toBe(120 << 20); // the rest, never more than the one budget
    const phone = { userAgent: "iPhone", maxTouchPoints: 5 };
    const p = rangeTransport((mb) => { innerMB = mb; return { read: async () => new ArrayBuffer(0), getSize: async () => 1, close() {} }; }, "/m", 24, phone);
    expect(innerMB + (p.parallel.maxBytes >> 20)).toBe(48);
  });
});
