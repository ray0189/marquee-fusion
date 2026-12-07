# Fusion playback pipeline audit

Status: **Fusion development frozen.** Original Marquee stays production. Nothing is deleted on the strength
of this document alone; each change below is proposed, measured, then made.

Audited at `feature/fusion-ios-optimisation` (relay fix included). Web player code only; backend in the last section.

## Target architecture

| Component | Responsibility |
|---|---|
| Marquee backend | Authentication, discovery, secure media delivery (key-free CDN link, else relay) |
| Native browser player | Hardware-accelerated playback of everything the browser can play as-is |
| Mediabunny | Demuxing and lossless remux (MKV → fragmented MP4), audio conversion only when needed |
| Movi | Last resort: codecs the browser cannot decode at all |
| One buffer manager | Downloading, caching, seeking for whichever engine runs |
| One playback controller | One decision, one active pipeline, one recovery ladder |

Order: **native direct → lossless remux (Mediabunny) → audio conversion only if needed → Movi**.

## What exists today (web, ~5,000 lines)

| Component | Lines | Does | Verdict |
|---|---|---|---|
| `components/Player.tsx` | 1,125 | Controller: start, restarts, 3 `planFile` call sites, 17 `tried` checks, `triedLegacy`, `triedMoviAfterNative`, HLS remnants | **Simplify**: one decision + one ladder |
| `lib/plan.ts` | 53 | Chooses the path | **Fix** (finding 1) |
| `lib/remux.ts` (`FusionSession`, "legacy") | 593 | Mediabunny lossless remux into MSE / ManagedMediaSource | **Keep: the core** |
| `fusion/movi-session.ts` | 172 | Movi full decoder (WASM demux, WebCodecs, canvas, Web Audio) | **Keep as last resort only** |
| `fusion/native-start.ts` + `inspect-*.ts` + `inspect.worker.ts` | ~175 | iOS-only pre-check of MP4 codecs (Comlink worker) | **Merge** into one probe (finding 2) |
| `fusion/lane.ts` | 54 | Remux eligibility, AAC 7.1, FLAC fix, `hvc1` label | Keep (rules belong to remux) |
| `fusion/source.ts` + `fusion/parallel-source.ts` | 284 | Range transport: Movi `HttpSource` + parallel read-ahead + direct-fetch retry | **Merge** into the one buffer manager (finding 4) |
| `fusion/dovi.ts` | 82 | Drops Dolby Vision profile 7 EL; wraps the global `VideoDecoder` | Keep the remux part; **remove the global wrapper** once Movi is last-resort only |
| `fusion/preferences.ts` + `playback/prefs.ts` | 514 | Two preference stores, one syncing the other | **Merge** (finding 5) |
| `fusion/diagnostics.ts` + `playback/diagnostics.ts` + `fusion/playback-stats.ts` | 326 | Three diagnostics layers | **Merge**; fix wrong numbers (finding 6) |
| `playback/recovery.ts` + `classify.ts` + `contracts.ts` + `playbackClient.ts` | ~630 | Recovery ladder and server reporting | Keep the ladder; remove engine-switch special cases from `Player.tsx` |
| `lib/hlsWarm.ts`, HLS branches in `Player.tsx` | ~60 | TorBox transcoding (blocked by policy: `playReq("hls")` always rejects) | **Remove dead paths** (finding 3) |
| `fusion/rvfc-shim.ts` | 1 | Imported by nothing (Vite alias only) | Check, then remove |
| `wasm/dovi` (Rust) | — | dovi_tool RPU conversion, not wired in | **Park** (not in the pipeline) |

## Findings

1. **Native playback is skipped outside iOS.** `plan.ts` sends only Matroska to the remux lane; every other
   file (including MP4 H.264/AAC that Chrome plays natively) opens in **Movi**, the heaviest path. Original
   Marquee plays those directly. Likely the largest single cause of "slower than the original".
   *Fix:* desktop/Android get the same `direct` stage as iOS when `canPlayType` / Media Capabilities say yes.
2. **The same file is probed up to three times before a frame**: Mediabunny in `FusionSession.probe`,
   Mediabunny again in `MoviSession.probeMetadata`, the iOS inspect worker, plus Movi's own FFmpeg probe.
   Each probe is several range requests (seconds on a slow link). *Fix:* probe once, pass the result on.
3. **Dead transcoding paths.** `playReq("hls")` always rejects, yet the fallback still shows "Switching to a
   transcoded stream…" and spends a step failing. Recovery never selects `provider_transcode` (verified).
   *Fix:* remove; the setting stays for the explicit opt-in decided later.
4. **Two buffers per playback.** Movi's `HttpSource` keeps its own sliding window while the parallel
   read-ahead keeps another; the remux lane also has a direct-fetch retry. *Fix:* one buffer manager
   (the parallel reader, which already verifies ranges, adapts 1-8 connections, cancels and caps memory),
   with `HttpSource` only as Movi's adapter.
5. **Two preference systems** (`fusion/preferences.ts`, `playback/prefs.ts`) kept in sync by hand.
6. **Diagnostics report wrong numbers**: "Buffered ahead 7815 s" (Movi's file-size estimate), "Network
   throughput: not available". Makes stalls hard to diagnose.
7. **Engine-switch special cases in the controller** (`triedLegacy`, `triedMoviAfterNative`,
   `autoNativeLane`) duplicate what the recovery ladder already does.
8. **TrueHD/DTS films (e.g. Top Gun) are forced into Movi for the whole film**, video included, because the
   remux lane refuses those audio codecs. Video then decodes through WebCodecs + canvas instead of the native
   player. A remux with only the *audio* decoded (lossless to FLAC) would keep video on the hardware path;
   needs a TrueHD/DTS decoder outside Movi. Investigate after the cleanup; not a new engine.

## Backend

- `/api/media` relay: upstream errors became bare 500s and a bad cached link kept failing for 5-8 min
  (fixed, regression-tested with 240 cancelled ranges through real servers; no pool leak reproduced).
- Key-free direct CDN delivery (`keyless_link`): kept; the test instance falls back to the relay today.
  `/api/admin/diagnostics/torbox-direct` says why.
- `/hls/*` relay: unused while transcoding is off; keep (it is the opt-in's transport later).

## Proposed order (each step benchmarked against original Marquee on the same files and devices)

1. Native direct first on all platforms (finding 1).
2. Remove dead HLS paths (3) and controller special cases (7).
3. One probe (2).
4. One buffer manager (4).
5. One preference store, correct diagnostics (5, 6).
6. Only then: hardware video with converted TrueHD/DTS audio (8).

## Benchmark protocol

Same files (Top Gun 82 Mbps TrueHD MKV, Dune HEVC AAC 7.1 MKV, Spider-Man HEVC E-AC-3 MP4, an H.264/AAC MP4),
same devices (Chrome desktop, iPhone Safari), same server (NAS). Per run: startup to first frame, 30 minutes
of playback with a seek every 3 minutes, rebuffer count and time, sustained throughput, buffer ahead,
JS heap, relay pool (`/api/health` → `upstream_pool`). Original Marquee measured the same way.
