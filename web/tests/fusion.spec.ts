import { test, expect } from "@playwright/test";
import { copyFileSync, mkdirSync, writeFileSync } from "node:fs";

const results: object[] = [];
test.beforeAll(async ({ browser }) => {
  mkdirSync("bench-media", { recursive: true });
  if (!process.env.GENERATE_FIXTURES) {
    for (const name of ["720p.mp4", "4k.mkv"]) copyFileSync(`tests/fixtures/${name}`, `bench-media/${name}`);
    return;
  }
  const page = await browser.newPage();
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("http://127.0.0.1:5173/");
  mkdirSync("bench-media", { recursive: true });
  for (const [name, width, height, mkv] of [["720p.mp4", 1280, 720, false], ["4k.mkv", 3840, 2160, true]] as const) {
    const bytes = await page.evaluate(async ({ width, height, mkv }) => {
      const { fixture } = await import("/tests/harness.ts");
      return fixture(width, height, mkv);
    }, { width, height, mkv });
    writeFileSync(`bench-media/${name}`, Buffer.from(bytes));
    mkdirSync("tests/fixtures", { recursive: true });
    writeFileSync(`tests/fixtures/${name}`, Buffer.from(bytes));
  }
  await page.close();
});

test.afterAll(() => {
  mkdirSync("../docs/benchmarks", { recursive: true });
  writeFileSync("../docs/benchmarks/chromium.json", JSON.stringify({ date: new Date().toISOString(), fixture: "12s synthetic H.264/AAC, 24fps, flat background and moving rectangle; not representative HDR or remux bitrate", results }, null, 2));
});

for (const file of ["720p.mp4", "4k.mkv"]) {
  for (const engine of ["native", "fusion"]) {
    test(`${engine}: ${file} playback, seek, teardown`, async ({ page, browserName }) => {
      await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
      await page.goto("/");
      const decoderProperties: Record<string, string> = {};
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Media.enable");
      cdp.on("Media.playerPropertiesChanged", event => {
        for (const property of event.properties) if (/decoder|platform|resolution/i.test(property.name)) decoderProperties[property.name] = property.value;
      });
      const result = await page.evaluate(async ({ file, engine }) => {
        const { FusionSession } = await import("/src/lib/remux.ts");
        const video = document.createElement("video");
        document.body.append(video);
        const start = performance.now();
        const session = engine === "fusion" ? await FusionSession.open(`${location.origin}/bench-media/${file}`, 0, "en") : null;
        const errors: string[] = [];
        if (session) session.onError = e => errors.push(String(e));
        const wait = (event: string, action: () => void) => new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error(`Timeout: ${event}; errors=${errors}; ready=${video.readyState}`)), 25000);
          video.addEventListener(event, () => { clearTimeout(timer); resolve(); }, { once: true });
          action();
        });
        const firstFrame = new Promise<number>(resolve => video.requestVideoFrameCallback(() => resolve(performance.now() - start)));
        video.src = session?.url ?? `/bench-media/${file}`;
        session?.bind(video);
        await wait("playing", () => { void video.play(); });
        const startupMs = await firstFrame;
        await new Promise(resolve => setTimeout(resolve, 2000));
        const seekStart = performance.now();
        await wait("seeked", () => { video.currentTime = 8; });
        const seekMs = performance.now() - seekStart;
        await new Promise(resolve => setTimeout(resolve, 1200));
        const quality = video.getVideoPlaybackQuality();
        const result = { startupMs, seekMs, position: video.currentTime, width: video.videoWidth, height: video.videoHeight,
          totalFrames: quality.totalVideoFrames, droppedFrames: quality.droppedVideoFrames, appendedBytes: session?.appended ?? null,
          heapBytes: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
          errors, userAgent: navigator.userAgent };
        video.pause();
        session?.destroy();
        session?.destroy();
        video.removeAttribute("src"); video.load(); video.remove();
        return result;
      }, { file, engine });
      results.push({ browserName, file, engine, ...result, decoderProperties });
      expect(result.errors).toEqual([]);
      expect(result.position).toBeGreaterThan(8);
      expect(result.width).toBe(file.startsWith("4k") ? 3840 : 1280);
      expect(result.totalFrames).toBeGreaterThan(20);
    });
  }
}

