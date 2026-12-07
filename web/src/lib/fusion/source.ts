import type { CustomSource, CustomSourceOptions } from "mediabunny";
import { HttpSource } from "movi-player/demuxer";

/** Movi owns range transport; Mediabunny owns parsing. No second prefetch/cache policy. */
export function createFusionSource(mb: { CustomSource: new (options: CustomSourceOptions) => CustomSource }, url: string): CustomSource {
  const transport = new HttpSource(url, {}, 32);
  let reads: Promise<unknown> = Promise.resolve();
  return new mb.CustomSource({
    getSize: () => transport.getSize(),
    read: (start, end) => {
      const pending = reads.then(async () => {
        const bytes = new Uint8Array(await transport.read(start, end - start));
        if (bytes.byteLength !== end - start) throw new Error("Incomplete media range; selected file was preserved.");
        return bytes;
      });
      reads = pending.catch(() => undefined);
      return pending;
    },
    dispose: () => transport.close(),
    maxCacheSize: 0,
    prefetchProfile: "none",
  });
}
