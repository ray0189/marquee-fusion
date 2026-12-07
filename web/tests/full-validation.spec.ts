import { expect, test } from "@playwright/test";
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { execFileSync } from "node:child_process";

type Case = {
  id: string;
  generated?: boolean;
  forceSoftware?: boolean;
  url?: string;
  file?: string;
  video?: string;
  audio?: string;
  subtitle?: string;
  minWidth?: number;
  minBitrateMbps?: number;
};

const manifest = process.env.FUSION_REAL_MEDIA_MANIFEST;
const realCases: Case[] = manifest ? JSON.parse(readFileSync(manifest, "utf8")) : [];
const synthetic: Case = { id: "synthetic-h264-aac", url: "/bench-media/full-validation.mp4", video: "h264", minWidth: 1280 };
const seconds = Number(process.env.FUSION_SUSTAINED_SECONDS ?? 8);
const observations: object[] = [];

function safe(value: unknown): unknown {
  if (typeof value === "string") return value.replace(/https?:\/\/[^\s"'<>]+/g, "[redacted-url]");
  if (Array.isArray(value)) return value.map(safe);
  if (value && typeof value === "object") return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !/url|source|filename|path|token|session/i.test(key))
    .map(([key, entry]) => [key, safe(entry)]));
  return value;
}

test.beforeAll(() => {
  mkdirSync("bench-media", { recursive: true });
  copyFileSync("tests/fixtures/720p.mp4", "bench-media/full-validation.mp4");
});

test.afterEach(async ({ page }) => { await page.unrouteAll({ behavior: "ignoreErrors" }); });

test.afterAll(() => {
  if (!observations.length) return;
  // A run can contain private signed URLs. Only sanitized observations leave the test process.
  const out = resolve(process.env.FUSION_VALIDATION_OUTPUT ?? "test-results/full-validation.json");
  mkdirSync(resolve(out, ".."), { recursive: true });
  const previous = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")).tests ?? [] : [];
  const ids = new Set(observations.map(value => (value as { id: string }).id));
  const merged = [...previous.filter((value: { id: string }) => !ids.has(value.id)), ...observations];
  writeFileSync(out, JSON.stringify({ date: new Date().toISOString(), requestedWallSeconds: seconds,
    realManifestProvided: !!manifest, testOnlyRemoteRelay: !!process.env.FUSION_REMOTE_RELAY, tests: safe(merged) }, null, 2));
});

