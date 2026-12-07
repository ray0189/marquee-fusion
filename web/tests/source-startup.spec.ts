import { test, expect } from "@playwright/test";

test("cancelling during format sniff closes the unadopted transport", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { MoviSession } = await import("/src/lib/fusion/movi-session.ts");
    const original = window.fetch;
    let requests = 0, aborted = 0;
    window.fetch = (input, init) => {
      if (String(input).includes("cancel-during-probe")) {
        if (init?.signal?.aborted) return Promise.reject(new DOMException("Cancelled", "AbortError"));
        requests++;
        return new Promise((_resolve, reject) => {
          const signal = init?.signal;
          const cancel = () => { aborted++; reject(new DOMException("Cancelled", "AbortError")); };
          if (signal?.aborted) cancel(); else signal?.addEventListener("abort", cancel, { once: true });
        });
      }
      return original(input, init);
    };
    const controller = new AbortController();
    const opening = MoviSession.open(`${location.origin}/cancel-during-probe.mp4`, 0, "en", controller.signal)
      .then(session => { session.destroy(); return "opened"; }, () => "cancelled");
    try {
      const deadline = performance.now() + 5000;
      while (!requests && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 10));
      controller.abort();
      const status = await Promise.race([opening, new Promise(resolve => setTimeout(() => resolve("timeout"), 2000))]);
      const atCancel = requests;
      await new Promise(resolve => setTimeout(resolve, 100));
      return { requests, atCancel, aborted, status, canvases: document.querySelectorAll("canvas").length };
    } finally { window.fetch = original; }
  });
  expect(result.requests).toBeGreaterThan(0);
  expect(result.aborted).toBe(result.requests);
  expect(result.requests).toBe(result.atCancel);
  expect(result.status).toBe("cancelled");
  expect(result.canvases).toBe(0);
});

test("compatible iOS MP4 chooses the unchanged native URL before loading Movi", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    Object.defineProperty(navigator, "userAgent", { configurable: true, value: "iPhone Safari" });
    const { planFile } = await import("/src/lib/plan.ts");
    const url = `${location.origin}/tests/fixtures/720p.mp4`;
    const file = { url, file: { name: "720p.mp4", size: 1 }, hints: { codec: "h264", audio: ["aac"], container: "mp4", hdr: [], resolution: 720, flags: [], source: "" }, mime: "video/mp4", mode: "direct" };
    const plan = await planFile(file, 0, "en");
    return { stage: plan.stage, same: plan.src === url, session: !!plan.session };
  });
  expect(result).toEqual({ stage: "direct", same: true, session: false });
});

test("preparing Movi during link lookup creates no playback pipeline", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    let audioContexts = 0, videoDecoders = 0;
    const Audio = window.AudioContext, Decoder = window.VideoDecoder;
    window.AudioContext = class extends Audio { constructor(...args: ConstructorParameters<typeof Audio>) { super(...args); audioContexts++; } };
    window.VideoDecoder = class extends Decoder { constructor(init: VideoDecoderInit) { super(init); videoDecoders++; } };
    const { warmMoviEngine, loadMoviEngine } = await import("/src/lib/fusion/engine-loader.ts");
    await Promise.all([warmMoviEngine(), warmMoviEngine()]);
    const engine = await loadMoviEngine();
    return { loaded: engine.isWasmModuleLoaded(), sameCode: engine === await loadMoviEngine(), audioContexts, videoDecoders, canvases: document.querySelectorAll("canvas").length };
  });
  expect(result).toEqual({ loaded: true, sameCode: true, audioContexts: 0, videoDecoders: 0, canvases: 0 });
});


test("a prepared engine opens the selected file without another decoder or clock", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { warmMoviEngine } = await import("/src/lib/fusion/engine-loader.ts");
    await warmMoviEngine();
    const { MoviSession } = await import("/src/lib/fusion/movi-session.ts");
    const source = `${location.origin}/tests/fixtures/720p.mp4`;
    const session = await MoviSession.open(source, 0, "en");
    try {
      session.mount(document.body);
      await session.player.play();
      const deadline = performance.now() + 10000;
      while ((session.metrics().frames ?? 0) < 10 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      return { sameSource: session.src === source, clock: session.player.getCurrentTime(), metrics: session.metrics(), phases: session.stats().openPhases, canvases: document.querySelectorAll("canvas").length };
    } finally { session.destroy(); }
  });
  expect(result.sameSource).toBe(true);
  expect(result.canvases).toBe(1);
  expect(result.metrics.frames).toBeGreaterThan(5);
  expect(Math.abs(result.metrics.position - result.clock)).toBeLessThan(.2);
  expect(result.phases!.moduleReady).toBeLessThanOrEqual(result.phases!.formatReady);
  expect(result.phases!.formatReady).toBeLessThanOrEqual(result.phases!.loaded);
  expect(result.phases!.loaded).toBeLessThanOrEqual(result.phases!.ready);
});
