import { Output, BufferTarget, Mp4OutputFormat, MkvOutputFormat, CanvasSource, AudioSampleSource, AudioSample } from "mediabunny";

export async function fixture(width: number, height: number, mkv = false) {
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext("2d")!;
  const target = new BufferTarget();
  const output = new Output({ target, format: mkv ? new MkvOutputFormat() : new Mp4OutputFormat({ fastStart: "in-memory" }) });
  const video = new CanvasSource(canvas, { codec: "avc", bitrate: 4_000_000, keyFrameInterval: 1 });
  const audio = new AudioSampleSource({ codec: "aac", bitrate: 128_000 });
  const secondAudio = new AudioSampleSource({ codec: "aac", bitrate: 128_000 });
  output.addAudioTrack(secondAudio, { languageCode: "fra", name: "French" });
  output.addVideoTrack(video, { frameRate: 24 });
  output.addAudioTrack(audio, { languageCode: "eng", name: "English" });
  await output.start();
  await Promise.all([
    (async () => {
      for (let i = 0; i < 12 * 24; i++) {
        ctx.fillStyle = i % 24 === 0 ? "white" : "#0c1822";
        ctx.fillRect(0, 0, width, height);
        ctx.fillStyle = "#efaa44";
        ctx.fillRect((i * 29) % width, height / 2, width / 8, height / 8);
        await video.add(i / 24, 1 / 24);
      }
      video.close();
    })(),
    (async () => {
      for (let i = 0; i < 120; i++) {
        const samples = new Float32Array(4800 * 2);
        for (let n = 0; n < 4800; n++) samples[2 * n] = samples[2 * n + 1] = .1 * Math.sin(2 * Math.PI * 440 * (i * 4800 + n) / 48000);
        const sample = new AudioSample({ data: samples, format: "f32", sampleRate: 48000, numberOfChannels: 2, timestamp: i / 10 });
        await Promise.all([audio.add(sample), secondAudio.add(sample)]);
        sample.close();
      }
      audio.close();
      secondAudio.close();
    })(),
  ]);
  await output.finalize();
  return Array.from(new Uint8Array(target.buffer!));
}
