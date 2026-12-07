import { test, expect } from "@playwright/test";
import { mkdirSync, writeFileSync } from "node:fs";

const results: object[] = [];
test.beforeAll(async ({ browser }) => {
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
      results.push({ browserName, file, engine, ...result });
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
