import type { EngineSession } from "./types";

export class Diagnostics {
  private video: HTMLVideoElement | null = null;
  private startedAt = 0;
  private firstFrameMs: number | null = null;
  private frameId = 0;
  private mode = "";
  private session: EngineSession | null = null;

  attach(video: HTMLVideoElement, options: { mode: string; session?: EngineSession | null; startedAt?: number }) {
    this.detach();
    this.video = video;
    this.mode = options.mode;
    this.session = options.session ?? null;
    this.startedAt = options.startedAt ?? performance.now();
    this.firstFrameMs = null;
    if (video.requestVideoFrameCallback) this.frameId = video.requestVideoFrameCallback(() => {
      this.firstFrameMs = performance.now() - this.startedAt;
    });
  }

  attachSession(session: EngineSession, mode: string) {
    this.detach(); this.session = session; this.mode = mode;
  }

  snapshot() {
    const video = this.video;
    const quality = video?.getVideoPlaybackQuality();
    const live = this.session?.metrics?.();
    const engine = this.session?.stats?.();
    const dimensions = engine?.video;
    const memory = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory;
    return {
      rebuffers: live?.rebuffers ?? null, rebufferMs: live?.rebufferMs ?? null, heapMB: memory ? memory.usedJSHeapSize / 1048576 : null, engine: "fusion", mode: this.mode, startupMs: live?.startupMs ?? this.firstFrameMs,
      position: live?.position ?? video?.currentTime ?? 0,
      width: dimensions?.width ?? video?.videoWidth ?? 0, height: dimensions?.height ?? video?.videoHeight ?? 0,
      totalFrames: live?.frames ?? quality?.totalVideoFrames ?? null, droppedFrames: live ? null : quality?.droppedVideoFrames ?? null,
      openPhases: engine?.openPhases ?? null,
      appendedBytes: this.session?.appended ?? 0,
    };
  }

  detach() {
    if (this.frameId) this.video?.cancelVideoFrameCallback(this.frameId);
    this.frameId = 0;
    this.video = null;
    this.session = null;
  }
}
export const diagnostics = new Diagnostics();
export function installDiagnostics() {
  (window as unknown as { __fusion: Diagnostics }).__fusion = diagnostics;
}
