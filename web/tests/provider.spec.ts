import { test, expect } from "@playwright/test";
test("existing UI provider follows Movi's single clock, seek and controls", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(String(error)));
  const result = await page.evaluate(async () => {
    const { mount } = await import("/tests/provider-harness.tsx");
    const harness = await mount();
    try {
      await new Promise(resolve => setTimeout(resolve, 2500));
      const before = harness.player!.currentTime;
      const engine = harness.session.player.getCurrentTime();
      await harness.player!.pause();
      harness.player!.currentTime = 7;
      await new Promise(resolve => setTimeout(resolve, 800));
      const after = harness.player!.currentTime;
      return { before, engine, after, provider: harness.player!.provider?.type, events: harness.events };
    } finally { harness.destroy(); }
  });
  expect(errors).toEqual([]);
  expect(result.provider).toBe("fusion");
  expect(result.before).toBeGreaterThan(1);
  expect(Math.abs(result.before - result.engine)).toBeLessThan(.5);
  expect(result.after).toBeCloseTo(7, 0);
  expect(result.events).toContain("playing");
});


test("suspended audio resolves upstream play but reaches muted autoplay recovery", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { mount } = await import("/tests/provider-harness.tsx");
    const harness = await mount({ blockUnmutedAudio: true });
    try {
      const url = harness.session.url;
      const deadline = performance.now() + 10000;
      while ((!harness.events.includes("autoplay-blocked") || (harness.player?.currentTime ?? 0) < .5) && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
      return { recovered: harness.events.includes("autoplay-blocked"), muted: harness.player?.muted,
        position: harness.player?.currentTime, sameSession: harness.session.url === url };
    } finally { harness.destroy(); }
  });
  expect(result.recovered).toBe(true);
  expect(result.muted).toBe(true);
  expect(result.position).toBeGreaterThan(.5);
  expect(result.sameSession).toBe(true);
});
