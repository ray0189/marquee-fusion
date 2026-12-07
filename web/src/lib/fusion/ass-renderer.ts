import type { Packet, SubtitleRenderer, SubtitleTrack } from "movi-player/player";

type Libass = import("jassub").default;
const decoder = new TextDecoder();

/** libass follows Movi's clock. Its host must stay outside Movi's native cue overlay. */
export class AssRenderer implements SubtitleRenderer {
  private readonly host = document.createElement("div");
  private canvas: HTMLCanvasElement | null = null;
  private renderer: Libass | null = null;
  private tail: Promise<void> = Promise.resolve();
  private generation = 0;
  private epoch = 0;
  private delay = 0;
  private rendering = false;
  private dead = false;
  private lastPrune = 0;
  private lastFrame = { mediaTime: 0, width: 1280, height: 720, expectedDisplayTime: 0 };
  private fullTrack: string | null = null;
  error: unknown = null;

  constructor(container: HTMLElement, private readonly onError: (error: unknown) => void = () => undefined) {
    this.host.dataset.fusionAss = "";
    this.host.style.cssText = "position:absolute;inset:0;pointer-events:none;overflow:hidden";
    this.mount(container);
  }

  mount(container: HTMLElement) {
    if (!this.dead) (container.parentElement ?? container).append(this.host);
  }

  private report(error: unknown) {
    if (this.dead) return;
    this.error = error;
    this.host.dataset.subtitleError = "ASS rendering unavailable";
    try { this.onError(error); } catch { /* A reporting callback must not break playback. */ }
  }

  private enqueue(operation: () => Promise<void>): Promise<void> {
    const task = this.tail.then(operation);
    this.tail = task.catch(error => this.report(error));
    // Movi's renderer hooks are called without awaiting their returned promises.
    return this.tail;
  }

  configure(_track: SubtitleTrack, extradata?: Uint8Array, fonts?: Uint8Array[]) {
    return this.configureContent(decoder.decode(extradata), fonts, false);
  }

  /** Complete external ASS/SSA retains all cues when seeking; embedded packets are re-read after a seek. */
  loadText(content: string, fonts?: Uint8Array[]) {
    return this.configureContent(content, fonts, true);
  }

  private configureContent(content: string, fonts: Uint8Array[] | undefined, complete: boolean) {
    const generation = ++this.generation;
    this.epoch++;
    this.fullTrack = complete ? content : null;
    this.lastPrune = 0;
    return this.enqueue(async () => {
      if (this.dead || generation !== this.generation) return;
      const old = this.renderer;
      this.renderer = null;
      await old?.destroy();
      this.canvas?.remove();
      this.canvas = null;
      const { default: JASSUB } = await import("jassub");
      if (this.dead || generation !== this.generation) return;
      // transferControlToOffscreen is single-use: each libass instance needs a fresh HTML canvas.
      const canvas = document.createElement("canvas");
      canvas.dataset.fusionAssCanvas = "";
      canvas.style.cssText = "position:absolute;inset:0;width:100%;height:100%;pointer-events:none";
      this.host.append(canvas);
      this.canvas = canvas;
      this.error = null;
      delete this.host.dataset.subtitleError;
      const renderer = new JASSUB({ canvas, subContent: content, fonts: fonts ?? [], queryFonts: false,
        libassMemoryLimit: 32, libassGlyphLimit: 1000 });
      this.renderer = renderer;
      await renderer.ready;
    });
  }

  pushPacket(packet: Packet) {
    const generation = this.generation, epoch = this.epoch;
    const text = decoder.decode(packet.data);
    // Movi packets use seconds; libass Matroska chunks use milliseconds.
    const start = Math.round(packet.timestamp * 1000);
    const duration = packet.duration > 0 ? Math.max(1, Math.round(packet.duration * 1000)) : 5000;
    return this.enqueue(async () => {
      if (this.dead || generation !== this.generation || epoch !== this.epoch || this.fullTrack !== null) return;
      await this.renderer?.renderer.processChunk(text, start, duration);
    });
  }

  render(mediaTime: number, width: number, height: number) {
    if (this.dead || this.rendering || width <= 0 || height <= 0) return Promise.resolve();
    const generation = this.generation, epoch = this.epoch;
    this.lastFrame = { mediaTime: mediaTime - this.delay, width, height, expectedDisplayTime: performance.now() };
    const frame = this.lastFrame;
    this.rendering = true;
    return this.enqueue(async () => {
      if (this.dead || generation !== this.generation || epoch !== this.epoch) return;
      await this.renderer?.manualRender(frame, true);
      if (this.fullTrack === null && mediaTime - this.lastPrune > 5) {
        this.lastPrune = mediaTime;
        await this.renderer?.renderer.pruneEvents(Math.round((mediaTime - 60) * 1000));
      }
    }).finally(() => { this.rendering = false; });
  }

  setDelay(seconds: number) { if (Number.isFinite(seconds)) this.delay = seconds; }

  clear() {
    this.epoch++;
    this.lastPrune = 0;
    const generation = this.generation;
    void this.enqueue(async () => {
      if (this.dead || generation !== this.generation || !this.renderer) return;
      await this.renderer.renderer.removeAllEvents();
      await this.renderer.manualRender(this.lastFrame, true);
      if (this.fullTrack !== null) await this.renderer.renderer.setTrack(this.fullTrack);
    });
  }

  destroy(): Promise<void> {
    if (this.dead) return this.tail;
    this.dead = true;
    this.generation++;
    this.epoch++;
    this.host.remove();
    return this.enqueue(async () => {
      const renderer = this.renderer;
      this.renderer = null;
      try { await renderer?.destroy(); }
      finally { this.canvas?.remove(); this.canvas = null; }
    });
  }
}
