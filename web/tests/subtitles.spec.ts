import { expect, test, type Page } from "@playwright/test";
import { existsSync } from "node:fs";

const HEADER = `[Script Info]
ScriptType: v4.00+
PlayResX: 1280
PlayResY: 720
[V4+ Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, OutlineColour, BackColour, Bold, Italic, Underline, StrikeOut, ScaleX, ScaleY, Spacing, Angle, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, Encoding
Style: Default,Arial,52,&H0000FFFF,&H000000FF,&H00000000,&H80000000,0,0,0,0,100,100,0,0,1,3,1,2,20,20,35,1
[Events]
Format: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
`;

async function blank(page: Page) {
  await page.route("**/", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><style>html,body{margin:0;width:1280px;height:720px;background:black;position:relative;overflow:hidden}</style><body></body>" }));
  await page.goto("/");
}

async function pixels(page: Page) {
  const png = (await page.screenshot()).toString("base64");
  return page.evaluate(async png => {
    const image = new Image(); image.src = `data:image/png;base64,${png}`; await image.decode();
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const context = canvas.getContext("2d")!; context.drawImage(image, 0, 0);
    const data = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let yellow = 0, cyan = 0, top = 0, bottom = 0;
    for (let i = 0; i < data.length; i += 4) {
      if (data[i] > 130 && data[i + 1] > 130 && data[i + 2] < 120) yellow++;
      if (data[i] < 120 && data[i + 1] > 130 && data[i + 2] > 130) cyan++;
      if (data[i] + data[i + 1] + data[i + 2] > 200) {
        if (Math.floor(i / 4 / canvas.width) < canvas.height / 2) top++; else bottom++;
      }
    }
    return { yellow, cyan, top, bottom };
  }, png);
}

async function render(page: Page, time: number) {
  await page.evaluate(async time => {
    for (let i = 0; i < 4; i++) {
      await (window as any).ass.render(time, 1280, 720);
      await new Promise(resolve => setTimeout(resolve, 50));
    }
  }, time);
}

test("ASS packets render at seconds-based timestamps, delay and seek clear, and survive reconfiguration", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", error => errors.push(error.name));
  await blank(page);
  await page.evaluate(async header => {
    const { AssRenderer } = await import("/src/lib/fusion/ass-renderer.ts");
    const nativeOverlay = document.createElement("div"); nativeOverlay.style.display = "none"; document.body.append(nativeOverlay);
    const ass = (window as any).ass = new AssRenderer(nativeOverlay);
    (window as any).assTrack = { id: 1, type: "subtitle", codec: "ass", subtitleType: "text" };
    await ass.configure((window as any).assTrack, new TextEncoder().encode(header));
    (window as any).assPacket = { streamIndex: 1, keyframe: true, timestamp: 2, dts: 2, duration: 2,
      data: new TextEncoder().encode("0,0,Default,,0,0,0,,{\\pos(640,620)\\b1}Styled dialogue at two seconds"), isIdr: false, isRasl: false, disposable: false };
    await ass.pushPacket((window as any).assPacket);
  }, HEADER);
  await render(page, 1);
  expect((await pixels(page)).yellow).toBeLessThan(10);
  await render(page, 2.5);
  expect((await pixels(page)).yellow).toBeGreaterThan(100);
  await page.evaluate(() => (window as any).ass.setDelay(2));
  await render(page, 2.5);
  expect((await pixels(page)).yellow).toBeLessThan(10);
  await render(page, 4.5);
  expect((await pixels(page)).yellow).toBeGreaterThan(100);
  await page.evaluate(() => { (window as any).ass.setDelay(0); (window as any).ass.clear(); });
  await render(page, 2.5);
  expect((await pixels(page)).yellow).toBeLessThan(10);
  await page.evaluate(async header => {
    const ass = (window as any).ass;
    await Promise.all([ass.configure((window as any).assTrack, new TextEncoder().encode(header)),
      ass.configure((window as any).assTrack, new TextEncoder().encode(header.replace("&H0000FFFF", "&H00FFFF00")))]);
    await ass.pushPacket((window as any).assPacket);
  }, HEADER);
  await render(page, 2.5);
  expect((await pixels(page)).cyan).toBeGreaterThan(100);
  expect(await page.locator("[data-fusion-ass-canvas]").count()).toBe(1);
  expect(await page.evaluate(() => (window as any).ass.error === null)).toBe(true);
  await page.evaluate(async () => { await (window as any).ass.destroy(); await (window as any).ass.destroy(); });
  expect(await page.locator("[data-fusion-ass]").count()).toBe(0);
  expect(errors).toEqual([]);
});

