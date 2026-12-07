import type { PlayResult } from "../types";
import type { EngineSession } from "./fusion/types";
import { iosNativeStart, nativeVideoConfirmed } from "./fusion/native-start";
import { getPreferences } from "./fusion/preferences";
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
    if (iosNativeStart(result, navigator, canPlay) &&
        await nativeVideoConfirmed(result.url, canPlay, options.signal) !== false)
      return { stage: "direct", src: result.url, note: "Original file locked · native iOS playback" };
  }
  const candidates = [result.url, result.proxy].filter((url, index, all): url is string => !!url && all.indexOf(url) === index);
  if (options.preferProxy) candidates.reverse();
  let error: unknown;
  for (const src of candidates) {
    options.signal?.throwIfAborted();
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
