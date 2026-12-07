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
