import type { CustomSource, CustomSourceOptions } from "mediabunny";
import { HttpSource } from "movi-player/demuxer";
import { rangeTransport } from "./parallel-source";

/** Movi owns range transport; Mediabunny owns parsing. No second prefetch/cache policy. */
export function createFusionSource(mb: { CustomSource: new (options: CustomSourceOptions) => CustomSource }, url: string): CustomSource {
  // Mediabunny reads video and audio at two positions: the HttpSource window covers the gap between them.
  const transport = rangeTransport((mb) => new HttpSource(url, {}, mb), url, 16);
  let reads: Promise<unknown> = Promise.resolve();
  return new mb.CustomSource({
    getSize: () => transport.getSize(),
    read: (start, end) => {
      const pending = reads.then(() => readRange(transport, url, start, end));
      reads = pending.catch(() => undefined);
      return pending;
    },
    dispose: () => transport.close(),
    maxCacheSize: 0,
    prefetchProfile: "none",
  });
}

/** Mediabunny's video and audio lanes read at different positions; when one falls behind Movi's
 * sliding window, HttpSource throws a retriable "Incomplete read" (it never returns short data).
 * Retry through the transport (it restarts its stream there), then fetch that exact span directly.
 * Same URL and bytes either way: no source, quality or file change. Exported for tests.
 */
export async function readRange(transport: { read(offset: number, length: number): Promise<ArrayBuffer> }, url: string,
  start: number, end: number, fetcher: typeof fetch = fetch): Promise<Uint8Array> {
  const length = end - start;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const bytes = new Uint8Array(await transport.read(start, length));
      if (bytes.byteLength === length) return bytes;
    } catch (error) {
      if (!/Incomplete read|Timeout at/.test(String(error))) throw error;
    }
  }
  const response = await fetcher(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (response.status !== 206 || bytes.byteLength !== length) throw new Error("Incomplete media range; selected file was preserved.");
  return bytes;
}
