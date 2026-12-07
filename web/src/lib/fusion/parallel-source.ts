/** Adaptive parallel read-ahead in front of Movi's HttpSource.
 *
 * One HTTP connection through the media relay delivers 30–80 Mbps; a 4K remux needs 80+ (test instance:
 * 1 connection ≈ 32–80 Mbps, 8 ≈ 198 Mbps). Once the demuxer reads sequentially, the next stretch of the
 * file is fetched as byte ranges over 1–8 connections and served from memory. Seeks, probes and anything
 * this reader can't vouch for go to the wrapped HttpSource, unchanged.
 *
 * Every range is checked before use: HTTP 206, a Content-Range naming exactly the bytes asked for and the
 * file's known size, and the same file identity (ETag / Last-Modified) as the first answer. A mismatch,
 * repeated failures or a provider limit (429/503) shrink or switch off the parallel path; the wrapped
 * source always remains. Same URL, same bytes: no source, quality or file change.
 */

export interface RangeSource {
  read(offset: number, length: number): Promise<ArrayBuffer>;
  getSize(): Promise<number>;
  close(): void;
  /** Movi's HttpSource: stop its own sequential stream (it would download the same bytes again). */
  haltStreaming?(): void;
}

export interface ParallelOptions {
  chunkBytes?: number;
  minConnections?: number;
  maxConnections?: number;
  /** Most bytes held in memory (cached + in flight). */
  maxBytes?: number;
  fetcher?: typeof fetch;
  now?: () => number;
  /** A range that hasn't finished by then is cancelled and the wrapped source answers instead. */
  chunkTimeoutMs?: number;
  /** How long to measure before changing the connection count. */
  adaptWindowMs?: number;
}

interface Chunk { index: number; start: number; end: number; ctrl: AbortController; data: Promise<Uint8Array | null>; ready: Uint8Array | null }

const RATE_LIMITED = new Set([429, 503]);

export class ParallelReadAhead {
  private chunks = new Map<number, Chunk>();
  private lastEnd = -1;
  private streak = 0;
  private size = 0;
  private inflight = 0;
  private dead = false;
  private disabledReason: string | null = null;
  private identity: string | null = null;
  private pausedUntil = 0;
  private failures = 0;
  private engaged = false;
  // adaptation
  private connections: number;
  private windowStart = 0;
  private windowBytes = 0;
  private lastRate = 0;
  readonly chunkBytes: number;
  readonly minConnections: number;
  readonly maxConnections: number;
  readonly maxBytes: number;
  private adaptWindowMs: number;
  private chunkTimeoutMs: number;
  private fetcher: typeof fetch;
  private now: () => number;
  hits = 0;
  misses = 0;
  /** Bytes delivered by verified ranges, and the measured rate over the last few seconds (bits/s). */
  bytesFetched = 0;
  private rateSamples: { t: number; bytes: number }[] = [];

  constructor(private inner: RangeSource, private url: string, o: ParallelOptions = {}) {
    this.chunkBytes = o.chunkBytes ?? 4 << 20;
    this.minConnections = Math.max(1, o.minConnections ?? 1);
    this.maxConnections = Math.min(8, Math.max(this.minConnections, o.maxConnections ?? 8));
    this.maxBytes = Math.max(this.chunkBytes * 2, o.maxBytes ?? 96 << 20);
    this.connections = Math.min(this.maxConnections, Math.max(this.minConnections, 4));
    this.fetcher = o.fetcher ?? fetch.bind(globalThis);
    this.now = o.now ?? (() => performance.now());
    this.adaptWindowMs = o.adaptWindowMs ?? 1000;
    this.chunkTimeoutMs = o.chunkTimeoutMs ?? 15_000;
  }

  get activeConnections() { return this.connections; }
  get disabled() { return this.disabledReason; }
  get heldBytes() { return this.chunks.size * this.chunkBytes; }
  get throughputBps(): number {
    const t = this.now(), recent = this.rateSamples.filter((x) => t - x.t <= 5000);
    if (recent.length < 2) return 0;
    const span = Math.max(1000, t - recent[0].t);
    return (recent.slice(1).reduce((s, x) => s + x.bytes, 0) * 8 * 1000) / span;
  }

  private index(offset: number) { return Math.floor(offset / this.chunkBytes); }

