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

  snapshot() {
    const video = this.video;
    const quality = video?.getVideoPlaybackQuality();
    return {
      rebuffers: 0, rebufferMs: 0, heapMB: null as number | null, engine: "fusion", mode: this.mode, startupMs: this.firstFrameMs,
      position: video?.currentTime ?? 0,
      width: video?.videoWidth ?? 0, height: video?.videoHeight ?? 0,
      totalFrames: quality?.totalVideoFrames ?? 0, droppedFrames: quality?.droppedVideoFrames ?? 0,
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
