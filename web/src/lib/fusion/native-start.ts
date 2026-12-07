import type { PlayResult } from "../../types";

/** Native direct playback for files the browser plays as they are, on every platform (iOS, Android, desktop).
 * Same URL, same encoded quality. Unknown containers/codecs, DTS/TrueHD or audio the browser can't play go on
 * to the remux lane or Movi. The real stream is checked afterwards (nativeVideoDecision) before committing.
 */
export function nativeStart(result: PlayResult, canPlay: (mime: string) => string): boolean {
  if (!/\.(mp4|m4v|mov)$/i.test(result.file?.name ?? "")) return false;
  const { codec, audio, container } = result.hints;
  if (!["mp4", "m4v", "mov"].includes(container) || !audio.length) return false;
  const video = ({ avc: "avc1.640033", h264: "avc1.640033", hevc: "hvc1.2.4.L153.B0", av1: "av01.0.13M.10", vp9: "vp09.00.50.08" } as Record<string, string>)[codec];
  if (!video || !canPlay(`video/mp4; codecs="${video}"`)) return false;
  const codecs: Record<string, string> = { aac: "mp4a.40.2", ac3: "ac-3", eac3: "ec-3", opus: "opus", flac: "flac", mp3: "mp4a.6b" };
  // Every audio track must play natively: a film never switches to a lane that loses one of its tracks.
  return audio.every(codec => !!codecs[codec] && !!canPlay(`audio/mp4; codecs="${codecs[codec]}"`));
}

/** What the file header really says about its video (Mediabunny; a few small range reads). */
export interface NativeVideoInfo {
  codec: string; width: number; height: number; framerate: number; bitrate: number;
  primaries?: string | null; transfer?: string | null;
}
type DecodingInfo = { supported: boolean; smooth: boolean; powerEfficient: boolean };
export type MediaCapabilitiesLike = { decodingInfo(config: Record<string, unknown>): Promise<DecodingInfo> };
export interface NativeVerdict { native: boolean; reason: string; smooth?: boolean; powerEfficient?: boolean; via: "media-capabilities" | "can-play-type" }

/** Sample entries Safari accepts but cannot display (parameter sets in-band / Dolby Vision without
 * an HDR10 base): sound over a black screen. Never send these to the native lane. */
const BLACK_SCREEN_ENTRIES = /^(hev1|dvhe|dvav|dva1)\./i;

/** Pure: decide the decoder lane from the real stream and the browser's own decoding verdict.
 * Native only when supported AND smooth (hardware-class decode). Missing/throwing
 * mediaCapabilities falls back to canPlayType. Never changes URL, source or quality. */
export async function nativeDecodeVerdict(info: NativeVideoInfo, mc: MediaCapabilitiesLike | undefined,
  canPlay: (mime: string) => string, type: "file" | "media-source" = "file"): Promise<NativeVerdict> {
  if (BLACK_SCREEN_ENTRIES.test(info.codec)) return { native: false, reason: `${info.codec.slice(0, 4)} sample entry`, via: "can-play-type" };
  const contentType = `video/mp4; codecs="${info.codec}"`;
  if (mc) {
    const pq = /2084|pq/i.test(info.transfer ?? ""), hlg = /hlg|b67/i.test(info.transfer ?? "");
    const video: Record<string, unknown> = { contentType, width: info.width || 1920, height: info.height || 1080,
      bitrate: Math.max(1, Math.round(info.bitrate || 20e6)), framerate: info.framerate || 24 };
    if (pq || hlg) Object.assign(video, { transferFunction: pq ? "pq" : "hlg", colorGamut: /2020/.test(info.primaries ?? "") ? "rec2020" : "p3",
      ...(pq ? { hdrMetadataType: "smpteSt2086" } : {}) });
    try {
      const r = await mc.decodingInfo({ type, video });
      const native = r.supported && r.smooth;
      return { native, smooth: r.smooth, powerEfficient: r.powerEfficient, via: "media-capabilities",
        reason: !r.supported ? "unsupported" : !r.smooth ? "not smooth at this size/bitrate" : r.powerEfficient ? "hardware" : "smooth (not power-efficient)" };
    } catch { /* fall through to canPlayType */ }
  }
  const native = !!canPlay(contentType);
  return { native, via: "can-play-type", reason: native ? "canPlayType" : "canPlayType rejected" };
}

/** Read the real video stream description from the file header. Null on CORS/timeout/abort. */
export async function probeNativeVideo(url: string, fileSize: number, signal?: AbortSignal, timeoutMs = 4000): Promise<NativeVideoInfo | null> {
  // Inspection runs in a Comlink worker (falls back to this thread); bounded by the same timeout.
  const { inspect } = await import("./inspect-client");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const stop = new Promise<null>(resolve => {
      timer = setTimeout(() => resolve(null), timeoutMs);
      signal?.addEventListener("abort", () => resolve(null), { once: true });
    });
    return await Promise.race([inspect(url, fileSize).catch(() => null), stop]);
  } finally { clearTimeout(timer); }
}

/** Probe + verdict. Null = unknown (header unreadable): keep the hint decision; the player's
 * no-picture check still covers it. */
export async function nativeVideoDecision(url: string, fileSize: number, canPlay: (mime: string) => string,
  signal?: AbortSignal, mc = (globalThis.navigator as unknown as { mediaCapabilities?: MediaCapabilitiesLike } | undefined)?.mediaCapabilities): Promise<NativeVerdict | null> {
  const info = await probeNativeVideo(url, fileSize, signal);
  return info ? nativeDecodeVerdict(info, mc, canPlay) : null;
}

/** The release name says "HEVC", but Safari only displays what the sample entry says: an `hev1`
 * track, Dolby Vision profile 5 or a level above the device decoder plays sound over a black
 * screen. Read the real codec string from the file header (Mediabunny; a few small range reads)
 * and ask Safari about that. Unknown (CORS, timeout) keeps the hint-based decision; the
 * player's no-picture check still covers it.
 */
export async function nativeVideoConfirmed(url: string, canPlay: (mime: string) => string,
  signal?: AbortSignal, timeoutMs = 4000): Promise<boolean | null> {
  const info = await probeNativeVideo(url, 0, signal, timeoutMs);
  return info ? !!canPlay(`video/mp4; codecs="${info.codec}"`) : null;
}
