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
      const live = harness.session.metrics();
      return { live, before, engine, after, provider: harness.player!.provider?.type, events: harness.events };
    } finally { harness.destroy(); }
  });
  expect(errors).toEqual([]);
  expect(result.live.position).toBeCloseTo(result.after, 0);
  expect(result.live.paused).toBe(true);
  expect(result.live.frames).toBeGreaterThan(0);
  expect(result.live.decoder).not.toBe("unknown");
  expect(result.live.startupMs).toBeGreaterThan(0);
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

test("Fusion boost uses the existing Movi audio graph and preserves logical volume", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { mount } = await import("/tests/provider-harness.tsx");
    const harness = await mount();
    try {
      const deadline = performance.now() + 10000;
      while (!harness.player?.provider && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 25));
      const provider = harness.player!.provider!;
      const session = harness.session.url;
      provider.setVolume(1);
      provider.audioGain!.setGain(10 ** (12 / 20));
      await new Promise(resolve => setTimeout(resolve, 50));
      const boosted = harness.session.player.getVolume();
      const logical = harness.player!.volume;
      provider.setVolume(.5);
      const half = harness.session.player.getVolume();
      provider.audioGain!.removeGain();
      return { boosted, logical, half, reset: harness.session.player.getVolume(), same: session === harness.session.url };
    } finally { harness.destroy(); }
  });
  expect(result.boosted).toBeCloseTo(3.981, 2);
  expect(result.logical).toBe(1);
  expect(result.half).toBeCloseTo(1.991, 2);
  expect(result.reset).toBe(.5);
  expect(result.same).toBe(true);
});


test("lost canvas context pauses the same source and reports an actionable error", async ({ page }) => {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { mount } = await import("/tests/provider-harness.tsx");
    const harness = await mount();
    try {
      await new Promise(resolve => setTimeout(resolve, 1000));
      const url = harness.session.url;
      let message = "";
      harness.session.onError = error => { message = String(error); };
      harness.session.canvas.dispatchEvent(new Event("webglcontextlost"));
      return { message, paused: harness.session.metrics().paused, same: harness.session.url === url };
    } finally { harness.destroy(); }
  });
  expect(result.message).toContain("rendering context");
  expect(result.paused).toBe(true);
  expect(result.same).toBe(true);
});


test("replacing a Fusion provider keeps the player UI scope alive", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(String(error)));
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><body></body>" }));
  await page.goto("/");
  const result = await page.evaluate(async () => {
    const { mount } = await import("/tests/provider-harness.tsx");
    const harness = await mount();
    const samples = [];
    try {
      for (let i = 0; i < 3; i++) {
        const deadline = performance.now() + 10000;
        while ((harness.session.metrics().frames ?? 0) < 10 && performance.now() < deadline) await new Promise(resolve => setTimeout(resolve, 50));
        const player = harness.player!;
        const provider = player.provider!;
        const isolated = provider.scope !== player.scope;
        await player.pause();
        provider.setVolume(.4);
        samples.push({ isolated, frames: harness.session.metrics().frames, volume: player.volume });
        if (i < 2) await harness.replace();
      }
      return samples;
    } finally { harness.destroy(); }
  });
  await page.waitForTimeout(200);
  expect(errors).toEqual([]);
  expect(result).toHaveLength(3);
  for (const sample of result) {
    expect(sample.isolated).toBe(true);
    expect(sample.frames).toBeGreaterThan(5);
    expect(sample.volume).toBe(.4);
  }
});