test("complete external ASS retains positioned styled cues after a seek clear", async ({ page }) => {
  await blank(page);
  const content = HEADER + "Dialogue: 0,0:00:01.00,0:00:04.00,Default,,0,0,0,,{\\an2}Bottom yellow\nDialogue: 0,0:00:06.00,0:00:10.00,Default,,0,0,0,,{\\an8\\c&HFFFF00&}Top cyan\n";
  await page.evaluate(async content => {
    const { AssRenderer } = await import("/src/lib/fusion/ass-renderer.ts");
    const overlay = document.createElement("div"); document.body.append(overlay);
    (window as any).ass = new AssRenderer(overlay);
    await (window as any).ass.loadText(content);
  }, content);
  await render(page, 2);
  const first = await pixels(page);
  expect(first.yellow).toBeGreaterThan(100);
  expect(first.bottom).toBeGreaterThan(first.top);
  await page.evaluate(() => (window as any).ass.clear());
  await render(page, 7);
  const after = await pixels(page);
  expect(after.cyan).toBeGreaterThan(100);
  expect(after.top).toBeGreaterThan(after.bottom);
  await page.evaluate(() => (window as any).ass.destroy());
});

test("embedded PGS visibly composes and clears through Movi's public selection API", async ({ page }) => {
  const fixture = "bench-media/decoder-fixtures/hevc-dts-ass-pgs.mkv";
  test.skip(!existsSync(fixture), "Generate local subtitle fixtures with scripts/make-decoder-fixtures.py first.");
  await blank(page);
  await page.evaluate(async () => {
    const { MoviSession } = await import("/src/lib/fusion/movi-session.ts");
    const { SubtitleSelectionController } = await import("/src/lib/fusion/subtitle-selection.ts");
    const { enableSubtitleDiagnostics } = await import("/tests/subtitle-harness.ts");
    (window as any).subtitleLogs = enableSubtitleDiagnostics();
    const session = (window as any).subtitleSession = await MoviSession.open(`${location.origin}/bench-media/decoder-fixtures/hevc-dts-ass-pgs.mkv`, 0, "en");
    session.mount(document.body); session.overlay.id = "pgs-overlay";
    const controller = (window as any).subtitleController = new SubtitleSelectionController(session.player, session.overlay);
    const track = session.player.getSubtitleTracks().find((track: any) => /pgs/.test(track.codec));
    if (!track) throw new Error("PGS fixture track missing");
    await controller.select(track.id);
    await session.player.play();
  });
  await page.waitForFunction(() => (window as any).subtitleSession.player.getCurrentTime() > 1.2);
  await page.evaluate(() => (window as any).subtitleSession.player.pause());
  await expect(page.locator("#pgs-overlay img")).toBeVisible();
  const box = await page.locator("#pgs-overlay img").boundingBox();
  expect(box!.width).toBeGreaterThan(300); expect(box!.height).toBeGreaterThan(30);
  const withPgs = await pixels(page);
  await page.evaluate(() => (window as any).subtitleController.select(null));
  await expect(page.locator("#pgs-overlay img")).toHaveCount(0);
  const withoutPgs = await pixels(page);
  expect(withPgs.top + withPgs.bottom - withoutPgs.top - withoutPgs.bottom).toBeGreaterThan(1000);
  await page.evaluate(async () => { await (window as any).subtitleController.destroy(); (window as any).subtitleSession.destroy(); });
});

test("legacy SSA style definitions render through libass", async ({ page }) => {
  await blank(page);
  const content = `[Script Info]
ScriptType: v4.00
PlayResX: 1280
PlayResY: 720
[V4 Styles]
Format: Name, Fontname, Fontsize, PrimaryColour, SecondaryColour, TertiaryColour, BackColour, Bold, Italic, BorderStyle, Outline, Shadow, Alignment, MarginL, MarginR, MarginV, AlphaLevel, Encoding
Style: Default,Arial,48,65535,255,0,0,-1,0,1,2,0,2,20,20,35,0,1
[Events]
Format: Marked, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text
Dialogue: Marked=0,0:00:01.00,0:00:04.00,Default,,0,0,0,,Legacy SSA dialogue
`;
  await page.evaluate(async content => {
    const { AssRenderer } = await import("/src/lib/fusion/ass-renderer.ts");
    const overlay = document.createElement("div"); document.body.append(overlay);
    (window as any).ass = new AssRenderer(overlay);
    await (window as any).ass.loadText(content);
  }, content);
  await render(page, 2);
  expect((await pixels(page)).yellow).toBeGreaterThan(100);
  await page.evaluate(() => (window as any).ass.destroy());
});