test("unsupported video does not request a transcode or different file", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const requests: string[] = [];
  page.on("request", req => requests.push(req.url()));
  const plan = await page.evaluate(async () => {
    const { planFile } = await import("/src/lib/plan.ts");
    return planFile({ url: "/selected-file", hints: { container: "mkv", codec: "hevc", hdr: ["DV"], audio: ["truehd"] } } as never, 0, "en");
  });
  expect(plan.stage).toBe("unsupported");
  expect(requests.some(url => url.includes("/api/play") || url.includes("/selected-file"))).toBe(false);
});

test("Movi range transport preserves offsets above 4 GiB and closes cleanly", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  const size = 5 * 1024 ** 3;
  await page.route("**/virtual-media", async route => {
    const request = route.request();
    if (request.method() === "HEAD") return route.fulfill({ headers: { "content-length": String(size), "accept-ranges": "bytes" }, body: "" });
    const range = /bytes=(\d+)-(\d*)/.exec(request.headers().range ?? "");
    const start = Number(range?.[1] ?? 0);
    const end = Math.min(size - 1, range?.[2] ? Number(range[2]) : start + 8 * 1024 ** 2 - 1);
    const data = Buffer.alloc(end - start + 1);
    for (let i = 0; i < data.length; i++) data[i] = (start + i) % 251;
    return route.fulfill({ status: 206, headers: { "content-range": `bytes ${start}-${end}/${size}`, "content-length": String(data.length) }, body: data });
  });
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { createFusionSource } = await import("/src/lib/fusion/source.ts");
    let options: any;
    createFusionSource({ CustomSource: class { constructor(value: any) { options = value; } } } as never, `${location.origin}/virtual-media`);
    const size = await options.getSize();
    const offsets = [0, 2 ** 32 + 12345, 16, 2 ** 32 + 9000000];
    const reads = await Promise.all(offsets.map(async start => {
      const bytes = await options.read(start, start + 4096);
      return bytes.every((byte: number, i: number) => byte === (start + i) % 251);
    }));
    options.dispose(); options.dispose();
    let rejected = false;
    try { await options.read(128, 256); } catch { rejected = true; }
    return { size, reads, rejected };
  });
  expect(result.size).toBe(size);
  expect(result.reads).toEqual([true, true, true, true]);
  expect(result.rejected).toBe(true);
});

test("aborted probe releases its source and never binds a player", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const rejected = await page.evaluate(async () => {
    const { FusionSession } = await import("/src/lib/remux.ts");
    const controller = new AbortController();
    const opening = FusionSession.open(`${location.origin}/bench-media/720p.mp4`, 0, "en", controller.signal);
    controller.abort();
    try { (await opening).destroy(); return false; } catch { return true; }
  });
  expect(rejected).toBe(true);
});

test("resume and concurrent audio switches keep the latest seek on the same file", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { FusionSession } = await import("/src/lib/remux.ts");
    const session = await FusionSession.open(`${location.origin}/bench-media/720p.mp4`, 6, "en");
    const errors: string[] = [];
    session.onError = e => errors.push(String(e));
    const video = document.createElement("video");
    document.body.append(video);
    video.src = session.url;
    session.bind(video);
    await video.play();
    await new Promise(resolve => setTimeout(resolve, 500));
    const resumed = video.currentTime;
    video.pause();
    await Promise.all([session.switchAudio(0), session.switchAudio(1)]);
    video.currentTime = 2;
    await new Promise(resolve => setTimeout(resolve, 30));
    video.currentTime = 9;
    await video.play();
    await new Promise(resolve => setTimeout(resolve, 1500));
    const result = { resumed, position: video.currentTime, audioIndex: session.audioIndex, tracks: session.audios.length, errors };
    video.pause(); session.destroy(); video.removeAttribute("src"); video.load(); video.remove();
    return result;
  });
  expect(result.errors).toEqual([]);
  expect(result.tracks).toBe(2);
  expect(result.resumed).toBeGreaterThan(6);
  expect(result.position).toBeGreaterThan(9);
  expect(result.audioIndex).toBe(1);
});
