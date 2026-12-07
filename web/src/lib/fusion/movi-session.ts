import type { MoviPlayer, SourceAdapter } from "movi-player/player";
import type { EngineSession, EngineStats, FusionAudio, TrackInfo } from "./types";
import { getPreferences } from "./preferences";
import { audioScore } from "./audio";
import { FUSION_VERSION } from "./flags";
import wasmUrl from "movi-player/movi.wasm?url";

const sessions = new Map<string, MoviSession>();
let wasm: Promise<Uint8Array> | undefined;
export const findMoviSession = (url: string) => sessions.get(url);

/** Movi owns the clock, demux/decode, audio scheduling and frame queues. No shadow native player. */
export class MoviSession implements EngineSession {
  readonly engine = "fusion" as const;
  readonly url = `fusion:${crypto.randomUUID()}`;
  readonly canvas = document.createElement("canvas");
  readonly overlay = document.createElement("div");
  player!: MoviPlayer;
  duration = 0;
  container = "";
  videoCodecString = "";
  allAudio: TrackInfo[] = [];
  audios: FusionAudio[] = [];
  audioIndex = 0;
  onError: (e: unknown) => void = () => undefined;
  onAudioSwitched = () => undefined;
  private dead = false;
  private input: import("mediabunny").Input | null = null;
  private constructor(readonly src: string) {
    this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain";
    this.overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden";
  }
  get appended() { return this.player?.getBufferEndBytes() ?? 0; }
  static async open(src: string, startAt: number, lang: string, signal?: AbortSignal): Promise<MoviSession> {
    const session = new MoviSession(src);
    const abort = () => session.destroy();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      const engine = await import("movi-player/player");
      signal?.throwIfAborted();
      const preferences = getPreferences();
      wasm ??= fetch(wasmUrl).then(async response => {
        if (!response.ok) throw new Error(`Movi decoder download failed (${response.status})`);
        return new Uint8Array(await response.arrayBuffer());
      }).catch(error => { wasm = undefined; throw error; });
      const binary = await wasm;
      signal?.throwIfAborted();
      const budget = preferences.buffering === "data-saver" ? 24 : preferences.buffering === "long" ? 64 : 40;
      const source = new engine.HttpSource(src, {}, budget);
      session.player = new engine.MoviPlayer({ sourceAdapter: source, canvas: session.canvas, renderer: "canvas",
        decoder: preferences.softwareDecode === "always" || preferences.hardwareAcceleration === "prefer-software" ? "software" : "auto",
        cache: { type: "lru", maxSizeMB: budget }, wasmBinary: binary, enablePreviews: false });
      session.player.setAutoQuality(false);
      session.player.setBindAV(true);
      session.player.on("error", error => { if (!session.dead) session.onError(error); });
      // Mediabunny shares this one transport only for metadata inspection. It never runs a decoder/clock.
      await session.probeMetadata(source).catch(() => undefined);
      if (session.dead) throw new Error("Media opening cancelled");
      await session.player.load();
      signal?.throwIfAborted();
      if (session.dead) throw new Error("Media opening cancelled");
      const info = session.player.getMediaInfo();
      session.duration = session.player.getDuration();
      session.container ||= info?.formatName ?? "";
      const video = session.player.getVideoTracks()[0];
      session.videoCodecString = video?.codecString || video?.codec || "";
      session.audios = session.player.getAudioTracks().map((track, index) => ({ index: track.id,
        label: track.label || track.language || `Track ${index + 1}`, lang: track.language || "", codec: track.codec,
        channels: track.channels, copy: false, out: null }));
      session.allAudio = session.audios.map(track => ({ ...track, decodable: true }));
      session.audioIndex = session.audios.reduce((best, track, i, all) => audioScore(track, lang) > audioScore(all[best], lang) ? i : best, 0);
      if (session.audios.length) session.player.trackManager.selectAudioTrack(session.audios[session.audioIndex].index);
      session.player.setSubtitleOverlay(session.overlay);
      if (startAt > 0) await session.player.seek(startAt);
      sessions.set(session.url, session);
      return session;
    } catch (error) { session.destroy(); throw error; }
    finally { signal?.removeEventListener("abort", abort); }
  }
  private async probeMetadata(source: SourceAdapter) {
    const mb = await import("mediabunny");
    if (this.dead) return;
    this.input = new mb.Input({ source: new mb.CustomSource({ getSize: () => source.getSize(),
      read: async (start, end) => new Uint8Array(await source.read(start, end - start)),
      maxCacheSize: 0, prefetchProfile: "none" }), formats: mb.ALL_FORMATS });
    try { this.container = (await this.input.getMimeType()).split(";")[0]; }
    finally { this.input.dispose(); this.input = null; }
  }
  mount(target: HTMLElement) {
    if (this.dead) throw new Error("Playback session was closed");
    target.append(this.canvas, this.overlay);
  }
  bind(_video: HTMLVideoElement) { /* The custom provider mounts the canvas; the native element never plays. */ }
  async switchAudio(index: number) {
    const track = this.audios[index];
    if (!track || this.dead) return;
    this.player.trackManager.selectAudioTrack(track.index);
    this.audioIndex = index;
    this.onAudioSwitched();
  }
  stats(): EngineStats {
    const info = this.player.getVideoTracks()[0];
    const health = this.player.getStats();
    const ahead = this.player.getBufferedTime();
    return { engine: "fusion", version: FUSION_VERSION, backend: "movi", transcode: null,
      subtitleTracks: this.player.getSubtitleTracks().length,
      lanes: [{ kind: "video", ahead, target: 30, rateKBps: this.player.getNetworkThroughputBps() / 1024,
        appendedMB: this.appended / 1048576, queuedKB: 0, done: this.player.getState() === "ended", running: this.player.getState() === "playing" }],
      recoveries: 0, gapsSkipped: 0, lastRecovery: "", codec: null,
      video: { width: info?.width || 0, height: info?.height || 0, fps: info?.frameRate || 0, hdr: !!info?.isHDR }, decode: null, workerMs: 0,
      network: { measuredMbps: this.player.getNetworkThroughputBps() * 8 / 1e6, headroom: null, readCachedMB: 0 },
      paused: this.player.getState() !== "playing", details: health };
  }
  destroy() {
    if (this.dead) return;
    this.dead = true;
    sessions.delete(this.url);
    this.input?.dispose(); this.input = null;
    this.player?.destroy();
    this.canvas.remove(); this.overlay.remove();
  }
}
