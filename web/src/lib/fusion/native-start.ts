import type { PlayResult } from "../../types";

/** A native lane for conventional Apple-compatible files, before loading the WASM/canvas lane.
 * This keeps the exact URL and encoded quality. Unknown containers/codecs stay on full Movi.
 */
export function iosNativeStart(result: PlayResult, device: { userAgent: string; maxTouchPoints: number },
  canPlay: (mime: string) => string): boolean {
  const ios = /iPhone|iPad|iPod/.test(device.userAgent) || (/Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1);
  if (!ios || !/\.(mp4|m4v|mov)$/i.test(result.file?.name ?? "")) return false;
  const { codec, audio, container } = result.hints;
  if (!["mp4", "m4v", "mov"].includes(container) || !audio.length) return false;
  const video = ({ avc: "avc1.640033", h264: "avc1.640033", hevc: "hvc1.2.4.L153.B0", av1: "av01.0.13M.10" } as Record<string, string>)[codec];
  if (!video || !canPlay(`video/mp4; codecs="${video}"`)) return false;
  const codecs: Record<string, string> = { aac: "mp4a.40.2", ac3: "ac-3", eac3: "ec-3" };
  // Don't silently bypass Movi when it is needed for DTS/TrueHD or an unknown audio track.
  return audio.every(codec => !!codecs[codec] && !!canPlay(`audio/mp4; codecs="${codecs[codec]}"`));
}

/** The release name says "HEVC", but Safari only displays what the sample entry says: an `hev1`
 * track, Dolby Vision profile 5 or a level above the device decoder plays sound over a black
 * screen. Read the real codec string from the file header (Mediabunny; a few small range reads)
 * and ask Safari about that. Unknown (CORS, timeout) keeps the hint-based decision; the
 * player's no-picture check still covers it.
 */
export async function nativeVideoConfirmed(url: string, canPlay: (mime: string) => string,
  signal?: AbortSignal, timeoutMs = 4000): Promise<boolean | null> {
  const mb = await import("mediabunny");
  const input = new mb.Input({ source: new mb.UrlSource(url, { maxCacheSize: 1 << 20 }), formats: [mb.MP4, mb.QTFF] });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const probe = (async () => {
      const track = await input.getPrimaryVideoTrack();
      const codec = await track?.getCodecParameterString();
      return codec ? !!canPlay(`video/mp4; codecs="${codec}"`) : null;
    })();
    const stop = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      signal?.addEventListener("abort", () => resolve(null), { once: true });
    });
    return await Promise.race([probe.catch(() => null), stop]);
  } finally { clearTimeout(timer); input.dispose(); }
}
