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
