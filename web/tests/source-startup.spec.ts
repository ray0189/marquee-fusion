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
