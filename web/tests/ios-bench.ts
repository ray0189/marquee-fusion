// Device benchmark page (desktop Chromium and iOS Safari alike). Query:
//   src=<url>  engine=movi|plan  secs=<play seconds>  seek=<seconds or empty>  report=<collector origin>  label=<run tag>
// Reports one JSON line to <report>/__report and renders it on the page.
import { MoviSession } from "../src/lib/fusion/movi-session";
import { planFile } from "../src/lib/plan";
import type { PlayResult } from "../src/types";
const q = new URLSearchParams(location.search);
const src = q.get("src")!, secs = +(q.get("secs") ?? 30), report = q.get("report") ?? "";
const out = document.getElementById("out")!, stage = document.getElementById("stage")!;
const log = (o: unknown) => (out.textContent = JSON.stringify(o, null, 1));
const errors: string[] = [];
// Request attribution: which code path issued each ranged fetch (Mediabunny probe vs Movi).
const fetches: { range: string; by: string; t: number }[] = [];
const realFetch = window.fetch.bind(window);
window.fetch = (input, init) => {
  const h = new Headers(init?.headers); const stack = new Error().stack ?? "";
  const by = /mediabunny/i.test(stack) ? "mediabunny" : /movi|HttpSource/i.test(stack) ? "movi" : "other";
  if (String(input).includes("/ios/")) fetches.push({ range: h.get("Range") ?? (init?.method ?? "GET"), by, t: Math.round(performance.now()) });
  return realFetch(input, init);
};
addEventListener("error", e => errors.push(String(e.message)));
addEventListener("unhandledrejection", e => errors.push(String(e.reason)));
async function run() {
  const t0 = performance.now();
  const r: Record<string, unknown> = { label: q.get("label"), src: src.replace(/[?#].*/, ""), ua: navigator.userAgent, engine: q.get("engine") ?? "movi" };
  const mem = () => (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null;
  try {
    let session: MoviSession;
    if (q.get("engine") === "plan") {
      const name = src.split("/").pop()!;
      const result = { url: src, mime: "", mode: "direct", file: { name, size: 0 },
        hints: { codec: /hevc/.test(name) ? "hevc" : /av1/.test(name) ? "av1" : "avc", audio: [/aac/.test(name) ? "aac" : /eac3/.test(name) ? "eac3" : "other"], container: name.split(".").pop() } } as unknown as PlayResult;
      const plan = await planFile(result, 0, "en");
      r.plan = plan.stage;
      if (plan.stage === "direct") {
        const v = document.createElement("video"); v.playsInline = true; v.src = plan.src!; v.style.cssText = "width:100%;height:100%";
        stage.append(v); await v.play(); r.openMs = performance.now() - t0;
        await new Promise(res => setTimeout(res, secs * 1000));
        const anyV = v as HTMLVideoElement & { webkitDecodedFrameCount?: number; webkitDroppedFrameCount?: number };
        Object.assign(r, { position: v.currentTime, videoWidth: v.videoWidth, decoded: anyV.webkitDecodedFrameCount, dropped: anyV.webkitDroppedFrameCount });
        return r;
      }
      session = plan.session as MoviSession;
    } else if (q.get("engine") === "native") {
      // Mediabunny remux into the browser's own player (MSE / ManagedMediaSource).
      const { FusionSession } = await import("../src/lib/remux");
      const fs = await FusionSession.open(src, +(q.get("start") ?? 0), "en");
      r.openMs = performance.now() - t0;
      const v = document.createElement("video"); v.playsInline = true; v.muted = false; v.style.cssText = "width:100%;height:100%";
      stage.append(v); v.src = fs.url; fs.bind(v);
      const played = performance.now();
      await v.play().catch(() => { v.muted = true; return v.play(); });
      let first: number | null = null; let waits = 0, waitMs = 0, waitAt = 0;
      v.addEventListener("waiting", () => { if (first !== null) { waits++; waitAt = performance.now(); } });
      v.addEventListener("playing", () => { if (waitAt) { waitMs += performance.now() - waitAt; waitAt = 0; } });
      (v as HTMLVideoElement & { requestVideoFrameCallback(cb: () => void): void }).requestVideoFrameCallback(() => { first = performance.now() - played; });
      const start0 = v.currentTime;
      await new Promise(res => setTimeout(res, secs * 1000));
      const qy = v.getVideoPlaybackQuality();
      Object.assign(r, { firstFrameMs: first === null ? null : (played - t0) + first, position: v.currentTime, played: v.currentTime - start0, presented: qy.totalVideoFrames - qy.droppedVideoFrames,
        dropped: qy.droppedVideoFrames, rebuffers: waits, rebufferMs: Math.round(waitMs), videoWidth: v.videoWidth, codec: fs.videoCodecString, audio: fs.audios.map(a => `${a.codec}${a.copy ? "" : "->" + a.out}`), wallSecs: secs });
      fs.destroy();
      return r;
    } else session = await MoviSession.open(src, +(q.get("start") ?? 0), "en");
    r.openMs = performance.now() - t0;
    session.mount(stage);
    const played = performance.now();
    await session.player.play();
    let firstAudio: number | null = null;
    const samples: number[] = [];
    const end = performance.now() + secs * 1000;
    if (q.get("seek")) setTimeout(async () => {
      const s = performance.now(); await session.player.seek(+q.get("seek")!);
      const target = session.player.getCurrentTime();
      while (session.player.getCurrentTime() <= target + 0.2 && performance.now() - s < 20000) await new Promise(r2 => setTimeout(r2, 50));
      r.seekRecoveryMs = performance.now() - s;
    }, secs * 500);
    while (performance.now() < end) {
      await new Promise(res => setTimeout(res, 250));
      if (firstAudio === null && session.player.getState() === "playing" && session.player.getCurrentTime() > 0.05) firstAudio = performance.now() - played;
      samples.push(session.player.getBufferedTime());
      log({ ...session.metrics(), t: Math.round((performance.now() - played) / 1000) });
    }
    const m = session.metrics(), health = session.player.getRenderHealth() as Record<string, unknown> | null;
    Object.assign(r, { firstFrameMs: m.startupMs, firstAudioAfterPlayMs: firstAudio, position: m.position, wallSecs: (performance.now() - played) / 1000,
      rebuffers: m.rebuffers, rebufferMs: Math.round(m.rebufferMs), decoder: m.decoder, presented: m.frames, health,
      minBufferedS: Math.min(...samples), phases: session.stats().openPhases, heap: mem(),
      throughputMbps: session.player.getNetworkThroughputBps() * 8 / 1e6 });
    session.destroy();
  } catch (e) { r.error = String(e instanceof Error ? e.message : e); }
  r.errors = errors; r.fetches = fetches;
  return r;
}
document.getElementById("go")!.onclick = async () => {
  document.getElementById("go")!.remove();
  if (report) await fetch(`${report}/__reset`);
  const r = await run();
  if (report) r.server = await (await fetch(`${report}/__stats`)).json().then(s => ({ requests: s.requests, mb: +(s.bytes / 1048576).toFixed(1) }));
  log(r);
  if (report) await fetch(`${report}/__report`, { method: "POST", body: JSON.stringify(r) });
  (window as unknown as { benchDone: unknown }).benchDone = r;
};
if (q.get("auto")) document.getElementById("go")!.click();
