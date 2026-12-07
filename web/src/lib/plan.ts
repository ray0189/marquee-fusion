import type { PlayResult } from "../types";
import type { EngineSession } from "./fusion/types";
import { iosNativeStart, nativeVideoDecision } from "./fusion/native-start";
import { getPreferences } from "./fusion/preferences";
import { preferNativeRemux } from "./fusion/lane";
export type Stage = "direct" | "remux" | "hls" | "unsupported";
export interface Plan { stage: Stage; src?: string; session?: EngineSession; note: string; }
export interface PlanOpts { signal?: AbortSignal; preferProxy?: boolean; forceRemux?: boolean; engine?: "fusion" | "legacy"; }
export async function planFile(result: PlayResult, startAt: number, lang: string, options: PlanOpts = {}): Promise<Plan> {
  options.signal?.throwIfAborted();
  const preferences = getPreferences();
  if (!options.forceRemux && (options.engine ?? preferences.engine) !== "legacy" &&
      preferences.softwareDecode !== "always" && preferences.hardwareAcceleration !== "prefer-software" &&
      typeof navigator !== "undefined" && typeof document !== "undefined") {
    const probe = document.createElement("video");
    const canPlay = (mime: string) => probe.canPlayType(mime);
    if (iosNativeStart(result, navigator, canPlay)) {
      // The browser's own verdict on the REAL stream (codec string, size, bitrate, HDR): native only
      // when it decodes smoothly; otherwise Movi plays the same URL. Unknown keeps the hint decision.
      const verdict = await nativeVideoDecision(result.url, result.file?.size ?? 0, canPlay, options.signal);
      if (!verdict || verdict.native)
        return { stage: "direct", src: result.url, note: `Original file locked · native iOS playback${verdict ? ` (${verdict.reason})` : ""}` };
    }
  }
  const candidates = [result.url, result.proxy].filter((url, index, all): url is string => !!url && all.indexOf(url) === index);
  if (options.preferProxy) candidates.reverse();
  let error: unknown;
  for (const src of candidates) {
    options.signal?.throwIfAborted();
    // Natively decodable Matroska (HEVC/H.264/AV1/VP9 with AAC/AC-3/E-AC-3/Opus/FLAC): Mediabunny
    // repackages it for the browser's hardware player first (no video re-encode, real HDR output).
    // If the real streams disagree with the release name it throws and Movi opens the same file.
    // forceRemux = a recovery restart: the native lane already had its chance, Movi opens the file.
    if (!options.forceRemux && (options.engine ?? preferences.engine) !== "legacy" && preferences.softwareDecode !== "always" &&
        preferences.hardwareAcceleration !== "prefer-software") {
      const { FusionSession, remuxSupported } = await import("./remux");
      if (preferNativeRemux(result, remuxSupported())) {
        try {
          const session = await FusionSession.open(src, startAt, lang, options.signal);
          return { stage: "remux", src, session, note: "Original file locked · native hardware playback" };
        } catch (failure) { options.signal?.throwIfAborted(); console.warn("[marquee] native lane declined; Movi opens the same file", failure); }
      }
    }
    try {
      const session = (options.engine ?? getPreferences().engine) === "legacy"
        ? await (await import("./remux")).FusionSession.open(src, startAt, lang, options.signal)
        : await (await import("./fusion/movi-session")).MoviSession.open(src, startAt, lang, options.signal);
      return { stage: "remux", src, session, note: "Original file locked · on-device playback" };
    } catch (failure) { error = failure; }
  }
  options.signal?.throwIfAborted();
  return { stage: "unsupported", note: `Cannot decode the selected file: ${error instanceof Error ? error.message : "unavailable"}. Source and quality preserved.` };
}