for (const media of [synthetic, ...realCases]) {
  test(`full Movi decoding: ${media.id}`, async ({ page, browser }) => {
    test.setTimeout(Math.max(90_000, (seconds + 65) * 1000));
    expect(Number.isFinite(seconds) && seconds >= 3 && seconds <= 7200).toBe(true);
    if (media.file) {
      expect(existsSync(media.file), `Missing local fixture for ${media.id}`).toBe(true);
      // Stream a user's own local test file without copying multi-gigabyte media into Git.
      const { statSync, openSync, readSync, closeSync } = await import("node:fs");
      const size = statSync(media.file).size;
      await page.route("**/full-validation-media", async route => {
        const request = route.request();
        if (request.method() === "HEAD") return route.fulfill({ headers: { "content-length": String(size), "accept-ranges": "bytes" }, body: "" });
        const match = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? "");
        const start = Number(match?.[1] ?? 0);
        const end = Math.min(size - 1, match?.[2] ? Number(match[2]) : start + 8 * 1024 ** 2 - 1);
        if (start >= size || end < start) return route.fulfill({ status: 416, headers: { "content-range": `bytes */${size}` }, body: "" });
        const fd = openSync(media.file!, "r");
        const bytes = Buffer.alloc(end - start + 1);
        let read = 0;
        try { while (read < bytes.length) { const n = readSync(fd, bytes, read, bytes.length - read, start + read); if (!n) break; read += n; } }
        finally { closeSync(fd); }
        return route.fulfill({ status: 206, headers: { "content-range": `bytes ${start}-${start + read - 1}/${size}`, "content-length": String(read), "accept-ranges": "bytes" }, body: bytes.subarray(0, read) });
      });
    }
    await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body style='margin:0;background:black'></body>" }));
    await page.goto("/");
    const policyRequests: string[] = [];
    await page.route("**/api/**", async route => {
      const request = route.request();
      const path = new URL(request.url()).pathname;
      if (media.url && request.url() === media.url && ["GET", "HEAD"].includes(request.method())) {
        if (!process.env.FUSION_REMOTE_RELAY) return route.continue();
        try {
          const response = await route.fetch({ timeout: 60000 });
          return await route.fulfill({ response, headers: { ...response.headers(), "access-control-allow-origin": "*" } });
        } catch {
          // Destroying the session cancels in-flight ranges. Do not leak signed URLs in teardown errors.
          return route.abort().catch(() => undefined);
        }
      }
      policyRequests.push(path);
      return route.abort();
    });
    const processMemory: { wallMs: number; rssBytes: number }[] = [];
    let memorySampling = false;
    const browserCDP = await browser.newBrowserCDPSession();
    const memoryStart = Date.now();
    const memoryTimer = setInterval(async () => {
      if (memorySampling || process.platform !== "darwin") return;
      memorySampling = true;
      try {
        const info = await browserCDP.send("SystemInfo.getProcessInfo");
        const ids = info.processInfo.map(process => process.id).filter(id => Number.isInteger(id) && id > 0);
        const rss = execFileSync("ps", ["-o", "rss=", "-p", ids.join(",")], { encoding: "utf8" });
        processMemory.push({ wallMs: Date.now() - memoryStart, rssBytes: rss.trim().split(/\s+/).reduce((sum, value) => sum + Number(value || 0) * 1024, 0) });
      } catch { /* A process can exit between enumeration and sampling. */ }
      finally { memorySampling = false; }
    }, 1000);
    let result;
    try { result = await page.evaluate(async ({ media, seconds }) => {
      const { MoviSession } = await import("/src/lib/fusion/movi-session.ts");
      if (media.forceSoftware) {
        const { setPreferences } = await import("/src/lib/fusion/preferences.ts");
        setPreferences({ softwareDecode: "always" });
      }
      const src = media.file ? `${location.origin}/full-validation-media` : new URL(media.url!, location.origin).href;
      const started = performance.now();
      const session = await MoviSession.open(src, 0, "en");
      session.mount(document.body);
      session.canvas.style.cssText = "width:100vw;height:100vh;object-fit:contain";
      const player = session.player;
      const errors: string[] = [];
      let decodedFrames = 0;
      let lastFramePts: number | null = null;
      let firstFrameMs: number | null = null;
      let seekEvents = 0;
      const samples: object[] = [];
      player.on("error", error => errors.push(error.name || "Error"));
      player.on("frame", frame => {
        decodedFrames++;
        lastFramePts = frame.timestamp;
        if (firstFrameMs === null) firstFrameMs = performance.now() - started;
      });
      player.on("seeked", () => seekEvents++);
      try {
        await player.play();
        const observeUntil = performance.now() + 15000;
        while ((player.getRenderHealth()?.framesPresented ?? 0) === 0 && performance.now() < observeUntil) await new Promise(resolve => setTimeout(resolve, 20));
        firstFrameMs = performance.now() - started;
        const wall = performance.now();
        let wraps = 0;
        while (performance.now() - wall < seconds * 1000) {
          await new Promise(resolve => setTimeout(resolve, 1000));
          const position = player.getCurrentTime();
          const duration = player.getDuration();
          const picture = player.getCurrentVideoFrame();
          const pictureTime = picture instanceof VideoFrame ? picture.timestamp / 1e6 : null;
          const heap = (performance as Performance & { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
          samples.push({ wallSeconds: (performance.now() - wall) / 1000, position, decodedFrames, heapBytes: heap,
            lastDecodedFramePts: lastFramePts, presentedPictureTime: pictureTime, pictureMinusAudioMasterMs: pictureTime === null ? null : (pictureTime - position) * 1000, renderHealth: player.getRenderHealth(),
            nativeStats: player.getStats(), sessionStats: session.stats() });
          // Short synthetic samples are looped by explicit seek, so sustained runtime stays meaningful.
          if (duration > 0 && position > duration - 2) { await player.seek(0); await player.play(); wraps++; }
        }
        const duration = player.getDuration();
        const target = Math.max(0.5, Math.min(duration * .6, duration - 2));
        const beforeSeek = performance.now();
        await player.seek(target);
        await player.play();
        const seekDeadline = performance.now() + 30000;
        while ((player.getState() === "seeking" || player.getCurrentTime() < target + .1) && performance.now() < seekDeadline) await new Promise(resolve => setTimeout(resolve, 50));
        const seekMs = performance.now() - beforeSeek;
        const position = player.getCurrentTime();
        const tracks = player.getTracks().map(track => ({ type: track.type, codec: track.codec, width: track.width,
          height: track.height, channels: track.channels, sampleRate: track.sampleRate }));
        const presentedFrames = samples.reduce((sum, sample) => Math.max(sum, (sample as { renderHealth?: { framesPresented?: number } }).renderHealth?.framesPresented ?? 0), 0);
        const result = { firstFrameMs, decodedFrames, presentedFrames, elapsedWallSeconds: (performance.now() - wall) / 1000,
          position, target, seekMs, seekEvents, wraps, tracks, samples, errors, state: player.getState(),
          sourceLocked: session.src === src, transportLocked: player.getSource()?.getKey() === src, sourceBitrateMbps: player.requiredLinkBps() / 1e6 };
        return result;
      } finally { player.pause(); session.destroy(); session.destroy(); session.canvas.remove(); }
    }, { media, seconds }); } finally { clearInterval(memoryTimer); await browserCDP.detach(); }
    observations.push({ id: media.id, synthetic: media === synthetic || !!media.generated, expected: { video: media.video, audio: media.audio,
      subtitle: media.subtitle, minWidth: media.minWidth, minBitrateMbps: media.minBitrateMbps }, ...result, processMemory });
    expect(policyRequests).toEqual([]);
    expect(result.errors).toEqual([]);
    expect(result.sourceLocked).toBe(true);
    expect(result.transportLocked).toBe(true);
    expect(result.presentedFrames).toBeGreaterThan(10);
    expect(result.state).not.toBe("seeking");
    expect(result.position).toBeGreaterThanOrEqual(result.target + .1);
    if (media.minWidth) expect(result.tracks.some(track => track.type === "video" && (track.width ?? 0) >= media.minWidth!)).toBe(true);
    if (media.video) expect(result.tracks.some(track => track.type === "video" && track.codec.toLowerCase().includes(media.video!.toLowerCase()))).toBe(true);
    if (media.audio) expect(result.tracks.some(track => track.type === "audio" && track.codec.toLowerCase().includes(media.audio!.toLowerCase()))).toBe(true);
    if (media.subtitle) expect(result.tracks.some(track => track.type === "subtitle" && track.codec.toLowerCase().includes(media.subtitle!.toLowerCase()))).toBe(true);
    if (media.forceSoftware) expect(result.samples.some(sample => String((sample as { nativeStats?: Record<string, unknown> }).nativeStats?.["Video Decoder"] ?? "").toLowerCase().includes("software"))).toBe(true);
    if (media.minBitrateMbps) {
      expect(result.sourceBitrateMbps, "Source size/duration must substantiate the high-bitrate classification").toBeGreaterThanOrEqual(media.minBitrateMbps);
    }
  });
}

test("real codec matrix requires explicitly supplied representative media", () => {
  test.skip(!manifest, "No private real-media manifest supplied. Real HEVC/AV1/HDR10/DTS/TrueHD/ASS/PGS validation has not run.");
  expect(realCases.length).toBeGreaterThan(0);
  expect(realCases.every(media => typeof media.id === "string" && !!(media.url || media.file))).toBe(true);
});
