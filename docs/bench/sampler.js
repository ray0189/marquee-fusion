/* Playback benchmark sampler, the same for original Marquee and Fusion.
 *
 * Paste into the browser console (or inject) on the watch page BEFORE pressing play:
 *   __bench.start({ seekEvery: 180, minutes: 30 })   // seeks forward 60 s every 3 min
 *   __bench.report()                                  // summary + all samples (JSON, no URLs)
 *
 * Reads only the page: the <video> element, Fusion's own snapshot when present (Movi draws to a canvas),
 * resource timing for bytes received, and /api/health for the relay pool. Never records links or tokens.
 */
(() => {
  const S = { samples: [], events: [], t0: 0, firstFrame: null, rebuffers: 0, rebufferMs: 0, waitingAt: null, timer: 0, seeker: 0, bytes: 0 };
  const vid = () => document.querySelector("video");
  const fusion = () => { try { return window.__fusion?.snapshot?.() ?? null; } catch { return null; } };
  const pos = () => fusion()?.position ?? vid()?.currentTime ?? 0;
  const ahead = () => {
    const v = vid(); if (!v) return null;
    for (let i = 0; i < v.buffered.length; i++) if (v.currentTime >= v.buffered.start(i) - 0.1 && v.currentTime <= v.buffered.end(i)) return v.buffered.end(i) - v.currentTime;
    return 0;
  };
  const media = (e) => /\/(api\/media|api\/pmedia|pmedia|hls)\//.test(e.name) || /\.(mkv|mp4|m4s|ts)(\?|$)/.test(e.name);
  new PerformanceObserver((l) => { for (const e of l.getEntries()) if (media(e)) S.bytes += e.encodedBodySize || e.transferSize || 0; }).observe({ type: "resource", buffered: true });
  const onWaiting = () => { if (S.firstFrame !== null && S.waitingAt === null) { S.rebuffers++; S.waitingAt = performance.now(); } };
  const onPlaying = () => { if (S.waitingAt !== null) { S.rebufferMs += performance.now() - S.waitingAt; S.waitingAt = null; } };
  async function pool() { try { return (await (await fetch("/api/health")).json()).upstream_pool ?? null; } catch { return null; } }
  let lastBytes = 0, lastT = 0;
  async function sample() {
    const t = performance.now(), v = vid(), f = fusion(), q = v?.getVideoPlaybackQuality?.();
    if (S.firstFrame === null && (pos() > 0.05 || (f?.totalFrames ?? 0) > 0)) S.firstFrame = (t - S.t0) / 1000;
    const mbps = lastT ? ((S.bytes - lastBytes) * 8) / ((t - lastT) / 1000) / 1e6 : null;
    lastBytes = S.bytes; lastT = t;
    S.samples.push({
      s: +((t - S.t0) / 1000).toFixed(1), pos: +pos().toFixed(1), aheadS: ahead() ?? null,
      mbps: mbps === null ? null : +mbps.toFixed(1), paused: v ? v.paused : null,
      dropped: q?.droppedVideoFrames ?? null, frames: q?.totalVideoFrames ?? f?.totalFrames ?? null,
      heapMB: performance.memory ? +(performance.memory.usedJSHeapSize / 1048576).toFixed(0) : null,
      rebuffers: f?.rebuffers ?? S.rebuffers, pool: await pool(),
    });
  }
  function seek() {
    const v = vid(); const to = pos() + 60;
    S.events.push({ s: +((performance.now() - S.t0) / 1000).toFixed(1), seek: +to.toFixed(0) });
    if (v && v.readyState > 0) v.currentTime = to; else document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight" }));
  }
  window.__bench = {
    start({ seekEvery = 180, minutes = 30, everyS = 5 } = {}) {
      this.stop(); S.samples = []; S.events = []; S.t0 = performance.now(); S.firstFrame = null; S.rebuffers = 0; S.rebufferMs = 0; S.bytes = 0; lastBytes = 0; lastT = 0;
      document.addEventListener("waiting", onWaiting, true); document.addEventListener("playing", onPlaying, true);
      S.timer = setInterval(sample, everyS * 1000);
      if (seekEvery) S.seeker = setInterval(seek, seekEvery * 1000);
      setTimeout(() => this.stop(), minutes * 60000 + 1000);
      return "recording";
    },
    stop() { clearInterval(S.timer); clearInterval(S.seeker); document.removeEventListener("waiting", onWaiting, true); document.removeEventListener("playing", onPlaying, true); },
    report() {
      const x = S.samples, ok = (k) => x.map((s) => s[k]).filter((n) => typeof n === "number");
      const avg = (a) => (a.length ? +(a.reduce((p, n) => p + n, 0) / a.length).toFixed(1) : null);
      const last = x[x.length - 1] ?? {};
      return {
        startupS: S.firstFrame, durationS: last.s ?? 0, seeks: S.events.length,
        rebuffers: last.rebuffers ?? S.rebuffers, rebufferS: +(S.rebufferMs / 1000).toFixed(1),
        avgMbps: avg(ok("mbps")), minAheadS: Math.min(...ok("aheadS")), avgAheadS: avg(ok("aheadS")),
        droppedPct: last.frames ? +((100 * (last.dropped ?? 0)) / last.frames).toFixed(2) : null,
        maxHeapMB: Math.max(...ok("heapMB")), maxPoolBusy: Math.max(...x.map((s) => s.pool?.busy ?? 0)),
        samples: x, events: S.events,
      };
    },
  };
})();
