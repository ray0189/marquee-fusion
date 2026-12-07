import type { MoviPlayer } from "movi-player/player";
import { AssRenderer } from "./ass-renderer";

/** Last selection wins; bitmap/text decoder setup must go through Movi's public async selection API. */
export class SubtitleSelectionController {
  private ass: AssRenderer | null = null;
  private tail: Promise<void> = Promise.resolve();
  private generation = 0;
  private dead = false;

  constructor(private readonly player: MoviPlayer, private readonly overlay: HTMLElement,
    private readonly onError: (error: unknown) => void = () => undefined) {}

  private enqueue(operation: () => Promise<void>) {
    this.tail = this.tail.then(operation).catch(error => {
      if (!this.dead) try { this.onError(error); } catch { /* Subtitle errors must not reject an unobserved renderer hook. */ }
    });
    return this.tail;
  }

  select(id: number | null): Promise<void> {
    const generation = ++this.generation;
    return this.enqueue(async () => {
      if (this.dead || generation !== this.generation) return;
      this.player.setSubtitleRenderer(null);
      await this.ass?.destroy(); this.ass = null;
      if (this.dead || generation !== this.generation) return;
      const track = id === null ? null : this.player.getSubtitleTracks().find(track => track.id === id);
      if (id !== null && !track) throw new Error("Selected subtitle track is unavailable");
      if (track && ["ass", "ssa"].includes(track.codec.toLowerCase())) {
        this.ass = new AssRenderer(this.overlay, this.onError);
        this.player.setSubtitleRenderer(this.ass);
      }
      const selected = await this.player.selectSubtitleTrack(id);
      if (id !== null && !selected) throw new Error("This subtitle format could not be decoded");
    });
  }

  selectExternalAss(content: string, fonts?: Uint8Array[]): Promise<void> {
    const generation = ++this.generation;
    return this.enqueue(async () => {
      if (this.dead || generation !== this.generation) return;
      this.player.setSubtitleRenderer(null);
      await this.player.selectSubtitleTrack(null);
      await this.ass?.destroy(); this.ass = null;
      if (this.dead || generation !== this.generation) return;
      const renderer = new AssRenderer(this.overlay, this.onError);
      this.ass = renderer;
      await renderer.loadText(content, fonts);
      if (this.dead || generation !== this.generation) return;
      this.player.setSubtitleRenderer(renderer);
    });
  }

  destroy(): Promise<void> {
    if (this.dead) return this.tail;
    this.dead = true;
    this.generation++;
    this.player.setSubtitleRenderer(null);
    return this.enqueue(async () => { await this.ass?.destroy(); this.ass = null; });
  }
}
