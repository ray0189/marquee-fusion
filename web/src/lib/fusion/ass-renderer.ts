import type { Packet, SubtitleRenderer, SubtitleTrack } from "movi-player/player";

/** Styled ASS uses libass, driven only by Movi's media time. Bitmap subtitles stay in Movi. */
export class AssRenderer implements SubtitleRenderer {
  private canvas = document.createElement("canvas");
  private renderer: import("jassub").default | null = null;
  private ready: Promise<void> = Promise.resolve();
  private generation = 0;
  private delay = 0;
  private busy = false;
  private lastPrune = 0;
  constructor(container: HTMLElement) {
    this.canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;pointer-events:none";
    container.append(this.canvas);
  }
  configure(_track: SubtitleTrack, extradata?: Uint8Array, fonts?: Uint8Array[]) {
    const generation = ++this.generation;
    this.ready = (async () => {
      await this.renderer?.destroy(); this.renderer = null;
      const { default: JASSUB } = await import("jassub");
      if (generation !== this.generation) return;
      this.renderer = new JASSUB({ canvas: this.canvas, subContent: new TextDecoder().decode(extradata), fonts: fonts ?? [], queryFonts: false,
        libassMemoryLimit: 32 * 1024 * 1024, libassGlyphLimit: 8 * 1024 * 1024 });
      await this.renderer.ready;
    })();
    return this.ready;
  }
  async pushPacket(packet: Packet) {
    await this.ready;
    await this.renderer?.renderer.processChunk(new TextDecoder().decode(packet.data), Math.round(packet.timestamp / 1000), Math.max(1, Math.round(packet.duration / 1000)));
  }
  async render(mediaTime: number, width: number, height: number) {
    if (this.busy || !this.renderer) return;
    this.busy = true;
    try {
      await this.ready;
      await this.renderer?.manualRender({ mediaTime: mediaTime - this.delay, width, height, expectedDisplayTime: performance.now() });
      if (mediaTime - this.lastPrune > 5) { this.lastPrune = mediaTime; await this.renderer?.renderer.pruneEvents(mediaTime - 60); }
    } finally { this.busy = false; }
  }
  setDelay(seconds: number) { this.delay = seconds; }
  clear() { void this.ready.then(() => this.renderer?.renderer.removeAllEvents()); }
  async destroy() { this.generation++; await this.ready.catch(() => undefined); await this.renderer?.destroy(); this.renderer = null; this.canvas.remove(); }
}