  async read(offset: number, length: number): Promise<ArrayBuffer> {
    if (!this.size) this.size = await this.inner.getSize().catch(() => 0);
    const sequential = offset >= this.lastEnd && offset - this.lastEnd < this.chunkBytes;
    this.streak = sequential ? this.streak + 1 : 0;
    this.lastEnd = offset + length;
    if (!sequential) this.dropOutside(offset); // a seek: cancel what is no longer wanted
    const parallel = this.streak >= 2 && this.size > 0 && !this.disabledReason;
    if (parallel && !this.engaged) {
      this.engaged = true;
      this.inner.haltStreaming?.(); // the probe's stream would otherwise keep downloading what we now fetch
    }
    if (!parallel) this.engaged = false;
    if (parallel) {
      // The exact pieces this read needs come first, even past the connection count: never a second stream.
      if (this.now() >= this.pausedUntil) for (let i = this.index(offset); i <= this.index(offset + length - 1); i++) if (!this.chunks.has(i)) this.request(i);
      this.fill(offset);
    }
    const fromCache = await this.fromChunks(offset, length);
    if (fromCache) { this.hits++; return fromCache; }
    this.misses++;
    const bytes = await this.inner.read(offset, length);
    // Covering for a failed or timed-out piece: take the bytes, then stop the wrapped source streaming on
    // ahead in parallel with us (that would download the same stretch twice and hold it in a second buffer).
    if (parallel && !this.disabledReason) this.inner.haltStreaming?.();
    return bytes;
  }

  private async fromChunks(offset: number, length: number): Promise<ArrayBuffer | null> {
    if (length <= 0) return null;
    const first = this.index(offset), last = this.index(offset + length - 1);
    for (let i = first; i <= last; i++) {
      const c = this.chunks.get(i);
      if (!c || !(c.ready ?? (await c.data))) return null;
    }
    const out = new Uint8Array(length);
    let o = 0;
    for (let i = first; i <= last; i++) {
      const c = this.chunks.get(i);
      if (!c?.ready) return null; // dropped while waiting (seek or identity change)
      const from = Math.max(offset, c.start) - c.start;
      const to = Math.min(offset + length, c.end) - c.start;
      out.set(c.ready.subarray(from, to), o);
      o += to - from;
    }
    return o === length ? out.buffer : null;
  }

  /** Cancel and forget chunks outside [offset - 1 chunk, offset + memory budget). */
  private dropOutside(offset: number) {
    const lo = this.index(offset) - 1, hi = this.index(offset + this.maxBytes);
    for (const [k, c] of this.chunks) if (k < lo || k > hi) { c.ctrl.abort(); this.chunks.delete(k); }
  }

  private fill(offset: number) {
    if (this.dead || this.disabledReason || this.now() < this.pausedUntil) return;
    const keepFrom = this.index(offset) - 1;
    for (const [k, c] of this.chunks) if (k < keepFrom) { c.ctrl.abort(); this.chunks.delete(k); }
    const budgetChunks = Math.floor(this.maxBytes / this.chunkBytes);
    const stop = Math.min(this.size, offset + this.maxBytes);
    for (let i = this.index(offset); i * this.chunkBytes < stop; i++) {
      if (this.inflight >= this.connections || this.chunks.size >= budgetChunks) break;
      if (!this.chunks.has(i)) this.request(i);
    }
  }

  private disable(reason: string) {
    this.disabledReason = reason;
    for (const c of this.chunks.values()) c.ctrl.abort();
    this.chunks.clear();
  }

  /** More connections while that buys throughput; fewer when it doesn't or the provider pushes back. */
  private adapt(bytes: number) {
    const t = this.now();
    if (!this.windowStart) this.windowStart = t;
    this.windowBytes += bytes;
    const elapsed = t - this.windowStart;
    if (elapsed < this.adaptWindowMs || this.windowBytes < this.chunkBytes * 2) return;
    const rate = this.windowBytes / elapsed;
    if (rate > this.lastRate * 1.1 && this.connections < this.maxConnections) this.connections++;
    else if (rate < this.lastRate * 0.7 && this.connections > this.minConnections) this.connections--;
    this.lastRate = rate;
    this.windowStart = t;
    this.windowBytes = 0;
  }

  private backOff(retryAfter: string | null) {
    this.connections = Math.max(this.minConnections, Math.floor(this.connections / 2));
    const secs = Math.min(30, Math.max(2, Number(retryAfter) || 5));
    this.pausedUntil = this.now() + secs * 1000;
  }

