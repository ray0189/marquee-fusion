import type { NativeVideoInfo } from "./native-start";

const VIDEO_ENTRIES = ["hvc1", "hev1", "dvh1", "dvhe", "avc1", "avc3", "av01", "vp09"];
/** First video sample-entry fourcc in an MP4/MOV `stsd` box, from bytes the probe read. Mediabunny's
 * getCodecParameterString always writes HEVC as "hev1.…", but Safari only shows `hvc1`/`dvh1`
 * entries: an `hev1` entry plays sound over a black screen. */
export function sampleEntryFourcc(chunks: Uint8Array[]): string | null {
  const ascii = (b: Uint8Array, i: number) => String.fromCharCode(b[i], b[i + 1], b[i + 2], b[i + 3]);
  for (const b of chunks)
    for (let i = 0; i + 20 <= b.length; i++)
      if (b[i] === 0x73 && ascii(b, i) === "stsd") {
        const type = ascii(b, i + 16);
        if (VIDEO_ENTRIES.includes(type)) return type;
      }
  return null;
}
/** Replace the codec-string prefix with the file's real sample entry (hev1.2.4… → hvc1.2.4…). */
export function withSampleEntry(codec: string, entry: string | null): string {
  if (!entry) return codec;
  const hevc = /^(hev1|hvc1)\./.test(codec), avc = /^(avc1|avc3)\./.test(codec);
  if (hevc && ["hvc1", "hev1", "dvh1", "dvhe"].includes(entry)) return codec.replace(/^(hev1|hvc1)/, entry);
  if (avc && ["avc1", "avc3"].includes(entry)) return codec.replace(/^(avc1|avc3)/, entry);
  return codec;
}

/** Mediabunny header read shared by the worker and the main-thread fallback: real codec string
 * (with the real sample entry), display size, colour description and an average bitrate from the
 * file size (no packet scan). */
export async function inspectNativeVideo(url: string, fileSize: number): Promise<NativeVideoInfo | null> {
  const mb = await import("mediabunny");
  const seen: Uint8Array[] = [];
  const size = fileSize > 0 ? fileSize : await fetch(url, { method: "HEAD" }).then(r => Number(r.headers.get("content-length")) || 0);
  const input = new mb.Input({ formats: [mb.MP4, mb.QTFF], source: new mb.CustomSource({
    getSize: () => size,
    read: async (start, end) => {
      const response = await fetch(url, { headers: { Range: `bytes=${start}-${end - 1}` } });
      const bytes = new Uint8Array(await response.arrayBuffer());
      if (response.status !== 206 && bytes.byteLength !== end - start) throw new Error("Range not honoured");
      if (seen.length < 64) seen.push(bytes.byteLength > 4 << 20 ? bytes.subarray(0, 4 << 20) : bytes);
      return bytes;
    },
    maxCacheSize: 1 << 20, prefetchProfile: "none",
  }) });
  try {
    const track = await input.getPrimaryVideoTrack();
    const raw = await track?.getCodecParameterString();
    if (!track || !raw) return null;
    const [color, duration] = await Promise.all([track.getColorSpace().catch(() => ({} as VideoColorSpaceInit)),
      input.getDurationFromMetadata().catch(() => null)]);
    return { codec: withSampleEntry(raw, sampleEntryFourcc(seen)), width: track.displayWidth, height: track.displayHeight, framerate: 24,
      bitrate: duration && size ? size * 8 / duration : 0, primaries: color.primaries ?? null, transfer: color.transfer ?? null };
  } finally { input.dispose(); }
}
