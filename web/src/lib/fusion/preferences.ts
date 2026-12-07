/**
 * The engine's view of the player preferences. ONE store is persisted: the player's (lib/playback/prefs.ts,
 * localStorage "mq_player_prefs"); it pushes the engine-relevant values here with setPreferences(). Nothing in
 * this module touches storage. Priority: built-in defaults < server defaults < the player's store < this page's
 * URL flag (?fusion=1 / 0, this page only, not remembered).
 */
export type EngineChoice = "auto" | "fusion" | "legacy";
export type BufferingStrategy = "auto" | "data-saver" | "balanced" | "long";
export type HardwareAcceleration = "auto" | "prefer-hardware" | "prefer-software";
export type SoftwareDecode = "auto" | "always" | "never";
export type HdrToSdr = "auto" | "always" | "never";
export type DownmixPreference = "auto" | "normalize" | "with-lfe" | "off";

export interface FusionPreferences {
  /** Which playback engine converts files the browser can't play directly. "auto": the build / server default. */
  engine: EngineChoice;
  /** How much to buffer: "data-saver" ½ the memory/time window, "long" up to 2× time (bytes stay under the
   *  browser's limits), "auto" / "balanced" the device default. */
  buffering: BufferingStrategy;
  /** Upper bound on seconds buffered ahead (null: from the device's memory budget). */
  bufferSeconds: number | null;
  /** WebCodecs decoder/encoder hint on the re-encode path. */
  hardwareAcceleration: HardwareAcceleration;
  /** "always": decode video in software (FFmpeg path) even when the browser could play it (testing, broken
   *  hardware decoders); "never": refuse files that need software decoding (the player falls back to transcoding). */
  softwareDecode: SoftwareDecode;
  /** "auto": native HDR wherever the browser plays it, tone mapped only on the re-encode path; "always": also tone
   *  map HDR on SDR displays instead of trusting the browser; "never": never tone map (debugging). */
  hdrToSdr: HdrToSdr;
  /** Stereo downmix of converted multichannel audio: "auto" (BS.775, limiter, no LFE), "normalize" (no limiter,
   *  quieter), "with-lfe" (LFE at −3 dB), "off" (no clipping protection). */
  downmix: DownmixPreference;
  /** Engine diagnostics overlay and worker tracing. */
  diagnostics: boolean;
}

export const DEFAULT_PREFERENCES: Readonly<FusionPreferences> = Object.freeze({
  engine: "auto",
  buffering: "auto",
  bufferSeconds: null,
  hardwareAcceleration: "auto",
  softwareDecode: "auto",
  hdrToSdr: "auto",
  downmix: "auto",
  diagnostics: false,
});

const CHOICES: { [K in keyof FusionPreferences]?: readonly FusionPreferences[K][] } = {
  engine: ["auto", "fusion", "legacy"],
  buffering: ["auto", "data-saver", "balanced", "long"],
  hardwareAcceleration: ["auto", "prefer-hardware", "prefer-software"],
  softwareDecode: ["auto", "always", "never"],
  hdrToSdr: ["auto", "always", "never"],
  downmix: ["auto", "normalize", "with-lfe", "off"],
};

/** Allowed values per key, for building a settings UI. */
export const PREFERENCE_CHOICES = CHOICES as Readonly<typeof CHOICES>;

let server: Partial<FusionPreferences> = {};
let device: Partial<FusionPreferences> = {};
let cache: FusionPreferences | null = null;
let urlSearch: string | null = null;
const listeners = new Set<(p: FusionPreferences) => void>();

function valid<K extends keyof FusionPreferences>(k: K, v: unknown): v is FusionPreferences[K] {
  if (!(k in DEFAULT_PREFERENCES)) return false;
  const c = CHOICES[k] as readonly unknown[] | undefined;
  if (c) return c.includes(v);
  if (k === "bufferSeconds") return v === null || (typeof v === "number" && Number.isFinite(v) && v >= 10 && v <= 3600);
  if (k === "diagnostics") return typeof v === "boolean";
  return false;
}

/** Keep only known keys with valid values (server payloads are untrusted). */
export function sanitizePreferences(p: unknown): Partial<FusionPreferences> {
  const out: Partial<FusionPreferences> = {};
  if (!p || typeof p !== "object") return out;
  for (const [k, v] of Object.entries(p as Record<string, unknown>)) {
    if (valid(k as keyof FusionPreferences, v)) (out as Record<string, unknown>)[k] = v;
  }
  return out;
}

export function setServerDefaults(d: Partial<FusionPreferences> | null | undefined) {
  server = sanitizePreferences(d);
  changed();
}

function readUrl(): Partial<FusionPreferences> {
  const search = typeof location === "undefined" ? "" : location.search;
  urlSearch = search;
  const m = search ? new URLSearchParams(search).get("fusion") : null;
  return m === "1" || m === "0" ? { engine: m === "1" ? "fusion" : "legacy" } : {};
}

/** The preferences in effect on this device now. */
export function getPreferences(): FusionPreferences {
  if (cache && typeof location !== "undefined" && location.search !== urlSearch) cache = null;
  cache ??= { ...DEFAULT_PREFERENCES, ...server, ...device, ...readUrl() };
  return cache;
}

/** Set by the player's preference store (the one that is saved). null / undefined: back to the default. */
export function setPreferences(p: Partial<FusionPreferences>) {
  const next = { ...device };
  for (const [k, v] of Object.entries(p) as [keyof FusionPreferences, unknown][]) {
    if (v === undefined || (v === null && k !== "bufferSeconds")) delete next[k];
    else if (valid(k, v)) (next as Record<string, unknown>)[k] = v;
  }
  device = next;
  changed();
}

export function resetPreferences() {
  device = {};
  changed();
}

export function onPreferencesChange(cb: (p: FusionPreferences) => void): () => void {
  listeners.add(cb);
  return () => listeners.delete(cb);
}

function changed() {
  cache = null;
  const p = getPreferences();
  for (const l of listeners) l(p);
}

// --- derived values the engine uses ---------------------------------------------------------------------

/** Scale for the buffer planner's memory/time budget. */
export function bufferScale(p: FusionPreferences = getPreferences()): number {
  return p.buffering === "data-saver" ? 0.5 : p.buffering === "long" ? 2 : 1;
}

/** Downmix settings for the audio mixer. */
export function downmixSettings(p: FusionPreferences = getPreferences()): { protect: "limiter" | "normalize" | "none"; lfe: number } {
  switch (p.downmix) {
    case "normalize":
      return { protect: "normalize", lfe: 0 };
    case "with-lfe":
      return { protect: "limiter", lfe: Math.SQRT1_2 };
    case "off":
      return { protect: "none", lfe: 0 };
    default:
      return { protect: "limiter", lfe: 0 };
  }
}

/** WebCodecs `hardwareAcceleration` value ("auto" keeps the engine's long-standing choice: prefer hardware). */
export function hardwareHint(p: FusionPreferences = getPreferences()): "prefer-hardware" | "prefer-software" {
  return p.hardwareAcceleration === "prefer-software" ? "prefer-software" : "prefer-hardware";
}
