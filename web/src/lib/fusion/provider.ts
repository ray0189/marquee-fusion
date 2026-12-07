import { TextTrack, TimeRange, type MediaContext, type MediaProviderAdapter, type MediaProviderLoader, type Src } from "@vidstack/react";
import { AssRenderer } from "./ass-renderer";
import { findMoviSession, type MoviSession } from "./movi-session";

export class FusionProviderLoader implements MediaProviderLoader {
  name = "fusion";
  target: HTMLElement | null = null;
  canPlay(src: Src) { return typeof src.src === "string" && src.src.startsWith("fusion:"); }
  mediaType() { return "video" as const; }
  async load(ctx: MediaContext) { return new FusionProvider(this.target!, ctx); }
}

export class FusionProvider implements MediaProviderAdapter {
  readonly type = "fusion";
  readonly scope;
  currentSrc: Src | null = null;
  private ass: AssRenderer | null = null;
  private session: MoviSession | null = null;
  private disposers: (() => void)[] = [];
  constructor(private target: HTMLElement, private ctx: MediaContext) { this.scope = ctx.player.scope; }
  setup() { this.ctx.notify("provider-setup", this); }
  async loadSource(src: Src) {
    if (this.session) this.destroy();
    const session = findMoviSession(String(src.src));
    if (!session) throw new Error("Selected playback session is unavailable");
    this.session = session; this.currentSrc = src;
    this.target.style.display = "none";
    session.mount(this.target.parentElement!);
    const p = session.player;
    const listen = <K extends keyof import("movi-player/player").PlayerEventMap>(event: K, callback: (value: import("movi-player/player").PlayerEventMap[K]) => void) => {
      p.on(event, callback); this.disposers.push(() => p.off(event, callback));
    };
    listen("timeUpdate", time => this.ctx.notify("time-change", time));
    listen("seeking", time => this.ctx.notify("seeking", time));
    listen("seeked", time => this.ctx.notify("seeked", time));
    listen("ended", () => this.ctx.notify("end"));
    listen("stateChange", state => {
      if (state === "playing") { this.ctx.notify("play"); this.ctx.notify("playing"); }
      else if (state === "paused") this.ctx.notify("pause");
      else if (state === "buffering") this.ctx.notify("waiting");
    });
    listen("error", error => this.ctx.notify("error", { message: error.message, code: 3, error }));
    listen("bufferUpdate", ranges => this.ctx.notify("progress", { buffered: new TimeRange(ranges.map(range => [range.start, range.end])), seekable: new TimeRange(0, session.duration) }));
    for (const subtitle of p.getSubtitleTracks()) {
      const track = new TextTrack({ id: `fusion:${subtitle.id}`, label: subtitle.label || subtitle.language || `Embedded ${subtitle.id}`, language: subtitle.language || "und", kind: "subtitles", type: "vtt" });
      const change = () => {
        if (track.mode === "showing") {
          const styled = ["ass", "ssa"].includes(subtitle.codec);
          p.setSubtitleRenderer(null);
          void this.ass?.destroy(); this.ass = null;
          p.trackManager.selectSubtitleTrack(subtitle.id);
          if (styled) { this.ass = new AssRenderer(session.overlay); p.setSubtitleRenderer(this.ass); }
        } else if (p.trackManager.getActiveSubtitleTrack()?.id === subtitle.id) { p.setSubtitleRenderer(null); void this.ass?.destroy(); this.ass = null; p.trackManager.selectSubtitleTrack(null); }
      };
      track.addEventListener("mode-change", change);
      this.ctx.textTracks.add(track);
      this.disposers.push(() => { track.removeEventListener("mode-change", change); this.ctx.textTracks.remove(track); });
    }
    this.ctx.notify("load-start");
    this.ctx.notify("loaded-metadata");
    this.ctx.notify("loaded-data");
    await this.ctx.delegate.ready({ duration: session.duration, buffered: new TimeRange(), seekable: new TimeRange(0, session.duration) });
  }
  async play() {
    const player = this.session!.player;
    await player.play();
    // Movi resolves even when Safari leaves AudioContext.resume() pending. Let Vidstack's existing
    // autoplay-failure flow retry muted and offer a gesture, rather than claiming a successful start.
    if (!player.getMuted() && player.isAudioBlockedSuspended()) {
      player.pause();
      throw new DOMException("Tap to enable playback audio on this browser.", "NotAllowedError");
    }
  }
  async pause() { this.session?.player.pause(); }
  setCurrentTime(time: number) { void this.session?.player.seek(time).catch(error => this.ctx.notify("error", { code: 3, message: String(error) })); }
  setMuted(muted: boolean) { this.session?.player.setMuted(muted); this.volumeChanged(); }
  setVolume(volume: number) { this.session?.player.setVolume(volume); this.volumeChanged(); }
  setPlaybackRate(rate: number) { this.session?.player.setPlaybackRate(rate); this.ctx.notify("rate-change", rate); }
  private volumeChanged() { if (this.session) this.ctx.notify("volume-change", { volume: this.session.player.getVolume(), muted: this.session.player.getMuted() }); }
  destroy() { void this.ass?.destroy(); this.ass = null; this.disposers.splice(0).forEach(dispose => dispose()); this.session?.destroy(); this.session = null; this.currentSrc = null; }
}
