/** One playable audio track as an engine offers it. */
export interface FusionAudio {
  index: number;
  label: string;
  lang: string;
  codec: string;
  copy: boolean; // false => converted in the browser (see `out`)
  out: "flac" | null; // codec used when converting
  channels: number; // Source channel count; conversion never implicitly downmixes.
}

/** Every audio track in the file, playable or not. */
export interface TrackInfo {
  codec: string;
  lang: string;
  label: string;
  decodable: boolean;
}

/** What the player needs from a browser-side playback session: FusionSession implements this contract. */
export interface EngineSession {
  readonly url: string;
  readonly src: string;
  duration: number;
  container: string;
  videoCodecString: string;
  allAudio: TrackInfo[];
  audios: FusionAudio[];
  audioIndex: number;
  onError: (e: unknown) => void;
  onAudioSwitched: () => void;
  readonly appended: number;
  /** Fusion uses the browser media clock. */
  readonly engine: "fusion";
  bind(video: HTMLVideoElement): void;
  switchAudio(i: number): Promise<void>;
  destroy(): void;
}

