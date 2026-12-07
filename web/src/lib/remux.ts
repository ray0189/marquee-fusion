/** Fusion keeps original encoded video and a single browser A/V clock. */
import { hvccLengthSize, stripEnhancementLayer } from "./fusion/dovi";
import { aacCopyUnsafe, fixFlacSampleSize, muxedCodecString } from "./fusion/lane";
import type { Conversion, Input, InputAudioTrack } from "mediabunny";
import { isManagedMse, msConstructor } from "./device";
import { createFusionSource } from "./fusion/source";

export class RemuxUnsupported extends Error {}

// Shared Fusion audio selection: audio track scoring and the track types.
export { audioScore } from "./fusion/audio";
import { audioScore } from "./fusion/audio";
import type { FusionAudio, TrackInfo } from "./fusion/types";
export type { TrackInfo };
export type RemuxAudio = FusionAudio;

// Aggregate compressed-media budget; short startup buffering grows from measured bitrate.
const BUFFER_MIN = 4;
const BUFFER_MAX = 120;
// Desktop 120 MB: Chrome caps buffered video at ~150 MB, and aiming at 140 MB hit that cap on 4K files
// ("SourceBuffer is full", then a fall back to the TorBox transcode).
const MEM_BUDGET = (/iPhone|iPad|Android/i.test(typeof navigator === "undefined" ? "" : navigator.userAgent) ? 80 : 120) * 1024 * 1024;
// Kept behind the playhead (for short rewinds): about 15 MB, 5-30 s depending on the bitrate. A flat 30 s was ~42 MB
// of 4K, which with the data ahead went over Chrome's ~150 MB video cap: Chrome then evicted data itself, sometimes
// just ahead of the playhead, and playback stalled on the hole.
const BEHIND_BYTES = 15 * 1024 * 1024;

/** Desktop and Android: MediaSource. iPhone (iOS 17.1+): ManagedMediaSource, same idea with the OS in charge of buffering. */
export const remuxSupported = () => {
  const M = msConstructor();
  return !!M && typeof M.isTypeSupported === "function" && typeof Worker !== "undefined";
};
const msTypeOk = (t: string) => !!msConstructor()?.isTypeSupported(t);

/** Start loading the conversion code before it's needed (called when the watch page opens). */
export function warmRemux() {
  if (!remuxSupported()) return;
  void import("mediabunny").catch(() => undefined);
  // The AC-3 decoder (~1.2 MB) is fetched in open() only when a file actually has AC-3 audio; preloading it
  // here made every play on Chrome/Firefox download it while competing with the first video bytes.
}