  private request(i: number) {
    const start = i * this.chunkBytes, end = Math.min(this.size, start + this.chunkBytes);
    const ctrl = new AbortController();
    const chunk: Chunk = { index: i, start, end, ctrl, ready: null, data: Promise.resolve(null) };
    this.inflight++;
    // A stuck range must never freeze playback: cancel it, and the wrapped source reads those bytes itself.
    const timer = setTimeout(() => ctrl.abort("timeout"), this.chunkTimeoutMs);
    chunk.data = (async () => {
      try {
        const r = await this.fetcher(this.url, { headers: { Range: `bytes=${start}-${end - 1}` }, signal: ctrl.signal });
        if (RATE_LIMITED.has(r.status)) { this.backOff(r.headers.get("retry-after")); throw new Error("rate limited"); }
        const range = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(r.headers.get("content-range") ?? "");
        if (r.status !== 206 || !range || +range[1] !== start || +range[2] !== end - 1 || (range[3] !== "*" && +range[3] !== this.size)) {
          this.disable("range answer did not match the request");
          throw new Error("bad range");
        }
        const id = r.headers.get("etag") || r.headers.get("last-modified") || "";
        if (this.identity === null) this.identity = id;
        else if (id && this.identity && id !== this.identity) { this.disable("file changed on the server"); throw new Error("identity"); }
        const bytes = new Uint8Array(await r.arrayBuffer());
        if (bytes.byteLength !== end - start) throw new Error("short body");
        if (this.chunks.get(i) !== chunk) return null; // cancelled meanwhile
        chunk.ready = bytes;
        this.bytesFetched += bytes.byteLength;
        this.rateSamples = [...this.rateSamples.filter((x) => this.now() - x.t <= 5000), { t: this.now(), bytes: bytes.byteLength }];
        this.failures = 0;
        this.adapt(bytes.byteLength);
        return bytes;
      } catch {
        if (this.chunks.get(i) === chunk) this.chunks.delete(i); // the wrapped source answers instead
        if ((!ctrl.signal.aborted || ctrl.signal.reason === "timeout") && ++this.failures >= 4) this.disable("repeated range failures");
        return null;
      } finally {
        clearTimeout(timer);
        this.inflight--;
        if (!this.dead && this.streak >= 2) this.fill(Math.max(start, this.lastEnd));
      }
    })();
    this.chunks.set(i, chunk);
  }

  close() {
    this.dead = true;
    for (const c of this.chunks.values()) c.ctrl.abort();
    this.chunks.clear();
  }
}

/** Read-ahead memory: ~16 s of an 80 Mbps remux on desktop; phones keep it small (Safari evicts big tabs). */
export function parallelBudgetMB(device: { userAgent: string; maxTouchPoints: number }): number {
  const mobile = /iPhone|iPad|iPod|Android/i.test(device.userAgent) || (/Macintosh/i.test(device.userAgent) && device.maxTouchPoints > 1);
  return mobile ? 48 : 160;
}

/** Wrap an HttpSource: read() goes through the parallel read-ahead, every other member is the original. */
export function withParallelReadAhead<T extends RangeSource>(inner: T, url: string, o: ParallelOptions = {}): T & { parallel: ParallelReadAhead } {
  const pr = new ParallelReadAhead(inner, url, o);
  return new Proxy(inner, {
    get(target, prop) {
      if (prop === "parallel") return pr;
      if (prop === "read") return (offset: number, length: number) => pr.read(offset, length);
      if (prop === "close") return () => { pr.close(); target.close(); };
      const value = Reflect.get(target, prop, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) as T & { parallel: ParallelReadAhead };
}

/** The one range transport for both on-device lanes: the engine's own HttpSource (probes, seeks, cover for a
 * failed range) behind the parallel read-ahead, sharing ONE memory budget. The HttpSource keeps a small window;
 * the read-ahead gets the rest, so the two never hold the same stretch of film twice at full size. */
export function rangeTransport<T extends RangeSource>(make: (innerMB: number) => T, url: string, innerMB: number,
  device: { userAgent: string; maxTouchPoints: number } = navigator): T & { parallel: ParallelReadAhead } {
  const total = parallelBudgetMB(device);
  const inner = Math.min(innerMB, Math.floor(total / 4));
  return withParallelReadAhead(make(inner), url, { maxBytes: (total - inner) << 20 });
}
