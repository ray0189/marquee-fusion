import type { MoviPlayer, SourceAdapter } from "movi-player/player";
import type { EngineSession, EngineStats, FusionAudio, TrackInfo } from "./types";
import { getPreferences } from "./preferences";
import { loadMoviEngine } from "./engine-loader";
import { abortable } from "./abort";
import { readCacheMB } from "./buffer-policy";
import { audioScore } from "./audio";
import { FUSION_VERSION } from "./flags";
import { installDolbyVisionFilter } from "./dovi";
import { parallelBudgetMB, withParallelReadAhead } from "./parallel-source";

const sessions = new Map<string, MoviSession>();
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
  private readonly contextLost = () => {
    if (this.dead) return;
    this.player?.pause();
    this.onError(new Error("The browser lost its video rendering context. Reload this selected source to retry."));
  };
  private openedAt = performance.now();
  private phases: Record<string, number> = {};
  private phase(name: string) { this.phases[name] = performance.now() - this.openedAt; }
  private firstFrameMs: number | null = null;
  private rebuffers = 0;
  private waitingAt: number | null = null;
  private rebufferMs = 0;
  private hasPlayed = false;

  private input: import("mediabunny").Input | null = null;
  private source: SourceAdapter | null = null;
  private constructor(readonly src: string) {
    this.canvas.addEventListener("webglcontextlost", this.contextLost);
    this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain";
    this.overlay.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden";
  }
  get appended() { return this.player?.getBufferEndBytes() ?? 0; }
  static async open(src: string, startAt: number, lang: string, signal?: AbortSignal): Promise<MoviSession> {
    installDolbyVisionFilter(); // Dolby Vision profile 7: hardware decoders get the base layer only
    const session = new MoviSession(src);
    const abort = () => session.destroy();
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      const engine = await abortable(loadMoviEngine(), signal);
      signal?.throwIfAborted();
      session.phase("moduleReady");
      const preferences = getPreferences();
      const budget = readCacheMB(preferences.buffering, navigator);
      // Several connections at once: one connection through the media relay can't carry a 4K remux.
      const source = session.source = withParallelReadAhead(new engine.HttpSource(src, {}, budget), src, { maxBytes: parallelBudgetMB(navigator) << 20 });
      session.player = new engine.MoviPlayer({ sourceAdapter: source, canvas: session.canvas, renderer: "canvas",
        decoder: preferences.softwareDecode === "always" || preferences.hardwareAcceleration === "prefer-software" ? "software" : "auto",
        cache: { type: "lru", maxSizeMB: budget }, enablePreviews: false });
      session.player.setAutoQuality(false);
      session.player.setBindAV(true);
      session.player.on("stateChange", state => {
        if (state === "buffering" && session.hasPlayed && session.waitingAt === null) {
          session.rebuffers++; session.waitingAt = performance.now();
        } else if (state !== "buffering" && session.waitingAt !== null) {
          session.rebufferMs += performance.now() - session.waitingAt; session.waitingAt = null;
        }
        if (state === "playing") session.hasPlayed = true;
      });
      session.player.on("timeUpdate", () => session.observeFrame());
      session.player.on("error", error => { if (!session.dead) session.onError(error); });
      // Mediabunny shares this one transport only for metadata inspection. It never runs a decoder/clock.
      await abortable(session.probeMetadata(source).catch(() => undefined), signal);
      if (session.dead) throw new Error("Media opening cancelled");
      session.phase("formatReady");
      await abortable(session.player.load(), signal);
      session.phase("loaded");
      signal?.throwIfAborted();
      if (session.dead) throw new Error("Media opening cancelled");
      if (session.player.getVideoTracks().length && !session.canvas.getContext("webgl2"))
        throw new Error("WebGL2 video rendering is unavailable in this browser. The selected file has not been changed.");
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
      if (session.audios.length) session.player.selectAudioTrack(session.audios[session.audioIndex].index);
      session.player.setSubtitleOverlay(session.overlay);
      if (startAt > 0) await abortable(session.player.seek(startAt), signal);
      session.phase("ready");
      sessions.set(session.url, session);
      return session;
    } catch (error) { session.destroy(); throw error; }
    finally { signal?.removeEventListener("abort", abort); }
  }
  private async probeMetadata(source: SourceAdapter) {
    const mb = await import("mediabunny");
    if (this.dead) return;
    const input = this.input = new mb.Input({ source: new mb.CustomSource({ getSize: () => source.getSize(),
      read: async (start, end) => new Uint8Array(await source.read(start, end - start)),
      maxCacheSize: 0, prefetchProfile: "none" }), formats: mb.ALL_FORMATS });
    // Format sniffing needs only the header. getMimeType also walks tracks/codecs and can
    // seek to remote indexes before Movi repeats the same work during load().
    try { this.container = (await input.getFormat()).mimeType; }
    finally { input.dispose(); if (this.input === input) this.input = null; }
  }
  mount(target: HTMLElement) {
    if (this.dead) throw new Error("Playback session was closed");
    target.append(this.canvas, this.overlay);
  }
  bind(_video: HTMLVideoElement) { /* The custom provider mounts the canvas; the native element never plays. */ }
  async switchAudio(index: number) {
    const track = this.audios[index];
    if (!track || this.dead) return;
    this.player.selectAudioTrack(track.index);
    this.audioIndex = index;
    this.onAudioSwitched();
  }
  private observeFrame() {
    if (this.firstFrameMs === null && (this.player.getRenderHealth()?.framesPresented ?? 0) > 0) {
      this.firstFrameMs = performance.now() - this.openedAt;
      this.phases.firstFrame = this.firstFrameMs;
    }
  }
  /** Seconds buffered past the playhead. Movi's getBufferedTime() is the buffer's END time, not the distance ahead. */
  private ahead() { return Math.max(0, this.player.getBufferedTime() - this.player.getCurrentTime()); }
  private get parallel() { return (this.source as { parallel?: import("./parallel-source").ParallelReadAhead } | null)?.parallel ?? null; }
  private parallelHeldMB() { return (this.parallel?.heldBytes ?? 0) / 1048576; }
  /** Download rate: the parallel reader once it has taken over the transfer (Movi's own stream is halted then). */
  private networkMbps(): number | null {
    const pr = this.parallel?.throughputBps ?? 0;
    const own = this.player.getNetworkThroughputBps() * 8;
    const bps = Math.max(pr, own);
    return bps > 0 ? bps / 1e6 : null;
  }
  metrics() {
    this.observeFrame();
    return { position: this.player.getCurrentTime(), paused: this.player.getState() !== "playing",
      buffered: this.ahead(), frames: this.player.getRenderHealth()?.framesPresented ?? null,
      decoder: String(this.player.getStats()["Video Decoder"] ?? "unknown"), startupMs: this.firstFrameMs,
      rebuffers: this.rebuffers, rebufferMs: this.rebufferMs + (this.waitingAt === null ? 0 : performance.now() - this.waitingAt) };
  }
  stats(): EngineStats {
    const info = this.player.getVideoTracks()[0];
    const health = this.player.getStats();
    const ahead = this.ahead();
    const mbps = this.networkMbps();
    return { openPhases: { ...this.phases }, engine: "fusion", version: FUSION_VERSION, backend: "movi", transcode: null,
      subtitleTracks: this.player.getSubtitleTracks().length,
      lanes: [{ kind: "video", ahead, target: 30, rateKBps: (mbps ?? 0) * 1e6 / 8 / 1024,
        appendedMB: this.appended / 1048576, queuedKB: 0, done: this.player.getState() === "ended", running: this.player.getState() === "playing" }],
      recoveries: 0, gapsSkipped: 0, lastRecovery: "", codec: null,
      video: { width: info?.width || 0, height: info?.height || 0, fps: info?.frameRate || 0, hdr: !!info?.isHDR }, decode: null, workerMs: 0,
      network: { measuredMbps: mbps, headroom: null, readCachedMB: this.parallelHeldMB() },
      paused: this.player.getState() !== "playing", details: health };
  }
  destroy() {
    if (this.dead) return;
    this.dead = true;
    sessions.delete(this.url);
    // The transport exists before player.load() adopts it. Close it explicitly even
    // when cancellation occurs during Mediabunny format sniffing.
    this.source?.close(); this.source = null;
    this.input?.dispose(); this.input = null;
    this.player?.destroy();
    this.canvas.removeEventListener("webglcontextlost", this.contextLost);
    this.canvas.remove(); this.overlay.remove();
  }
}
