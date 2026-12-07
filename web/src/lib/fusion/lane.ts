import type { PlayResult } from "../../types";

/** Video the browser's own (hardware) player can take once Mediabunny repackages it, and audio it
 * can take as-is or as lossless FLAC. Anything else (TrueHD, DTS, MPEG-2, unknown) stays on Movi. */
const NATIVE_VIDEO = new Set(["hevc", "h265", "avc", "h264", "av1", "vp9"]);
const NATIVE_AUDIO = new Set(["aac", "ac3", "eac3", "opus", "flac", "mp3", "atmos"]);
const MOVI_AUDIO = new Set(["truehd", "dts", "dtshd", "dtsx"]);

/**
 * Should Fusion first try the native lane (Mediabunny remux into MSE / ManagedMediaSource) for a
 * Matroska/WebM file? Same URL, no video re-encode, hardware decode and real HDR output. The
 * release name is only a hint: FusionSession.open re-checks the real codec strings and throws
 * RemuxUnsupported, and the caller then opens the same file in Movi. "atmos" alone is E-AC-3 JOC
 * (DD+ Atmos) unless TrueHD is also named.
 */
export function preferNativeRemux(result: Pick<PlayResult, "hints" | "file">, msePlayable: boolean): boolean {
  if (!msePlayable) return false;
  const { codec, audio, container } = result.hints;
  const name = result.file?.name ?? "";
  const matroska = ["mkv", "webm"].includes(container) || /\.(mkv|webm)$/i.test(name);
  if (!matroska || !NATIVE_VIDEO.has(codec)) return false;
  if (!audio.length || audio.some(a => MOVI_AUDIO.has(a))) return false;
  return audio.every(a => NATIVE_AUDIO.has(a));
}

/** Chrome's MSE rejects AAC above 5.1 in fMP4 ("Channel Configuration(12) is not supported"), even when
 *  isTypeSupported says yes. Such tracks are decoded and packaged losslessly (FLAC) instead of copied. */
export const aacCopyUnsafe = (codec: string, channels: number) => codec === "aac" && channels > 6;

const findBox = (d: Uint8Array, a: string, from = 0) => {
  const [c0, c1, c2, c3] = [...a].map((ch) => ch.charCodeAt(0));
  for (let i = from; i + 4 <= d.length; i++) if (d[i] === c0 && d[i + 1] === c1 && d[i + 2] === c2 && d[i + 3] === c3) return i;
  return -1;
};
/** Mediabunny writes 16 as the fLaC sample entry's sample size whatever the encoder used; Chrome refuses an
 *  init segment whose entry disagrees with the dfLa STREAMINFO. Copy STREAMINFO's bit depth into the entry. */
export function fixFlacSampleSize(d: Uint8Array): Uint8Array {
  const entry = findBox(d, "fLaC");
  if (entry < 0) return d;
  const dfla = findBox(d, "dfLa", entry);
  if (dfla < 0) return d;
  const si = dfla + 4 + 4 + 4; // fourcc, version/flags, metadata block header → STREAMINFO
  if (si + 14 > d.length) return d;
  const bits = (((d[si + 12] & 1) << 4) | (d[si + 13] >> 4)) + 1;
  const at = entry + 4 + 18;
  if (d[at] === (bits >> 8) && d[at + 1] === (bits & 0xff)) return d;
  const out = d.slice();
  out[at] = bits >> 8; out[at + 1] = bits & 0xff;
  return out;
}

/** Mediabunny reports HEVC as "hev1.*" but its MP4 muxer writes an hvc1 sample entry. Safari (iOS) only
 *  accepts hvc1 in MSE, so the label must match what is actually written or the native lane is refused. */
export const muxedCodecString = (codec: string) => codec.replace(/^hev1\./, "hvc1.").replace(/^dvhe\./, "dvh1.");