const OUT_CPS = { aac: "mp4a.40.2", flac: "flac" } as const;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class FusionSession {
  readonly engine = "legacy" as const;
  readonly url: string;
  duration = 0;
  /** What the file really contains (not what the release name says). */
  container = "";
  videoCodecString = "";
  allAudio: TrackInfo[] = [];
  audios: RemuxAudio[] = [];
  audioIndex = 0;
  onError: (e: unknown) => void = () => undefined;
  onAudioSwitched: () => void = () => undefined;

  private mse = new (msConstructor()!)();
  private video: HTMLVideoElement | null = null;
  private gen = 0;
  private dead = false;
  private videoCodec = "";
  private mb!: typeof import("mediabunny");
  private input!: Input;
  private tracks: InputAudioTrack[] = [];
  private transition: Promise<void> = Promise.resolve();
  private serial(operation: () => Promise<void>): Promise<void> {
    const next = this.transition.then(() => this.dead ? undefined : operation());
    this.transition = next.catch(() => undefined);
    return next;
  }
  private pendingSeek: number | null = null;
  /** One session manages separate audio/video SourceBuffers on the same browser media timeline. */
  private lanes: Lane[] = [];
  /** Bytes pushed into the player so far: lets the watchdog tell "slow" from "stuck". */
  get appended() {
    return this.lanes.reduce((n, l) => n + l.appended, 0);
  }

  private constructor(readonly src: string, private startAt: number) {
    this.url = URL.createObjectURL(this.mse);
  }

  /** Probe the file. Throws RemuxUnsupported when this browser can't play the video track without re-encoding. */
  static async open(src: string, startAt: number, preferredLang: string, signal?: AbortSignal): Promise<FusionSession> {
    if (!remuxSupported()) throw new RemuxUnsupported("No Media Source support");
    const s = new FusionSession(src, startAt);
    let rejectAbort: (reason: unknown) => void = () => undefined;
    const aborted = new Promise<never>((_, reject) => { rejectAbort = reject; });
    const abort = () => { s.destroy(); rejectAbort(signal?.reason ?? new Error("Media probe aborted")); };
    signal?.addEventListener("abort", abort, { once: true });
    try {
      signal?.throwIfAborted();
      await Promise.race([s.probe(preferredLang), aborted]);
      signal?.throwIfAborted();
    } catch (e) {
      s.destroy();
      throw e;
    } finally {
      signal?.removeEventListener("abort", abort);
    }
    return s;
  }

  private async probe(preferredLang: string) {
    const mb = (this.mb = await import("mediabunny"));
    if (this.dead) throw new Error("Session disposed during probe");
    this.input = new mb.Input({
      source: createFusionSource(mb, this.src),
      formats: mb.ALL_FORMATS,
    });
    const v = await this.input.getPrimaryVideoTrack();
    if (!v) throw new RemuxUnsupported("No video track");
    this.videoCodec = muxedCodecString((await v.getCodecParameterString()) ?? "");
    this.videoCodecString = this.videoCodec;
    this.container = (await this.input.getMimeType().catch(() => "")).split(";")[0].trim();
    if (!this.videoCodec || !msTypeOk(`video/mp4; codecs="${this.videoCodec}"`)) throw new RemuxUnsupported(`Video codec ${this.videoCodec || "?"} not playable here`);

    this.duration = (await this.input.getDurationFromMetadata()) ?? (await this.input.computeDuration());

    this.tracks = await this.input.getAudioTracks();
    // Inspect every track at once: one round of metadata reads instead of one per track.
    const meta = await Promise.all(this.tracks.map(async (t) => ({ codec: (await t.getCodec()) ?? "", cps: (await t.getCodecParameterString()) ?? "" })));
    const copyable = meta.map((m, i) => !!m.cps && msTypeOk(`audio/mp4; codecs="${m.cps}"`) && !aacCopyUnsafe(m.codec, this.tracks[i].numberOfChannels || 2));
    // Only load the decoder needed for a quality-preserving conversion of this file.
    const need = (c: string) => meta.some((m, i) => !copyable[i] && m.codec === c);
    await Promise.all([
      need("ac3") ? import("@mediabunny/ac3").then((m) => m.registerAc3Decoder()) : null,
    ]);
    // DTS may decode only its lossy core; TrueHD/E-AC-3 can carry object metadata that PCM cannot retain.
    // Without positive fidelity evidence, preserve those bitstreams or report unsupported playback.
    const pcmSafe = new Set(["aac", "mp3", "opus", "vorbis", "ac3"]);
    const decodable = await Promise.all(this.tracks.map((t, i) => copyable[i]
      ? Promise.resolve(true)
      : pcmSafe.has(meta[i].codec) ? t.canDecode().catch(() => false) : Promise.resolve(false)));
    const encoder = decodable.some((d, i) => d && !copyable[i]) ? await this.pickEncoder() : null;
    for (const [i, t] of this.tracks.entries()) {
      const { codec } = meta[i];
      const copy = copyable[i];
      const out: RemuxAudio["out"] = copy ? null : decodable[i] ? encoder : null;
      const ok = copy || (decodable[i] && !!out);
      console.debug("[marquee] remux audio", i, codec, { copy, dec: decodable[i], out });
      const label = t.name || (t.languageCode && t.languageCode !== "und" ? t.languageCode.toUpperCase() : `Track ${i + 1}`);
      this.allAudio.push({ codec, lang: t.languageCode || "", label, decodable: ok });
      if (!ok) continue; // nothing here can decode it (an unusual codec, or the decoder failed to load)
      this.audios.push({ index: i, label, lang: t.languageCode || "", codec, copy, out, channels: t.numberOfChannels || 2 });
    }
    const best = this.audios.reduce((bi, a, i, all) => (audioScore(a, preferredLang) > audioScore(all[bi], preferredLang) ? i : bi), 0);
    this.audioIndex = this.audios.length ? best : 0;
  }

  /** Lossless PCM packaging when MSE supports FLAC; never substitute a lossy encoder. */
  private encoder: RemuxAudio["out"] | undefined;
  private async pickEncoder(): Promise<RemuxAudio["out"]> {
    if (this.encoder !== undefined) return this.encoder;
    if (msTypeOk('audio/mp4; codecs="flac"')) {
      (await import("@mediabunny/flac-encoder")).registerFlacEncoder();
      return (this.encoder = "flac");
    }
    return (this.encoder = null);
  }

  /** Wire up the <video> that is playing this session's object URL. */
  bind(video: HTMLVideoElement) {
    this.video = video;
    if (isManagedMse()) video.disableRemotePlayback = true; // required by ManagedMediaSource (iOS) unless an AirPlay source is given
    const open = () => void this.serial(() => this.begin(this.startAt)).catch((e) => this.fail(e));
    if (this.mse.readyState === "open") open();
    else this.mse.addEventListener("sourceopen", open, { once: true });
    video.addEventListener("seeking", this.onSeeking);
    video.addEventListener("timeupdate", this.onTime);
  }

  private onSeeking = () => {
    const v = this.video;
    if (!v || !this.lanes.length) return;
    if (!this.buffered(v.currentTime)) this.seekTo(v.currentTime);
  };
  /** Seeks that land while another is still starting used to be dropped (begin() bails while opening), leaving
   *  the player waiting on a spot nothing converts until the stall watchdog fired. Keep only the latest target
   *  and run it as soon as the current start finishes. */
  private wantAt: number | null = null;
  private seeking = false;
  private seekTo(t: number) {
    this.wantAt = t;
    if (this.seeking) return;
    this.seeking = true;
    void (async () => {
      try {
        while (this.wantAt !== null && !this.dead) {
          const at = this.wantAt;
          this.wantAt = null;
          if (this.buffered(at)) continue; // a later conversion already covers it
          await this.serial(() => this.restart(at));
        }
      } catch (e) {
        this.fail(e);
      } finally {
        this.seeking = false;
      }
    })();
  }
  private lastTrim = 0;
  private onTime = () => {
    const v = this.video;
    if (!v || !this.lanes.length || Math.abs(v.currentTime - this.lastTrim) < 5) return;
    this.lastTrim = v.currentTime;
    for (const l of this.lanes) {
      const behind = l.rate ? Math.max(5, Math.min(30, BEHIND_BYTES / l.rate)) : 30;
      const cut = v.currentTime - behind;
      if (cut > 1 && l.sb && !l.sb.updating) l.chain = l.chain.then(() => this.removeRange(l, 0, cut)).catch(() => undefined);
    }
  };

  /** Playable at t: every lane has data there (the <video> reports the overlap of all its buffers). */
  private buffered(t: number): boolean {
    const b = this.video?.buffered;
    if (!b) return false;
    for (let i = 0; i < b.length; i++) if (t >= b.start(i) - 0.05 && t <= b.end(i) - 0.5) return true;
    return false;
  }
  private laneAhead(l: Lane): number {
    const v = this.video;
    const b = l.sb?.buffered;
    if (!v || !b) return 0;
    for (let i = 0; i < b.length; i++) if (v.currentTime >= b.start(i) - 0.05 && v.currentTime <= b.end(i)) return b.end(i) - v.currentTime;
    return 0;
  }

  async switchAudio(i: number) {
    await this.serial(async () => {
      if (i === this.audioIndex || !this.audios[i]) return;
      this.audioIndex = i;
      const at = this.video?.currentTime ?? 0;
      if (this.lanes[1]) await this.restartLane(this.lanes[1], at);
      else await this.restart(at);
      this.onAudioSwitched();
    });
  }

  private async restart(at: number) {
    this.gen++;
    for (const l of this.lanes) await this.stopLane(l);
    await this.begin(at);
  }

  private async stopLane(l: Lane) {
    l.gen++;
    const c = l.conversion;
    const stop = l.stop;
    l.conversion = null;
    l.stop = null;
    await (stop ? stop() : c?.cancel())?.catch(() => undefined);
    await l.chain.catch(() => undefined);
  }

  private audioCpsCache = new Map<number, string>();
  private audioMime(a: RemuxAudio): string {
    return a.copy ? this.audioCpsCache.get(a.index) ?? "mp4a.40.2" : OUT_CPS[a.out!];
  }
  private async ensureCps(a: RemuxAudio | undefined) {
    if (a?.copy && !this.audioCpsCache.has(a.index)) this.audioCpsCache.set(a.index, (await this.tracks[a.index].getCodecParameterString()) ?? "mp4a.40.2");
  }
  private mimeFor(kind: Lane["kind"], a: RemuxAudio | undefined): string {
    if (kind === "video") return `video/mp4; codecs="${this.videoCodec}"`;
    if (kind === "audio") return `audio/mp4; codecs="${this.audioMime(a!)}"`;
    return `video/mp4; codecs="${this.videoCodec}${a ? `,${this.audioMime(a)}` : ""}"`;
  }

  /** (Re)prepare a lane's SourceBuffer for a new start time: clear it, switch its type, set the offset. */
  private async resetBuffer(l: Lane, start: number, mime: string) {
    if (!l.sb) {
      l.sb = this.mse.addSourceBuffer(mime);
      l.sb.mode = "segments";
    } else {
      await this.idle(l);
      if (this.mse.readyState === "open") l.sb.abort();
      await this.removeRange(l, 0, Infinity);
      if (typeof l.sb.changeType === "function") l.sb.changeType(mime);
      else {
        this.mse.removeSourceBuffer(l.sb); // browsers without changeType: start a fresh buffer instead
        l.sb = this.mse.addSourceBuffer(mime);
        l.sb.mode = "segments";
      }
    }
    l.sb.timestampOffset = start;
    l.done = false;
    l.until = 0;
  }

  private async begin(at: number) {
    if (this.dead) return;
    {
      this.gen++;
      const audio = this.audios[this.audioIndex];
      await this.ensureCps(audio);
      const start = Math.max(0, Math.min(at, Math.max(0, this.duration - 1)));
      if (!this.lanes.length) {
        // All SourceBuffers must exist before any data is appended, so the layout is fixed for the session.
        // Video always goes through our own copy pipeline (separate from the sound), which trusts the file's key
        // frames. A combined lane ran video through mediabunny's Conversion, which left gaps after the first
        // fragment on some files: the picture froze a few seconds in with minutes buffered past the gap.
        this.lanes = audio ? [new Lane("video"), new Lane("audio")] : [new Lane("video")];
        for (const l of this.lanes) {
          l.sb = this.mse.addSourceBuffer(this.mimeFor(l.kind, audio));
          l.sb.mode = "segments";
        }
        this.mse.duration = this.duration;
      }
      for (const l of this.lanes) await this.resetBuffer(l, start, this.mimeFor(l.kind, audio));
      this.pendingSeek = start > 0.5 ? start : null;
      this.lastTrim = 0;
      for (const l of this.lanes) await this.startLane(l, start);
    }
  }

  /** Restart just one lane (the audio lane on a language switch) at `at`, leaving the others playing. */
  private async restartLane(l: Lane, at: number) {
    await this.stopLane(l);
    const audio = this.audios[this.audioIndex];
    await this.ensureCps(audio);
    const start = Math.max(0, Math.min(at, Math.max(0, this.duration - 1)));
    await this.resetBuffer(l, start, this.mimeFor(l.kind, audio));
    await this.startLane(l, start);
  }

  private async startLane(l: Lane, start: number) {
    if (l.kind === "video") return this.startVideoCopy(l, start);
    const mb = this.mb;
    const gen = ++l.gen;
    const audio = this.audios[this.audioIndex];
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 1 }),
      target: new mb.StreamTarget(new WritableStream({ write: (chunk) => this.push(l, gen, chunk.data) }), { chunked: false }),
    });
    const wanted = audio ? this.tracks[audio.index] : null;
    const audioCfg = (t: InputAudioTrack) =>
      wanted && t === wanted
        ? audio!.copy
          ? {}
          : {
              codec: audio!.out!,
              ...(audio!.out === "flac" ? { sampleFormat: "s32" as const } : {}),
              // Keep the source channel layout; unsupported layouts fail instead of silently downmixing.
              numberOfChannels: audio!.channels,
            }
        : { discard: true };
    const conversion = await mb.Conversion.init({
      input: this.input,
      output,
      trim: { start },
      video: l.kind === "audio" ? { discard: true } : { forceTranscode: false },
      audio: audioCfg, // video lanes never get here (startVideoCopy)
      subtitle: { discard: true },
      showWarnings: false,
    } as never);
    if (!conversion.isValid) throw new RemuxUnsupported("Conversion not possible in this browser");
    l.conversion = conversion;
    void this.pump(l, gen, conversion, start);
  }

  /**
   * Video lane: copy the video packets ourselves instead of through Conversion, which re-verifies every key frame
   * and, on Chromium, only accepts true IDR frames. Blu-ray encodes are open-GOP (key frames are plain I-frames
   * with a recovery point), so a whole film could have one IDR: fragments then grew to ~90 s before anything
   * played, and every seek restarted from 0:00. Here the file's own key-frame marks are trusted: fragments every
   * ~second, and seeks start at the nearest key frame.
   */
  private async startVideoCopy(l: Lane, start: number) {
    const mb = this.mb;
    const gen = ++l.gen;
    const track = (await this.input.getPrimaryVideoTrack())!;
    const sink = new mb.EncodedPacketSink(track);
    const first = (await sink.getKeyPacket(start)) ?? (await sink.getFirstKeyPacket());
    if (!first) throw new RemuxUnsupported("No key frame to start from");
    // Timestamps go in relative to the start key frame; the SourceBuffer puts them back on the film's timeline.
    // Set before the muxer writes anything: browsers refuse to change the offset mid-append.
    const base = first.timestamp;
    await this.idle(l);
    l.sb!.timestampOffset = base;
    const output = new mb.Output({
      format: new mb.Mp4OutputFormat({ fastStart: "fragmented", minimumFragmentDuration: 1 }),
      target: new mb.StreamTarget(new WritableStream({ write: (chunk) => this.push(l, gen, chunk.data) }), { chunked: false }),
    });
    const source = new mb.EncodedVideoPacketSource((await track.getCodec())!);
    output.addVideoTrack(source);
    await output.start();
    l.stop = async () => {
      await output.cancel().catch(() => undefined);
    };
    void this.videoPump(l, gen, sink, first, base, start, output, source, { decoderConfig: (await track.getDecoderConfig()) ?? undefined });
  }

  private async videoPump(
    l: Lane,
    gen: number,
    sink: import("mediabunny").EncodedPacketSink,
    first: import("mediabunny").EncodedPacket,
    base: number,
    start: number,
    output: import("mediabunny").Output,
    source: import("mediabunny").EncodedVideoPacketSource,
    meta: { decoderConfig?: VideoDecoderConfig },
  ) {
    const audioLane = this.lanes[1] ?? null;
    const lengthSize = /^(hev1|hvc1)/.test(this.videoCodec) ? hvccLengthSize(meta.decoderConfig?.description) : null;
    let n = 0;
    let firstGop = true;
    let lastBytes = l.appended;
    let lastAt = 0;
    try {
      for await (const p of sink.packets(first)) {
        if (this.dead || gen !== l.gen) return;
        // Leading frames right after an open-GOP key frame belong to the previous group and can't be decoded
        // from here; drop them in the first group only.
        if (firstGop && p.timestamp < base) continue;
        if (p.type === "key" && p !== first && p.timestamp > base) firstGop = false;
        if (n++ % 24 === 0) {
          // Pace: stop while enough is buffered, or while running more than 30 s ahead of the audio lane.
          while (!this.dead && gen === l.gen && (this.laneAhead(l) > this.aheadTarget(l) || (audioLane && !audioLane.done && l.until > audioLane.until + 30))) await sleep(300);
          if (this.dead || gen !== l.gen) return;
        }
        // Dolby Vision profile 7: keep the base layer only (Apple's decoder shows nothing with the EL present).
        const data = lengthSize ? stripEnhancementLayer(p.data, lengthSize) : p.data;
        await source.add(data === p.data ? p.clone({ timestamp: p.timestamp - base }) : new this.mb.EncodedPacket(data, p.type, p.timestamp - base, p.duration), n === 1 ? meta : undefined);
        l.until = p.timestamp - start;
        if (l.until - lastAt >= 2) {
          const r = (l.appended - lastBytes) / (l.until - lastAt);
          if (r > 0) l.rate = l.rate ? l.rate * 0.7 + r * 0.3 : r;
          l.squeeze = Math.min(1, l.squeeze + 0.02);
          lastBytes = l.appended;
          lastAt = l.until;
        }
      }
      if (gen !== l.gen) return;
      await output.finalize();
      await l.chain;
      l.done = true;
      if (!this.dead && gen === l.gen && this.lanes.every((x) => x.done) && this.mse.readyState === "open") this.mse.endOfStream();
    } catch (e) {
      if (!this.dead && gen === l.gen && !/cancel/i.test(String((e as Error)?.message ?? e))) this.fail(e);
    }
  }

  private aheadTarget(l: Lane): number {
    const totalRate = this.lanes.reduce((sum, lane) => sum + lane.rate, 0);
    if (!totalRate) return BUFFER_MIN;
    return Math.max(2, Math.min(BUFFER_MAX, MEM_BUDGET / totalRate) * l.squeeze);
  }

  /** Convert in growing steps, pausing while enough is buffered ahead of the playhead. */
  private async pump(l: Lane, gen: number, c: Conversion, start: number) {
    try {
      // Start small so the first picture appears fast (a 4K remux is ~10 MB per second of film), then grow.
      let step = 2;
      for (;;) {
        if (this.dead || gen !== l.gen) return;
        if (this.laneAhead(l) > this.aheadTarget(l)) {
          await sleep(400);
          continue;
        }
        l.until += step;
        const before = l.appended;
        await c.execute({ until: l.until });
        const r = (l.appended - before) / step; // this step's bytes per second of film
        if (r > 0) l.rate = l.rate ? l.rate * 0.7 + r * 0.3 : r;
        l.squeeze = Math.min(1, l.squeeze + 0.02);
        step = Math.min(20, Math.ceil(step * 2));
        if (c.state === "done" || l.until > this.duration - start + 30) break;
      }
      await l.chain;
      l.done = true;
      if (!this.dead && gen === l.gen && this.lanes.every((x) => x.done) && this.mse.readyState === "open") this.mse.endOfStream();
    } catch (e) {
      if (!this.dead && gen === l.gen && !String((e as Error)?.name).includes("Cancel")) this.fail(e);
    }
  }

  // --- SourceBuffer plumbing ---------------------------------------------------------------

  private push(l: Lane, gen: number, data: Uint8Array): Promise<void> {
    if (gen !== l.gen || this.dead) return Promise.resolve();
    const copy = new Uint8Array(data); // the muxer may reuse its buffer
    l.chain = l.chain.then(() => (gen === l.gen && !this.dead ? this.append(l, copy) : undefined));
    return l.chain;
  }

  private idle(l: Lane): Promise<void> {
    const sb = l.sb;
    if (!sb || !sb.updating) return Promise.resolve();
    return new Promise((r) => sb.addEventListener("updateend", () => r(), { once: true }));
  }

  private async append(l: Lane, data: Uint8Array, retry = true): Promise<void> {
    const sb = l.sb!;
    if (l.kind !== "video") data = fixFlacSampleSize(data);
    l.appended += data.byteLength;
    await this.idle(l);
    try {
      await this.update(sb, () => sb.appendBuffer(data as BufferSource as ArrayBuffer));
    } catch (e) {
      if (retry && (e as DOMException)?.name === "QuotaExceededError") {
        // The browser's memory cap: aim lower from now on, free what's behind, and wait for playback to make
        // room, rather than giving up (which would drop to TorBox's slower transcode).
        l.appended -= data.byteLength;
        l.squeeze = Math.max(0.25, l.squeeze * 0.7);
        // Only time spent playing counts towards giving up: while paused nothing can free space, and a viewer who
        // pauses with a full buffer must not be sent to the transcode.
        for (let waited = 0; waited < 60 && !this.dead; ) {
          const t = this.video?.currentTime ?? 0;
          if (t > 5) await this.removeRange(l, 0, t - 5);
          try {
            return await this.append(l, data, false);
          } catch (e2) {
            if ((e2 as DOMException)?.name !== "QuotaExceededError") throw e2;
            l.appended -= data.byteLength;
            await sleep(1000);
            if (this.video && !this.video.paused) waited++;
          }
        }
      }
      throw e;
    }
    const v = this.video;
    if (v && this.pendingSeek !== null && v.buffered.length && this.pendingSeek >= v.buffered.start(0) - 0.1) {
      const t = this.pendingSeek;
      this.pendingSeek = null;
      if (Math.abs(v.currentTime - t) > 0.3) v.currentTime = t;
    }
  }

  private async removeRange(l: Lane, from: number, to: number) {
    const sb = l.sb;
    if (!sb || this.mse.readyState !== "open") return;
    await this.idle(l);
    await this.update(sb, () => sb.remove(from, to));
  }

  private update(sb: SourceBuffer, action: () => void): Promise<void> {
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        sb.removeEventListener("updateend", done);
        sb.removeEventListener("error", failed);
        sb.removeEventListener("abort", failed);
      };
      const done = () => { cleanup(); resolve(); };
      const failed = () => { cleanup(); reject(new Error("SourceBuffer update failed")); };
      sb.addEventListener("updateend", done);
      sb.addEventListener("error", failed);
      sb.addEventListener("abort", failed);
      try { action(); } catch (error) { cleanup(); reject(error); }
    });
  }

  private fail(e: unknown) {
    if (this.dead) return;
    console.error("[marquee] remux error", e);
    this.onError(e);
  }

  destroy() {
    this.dead = true;
    this.gen++;
    this.video?.removeEventListener("seeking", this.onSeeking);
    this.video?.removeEventListener("timeupdate", this.onTime);
    for (const l of this.lanes) {
      l.gen++;
      void (l.stop ? l.stop() : l.conversion?.cancel())?.catch(() => undefined);
    }
    try {
      this.input?.dispose();
    } catch {
      /* already disposed */
    }
    URL.revokeObjectURL(this.url);
  }
}

/** One SourceBuffer and the conversion feeding it: "av" (both tracks), or "video" / "audio" in split mode. */
class Lane {
  sb: SourceBuffer | null = null;
  conversion: Conversion | null = null;
  chain: Promise<void> = Promise.resolve();
  gen = 0;
  appended = 0;
  rate = 0; // bytes per second of film, measured as it converts
  squeeze = 1; // shrinks when the browser refuses more data (its memory cap), recovers slowly
  until = 0; // seconds converted since this lane's start
  done = false;
  stop: (() => Promise<void>) | null = null; // the video lane's own copy pipeline (no Conversion)
  constructor(readonly kind: "av" | "video" | "audio") {}
}
