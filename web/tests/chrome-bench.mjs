// Chromium Fusion benchmark: node tests/chrome-bench.mjs <label> <file> [secs] [seek]
// Needs `npm run dev` (5173) and scripts/throttled-range-server.mjs (5190). Headed, GPU on.
import { chromium } from "@playwright/test";
const [label, file, secs = "60", seek = ""] = process.argv.slice(2);
const browser = await chromium.launch({ headless: false, args: ["--autoplay-policy=no-user-gesture-required", "--enable-precise-memory-info"] });
const page = await browser.newPage({ viewport: { width: 1600, height: 900 } });
const src = encodeURIComponent(`http://127.0.0.1:5190/ios/${file}`);
await page.goto(`http://127.0.0.1:5173/tests/ios-bench.html?auto=1&label=${label}&secs=${secs}&seek=${seek}&report=http://127.0.0.1:5190&src=${src}`);
const r = await page.waitForFunction(() => window.benchDone, null, { timeout: (+secs + 120) * 1000 }).then(h => h.jsonValue());
console.log(JSON.stringify({ label, file, firstFrameMs: r.firstFrameMs, openMs: Math.round(r.openMs), rebuffers: r.rebuffers, rebufferMs: r.rebufferMs,
  minBufferedS: r.minBufferedS, position: r.position, wall: r.wallSecs, presented: r.presented, decoder: r.decoder, seekMs: r.seekRecoveryMs,
  requests: r.server?.requests, mb: r.server?.mb, heapMB: r.heap && Math.round(r.heap / 1048576), error: r.error, errors: r.errors?.slice(0, 3) }));
await browser.close();
