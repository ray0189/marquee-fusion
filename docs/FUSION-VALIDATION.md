# Full Fusion validation protocol

This continuation replaces the range-reader-only integration with the full Movi hardware/software decoding path. The earlier synthetic H.264 native/MSE benchmark remains historical evidence for that older path. It is not evidence of HEVC/AV1/DTS/TrueHD/HDR/subtitle compatibility in the new path.

## Run the new decoder checks

From `web/`, use the installed Brave browser with a fresh temporary Playwright profile:

```sh
PW_EXECUTABLE_PATH='/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' \
  npx playwright test tests/full-validation.spec.ts
```

The checked-in 12-second synthetic H.264/AAC fixture is sufficient for a smoke test. For sustained runtime, the harness explicitly seeks the short synthetic fixture back to zero; this exercises repeated decoding and teardown behavior but is **not** a long-file/high-bitrate test.

```sh
FUSION_SUSTAINED_SECONDS=300 \
PW_EXECUTABLE_PATH='/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' \
  npx playwright test tests/full-validation.spec.ts
```

Real-media tests require an explicit private manifest. Keep it outside tracked files. An example *shape*, with placeholders only:

```json
[
  {"id":"hevc-hdr10-dts-ass","file":"/absolute/local/media.mkv","video":"hevc","audio":"dts","subtitle":"ass","minWidth":3840,"minBitrateMbps":50},
  {"id":"av1-truehd-pgs","url":"<temporary-signed-original-file-url>","video":"av1","audio":"truehd","subtitle":"hdmv_pgs_subtitle","minWidth":3840}
]
```

Set `FUSION_REAL_MEDIA_MANIFEST` to that JSON file. `FUSION_SUSTAINED_SECONDS` accepts 3–7200 seconds per case. Local files are served with byte ranges without copying multi-gigabyte files into Git. Signed URLs, session cookies and invite links must never be committed, logged in benchmark JSON or placed in screenshots intended for distribution. Test reports redact URLs and omit source/path/token fields. Raw browser failure traces can still contain private data: review them before sharing.

The harness records elapsed wall time, first observed presented frame (20 ms polling resolution, not physical scanout), selected-source identity, current position, decoded-frame events, presented-frame health, decoder/session statistics, seeks and JS heap snapshots where available. It rejects unexpected `/api/` requests, including transcode and source-replacement requests. On macOS it samples the sum of RSS for the isolated test browser processes enumerated by CDP; shared pages can be counted in multiple processes, so this is not unique physical memory. Test-only relay Node allocations and server memory are outside that browser-process sum. Internal picture PTS minus audio-master time is clock telemetry, not speaker/display loopback latency. Real-media tests are explicitly skipped without a supplied manifest; a skip is not a pass for the codec matrix.

## Required matrix and evidence

| Coverage | Required evidence before claiming validation |
| --- | --- |
| High-bitrate 4K HEVC | Probe actual dimensions, codec/profile/bit depth, source size and duration to substantiate bitrate; run 5–15 minutes with rapid/backward/near-EOF seeks and monitor rendered frames. A high download rate does not prove a high-bitrate source. |
| AV1 hardware and software fallback | Observe selected decoder and actual frame progress on both paths. Force software on a representative file and document throughput/device limits; do not silently lower resolution. Apple M1 lacks the newer native AV1 hardware decoder, so software results on this machine do not establish hardware AV1. |
| HDR10 | Check actual BT.2020/PQ/10-bit source metadata, renderer output path, OS HDR/display setting and visible highlight/color behavior. Screenshot SDR capture and `display-p3` alone do not establish HDR fidelity. |
| DTS and TrueHD | Verify decoded samples, source channel layout, output destination/channel count, center-dialogue mapping, surround contribution and clipping protection. Document lost object metadata instead of calling PCM playback bitstream-equivalent. |
| ASS/SSA | Styled, positioned, karaoke and embedded-font samples, overlapping cues, timing offset changes, seek flush and track changes. Text extraction alone is not full ASS rendering. |
| PGS | Bitmap appearance, composition coordinates, clear/end segments, palette changes and post-seek state. Listing the track is not rendering evidence. |
| Memory | At least 5–15 minutes per long file plus repeat open/seek/audio/subtitle switching cycles. Record JS heap **and** browser/renderer/GPU resident memory. JS heap excludes most decoder/WASM/audio/GPU allocations. Compare steady-state and post-destroy values after warm-up. |
| A/V sync | Capture audible impulse and visible flash over time/after seeks, or use a loopback/device measurement. Internal clock/queue telemetry is useful for regression diagnosis but does not measure physical speaker/display skew. |
| Strict lock | Exercise decoder errors, stalls, expired URLs, slow network, insufficient throughput, unsupported codec, track change, stale async completion and EOF. Assert no other media identity, lower-quality rendition, automatic episode or server transcode is requested. |
| Safari | Test actual installed Safari, not only Playwright's WebKit build. Run with hardware HEVC/HDR and check autoplay, audio context resume, subtitle composition, seeks and cleanup. Record browser/OS versions. |

## Current observations and blockers

- Existing historical tests used synthetic SDR H.264/AAC and measured the old MSE path. They do not satisfy the full matrix above.
- The supplied temporary production invite is treated as private playback access only. No production admin/configuration/history changes are permitted. The initial direct HTTP authentication attempt was rejected with HTTP 403. A normal isolated Brave session then authenticated successfully (join/me HTTP 200), and three explicitly cached sources were resolved with direct playback requests. No admin/configuration/history writes were made.
- Native CUA inventory detected Brave but no DOM/CDP browser surfaces. Selecting the installed Brave and Safari apps timed out before navigation. No real Safari run was completed through that route. A direct installed `safaridriver` check then identified Safari 18.6 and rejected session creation because “Allow remote automation” is disabled. That security setting was not changed. Playwright Brave can still be used with a temporary profile.
- FFmpeg metadata probing confirmed real media: HEVC Main10/PQ/BT.2020 3840×2160 at 65.886 Mbps with DTS-HD MA 5.1 and PGS; HEVC Main10/PQ/BT.2020 3840×2160 at 56.748 Mbps with TrueHD 7.1, SubRip and PGS; AV1 Main10/PQ/BT.2020 3840×2160 at 13.020 Mbps with Opus 5.1 and PGS. Probe success is not browser playback validation.
- For local development against a production same-origin signed media relay, set `FUSION_REMOTE_RELAY=1`. This permits only the selected source's GET/HEAD requests through a test-only Playwright relay and adds CORS headers to its local response. It neither changes the server nor switches the file. It can affect network/memory observations, so relay-assisted results must be labeled and cannot establish production transport performance.
- `scripts/make-decoder-fixtures.py` generates small HEVC PQ-tagged, DTS, stereo TrueHD, styled ASS, bitmap PGS and AV1 regression fixtures using an explicitly supplied FFmpeg binary. These are generated test patterns, not authentic HDR imagery; FFmpeg's TrueHD encoder supports only mono/stereo, so real 7.1 media remains necessary.
- Full Movi real-media smoke checks passed on isolated Brave: 15 seconds each for the three real 4K files, followed by a far seek to approximately 60% of the film and observed resumed playback. Decoder errors: zero. This is short smoke coverage, not sustained or physical-sync validation. See the results below.

## Observed real-media smoke results

7 December 2026, Apple M1 / macOS 15.8.3, isolated Brave reporting Chromium 158. Test-only read-only relay enabled for selected production media GET/HEAD requests; no production history/admin/configuration requests were made.

| File characteristics verified by FFmpeg | Presented frames during ~15s | First observed frame including open/probe | Far-seek to resumed playback | Outcome |
| --- | ---: | ---: | ---: | --- |
| 65.886 Mbps, 3840×2160 HEVC Main10, BT.2020/PQ, DTS-HD MA 5.1 (24-bit), PGS tracks | 344 | 5.83 s | 4.82 s | Playing; no decoder errors; original dimensions retained |
| 56.748 Mbps, 3840×2160 HEVC Main10, BT.2020/PQ, TrueHD 7.1 (24-bit), SubRip/PGS tracks | 361 | 7.17 s | 4.06 s | Playing; no decoder errors; original dimensions retained |
| 13.020 Mbps, 3840×2160 AV1 Main10, BT.2020/PQ, Opus 5.1, PGS tracks | 363 | 7.39 s | 2.09 s | Playing; no decoder errors; original dimensions retained |

Raw sanitized [playback observations](benchmarks/full-movi-real-smoke.json) and [metadata probes](benchmarks/real-media-probes.json) contain no media URLs or invite credentials. First-frame observation uses 20 ms polling of presented-frame health. The seek test waits for the state to leave `seeking` and position to advance beyond the requested target; a clock jump alone is not counted.

Movi reports WebCodecs video and FFmpeg software audio with an audio-master clock. Its “Hardware (WebCodecs)” diagnostic label alone does **not** prove hardware decode, particularly for AV1 on Apple M1. The metadata confirms PQ-tagged HDR sources; this test does **not** establish physical HDR display fidelity, correct speaker-channel mapping, styled ASS or visible PGS composition. Those require the matrix evidence above. Two-minute sustained TrueHD and AV1 runs are a separate check; do not infer them from these smoke results.

## Sustained run observation and handoff

A 120-second TrueHD 7.1 / HEVC Main10 4K run completed without decoder errors and resumed after a far seek in 3.92 seconds. It was **not consistently smooth**: 20 of 120 one-second snapshots reported buffering, 16 adjacent one-second intervals advanced by less than 250 ms, and media time reached approximately 99.4 seconds after the 120-second observation. The frame counter resets during renderer recovery, so its maximum of 1,497 is not a total frame count; summing positive increments across resets gives approximately 2,365 presented frames. Network delivery through the test relay was close to the source's required bitrate and can contribute to the stalls. These observations need further transport/buffering analysis; no resolution or source reduction was used.

| Memory observation over this run | Initial | Peak | Final |
| --- | ---: | ---: | ---: |
| Browser-exposed JS heap | 79.9 MiB | 172.2 MiB | 114.9 MiB |
| Sum of isolated browser process RSS | 587.3 MiB | 790.5 MiB | 372.5 MiB |

The RSS sum includes the isolated browser process group and can double-count shared pages. It excludes the Node test relay and production server. Two minutes of fluctuating allocations do not establish an absence of long-term leaks. [Sanitized sustained observations](benchmarks/full-movi-sustained.json) retain the sample sequence.

The subsequent sustained AV1 case did not complete: an in-development switch to Movi's slim bundle caused its WASM loader to receive HTML instead of the WASM binary during opening. The candidate was reverted to the tested full Movi player entry point, eliminating the separate WASM fetch and the slim-loader mismatch; a fresh local UI/clock/seek smoke check passed afterward. This does not negate the earlier successful real AV1 smoke run, but no new sustained AV1 result is claimed. No new long run was started after the user's instruction that full testing will be performed by them.

The new harness can record current presented-frame PTS minus audio-master time in later runs; the completed sustained artifact predates that instrumentation. Existing “Audio Master” diagnostics are not physical A/V-sync measurements. Native Safari, physical HDR output, speaker downmix, visible styled ASS and PGS composition remain handoff checks. Generated regression fixture tooling is available, but generation and track probing alone are not rendering validation.

## Deployed test-site check and iOS autoplay correction

The test deployment was exercised through its actual viewer UI in Brave on the M1 Mac. The three selected 4K releases decoded at 3840×2160, paused/resumed, and resumed after a UI seek to 90 seconds. Observed seek resumptions were 5.03 s for HEVC/DTS-HD, 3.01 s for HEVC/TrueHD and 3.54 s for AV1/Opus. Each case made one direct-play request for the selected source; no file change or transcoding request was observed. These are short checks, not sustained-performance guarantees. PGS could be selected and playback continued after a subsequent seek, but visible subtitle composition was not established by the captured frame. A Cloudflare analytics beacon was blocked by the deployment's CSP; playback API requests succeeded. [Sanitized observations](benchmarks/deployed-vps-smoke.json).

The user reported black-screen/no-playback behavior on an iPhone 17 Pro and M1 iPad Pro. Those physical devices have not been connected to automated tests. Inspection found a provider integration defect: upstream Movi explicitly allows `play()` to resolve while an unmuted AudioContext remains blocked/suspended, leaving its element wrapper to handle autoplay recovery. Fusion's custom provider had omitted that check. It now pauses and rejects with `NotAllowedError`, allowing the existing Vidstack/Marquee muted retry and tap-for-sound interface to run without changing the selected file, video resolution or quality.

The normal provider/clock/seek check and a controlled suspended-audio regression both passed, along with the production build and 45 player unit tests. This establishes the corrected adapter behavior; it does **not** establish that this is the only cause of the reported iOS failure or that large 4K playback is fixed on those devices. Redeploy the test branch and retest on the actual devices. No server configuration or deployment was changed by this test.

## Follow-up compatibility fixes — 7 December 2026

The continuation corrects several gaps rather than treating full Movi import as feature parity:

- Embedded subtitle selection now awaits Movi's public `selectSubtitleTrack`, which configures the decoder; direct TrackManager selection only changed metadata.
- ASS packet timestamps/durations are converted from Movi seconds to libass milliseconds. libass gets a separate visible host, fresh canvases after reconfiguration, bounded glyph/cache settings and serialized lifecycle operations.
- The canvas provider supports Marquee's +12 dB boost through Movi's existing audio graph and stable-audio limiter. Logical UI volume stays within 0–1. A version-pinned, exact-match postinstall patch raises Movi 0.4.1's AudioRenderer gain ceiling from 2 to 4. Review `web/scripts/patch-movi.mjs` before any upstream version update; it rejects a changed bundle. This is not an acoustic fidelity measurement.
- Transport caches use 16/24/32 MiB for mobile data-saver/default/long, including iPadOS desktop user agents, versus 24/40/64 MiB on desktop. These bounds exclude decoder, WASM and GPU memory and do not establish an iOS memory limit or prove the reported black-screen issue fixed.
- Diagnostics read the actual Movi clock, buffered time, decoder label and presented frame counter. Frames reset on seek upstream; dropped frames remain unavailable instead of using the hidden native video's zero counts. Startup time is first-frame observation, not a calibrated display timestamp. Rebuffer figures follow upstream buffering state transitions.
- WebGL2 initialization failure is surfaced explicitly; a lost rendering context pauses the same source and reports an actionable error. This does not automatically switch sources or quality.
- End-of-file no longer automatically selects the next file. The manual Next control remains available.

Local validation: production TypeScript/Vite build; 49 playback unit checks; four Brave provider checks covering clock/seek, blocked-audio muted recovery and +12 dB gain/logical volume/reset/source identity, and GPU context loss. Four visible subtitle checks cover ASS, SSA, external ASS renderer seek retention, and generated embedded PGS composition/selection-off. The pinned bridge patch also avoids treating a valid subtitle PTS of zero as missing. Unknown-duration bitmap cues still inherit upstream duration heuristics; exact PGS display lifetime and real-media seek behavior need further validation. A previous optimized dependency cache caused the first boost regression to see the unpatched ceiling; rebuilding Vite's cache resolved it. Clean installs apply the patch through npm postinstall.

Still outstanding: physical iPhone/iPad large-file validation; calibrated multichannel mapping and HDR/display output; OPFS disk read-ahead parity; embedded font attachment extraction; external ASS selection through the application UI; sustained playback and memory improvements. Do not interpret generated fixture or desktop results as device-wide compatibility.


### Source-switch startup and the continuing iOS issue

The user confirmed the black-screen issue remains on their iPhone 17 Pro and M1 iPad Pro running their latest OS updates. No exact OS build or physical-device trace is available. The earlier autoplay fix must not be treated as a resolved device bug.

Source replacement now aborts the link request as well as the media open. A transport created before `player.load()` adopted it was previously omitted from `destroy()`; that leaked downloads during metadata cancellation. Sessions now explicitly close that transport and stop awaiting obsolete imports/probes/load/seek immediately. Mediabunny uses `getFormat()` for header sniffing instead of `getMimeType()`'s additional track/codec walk. A controlled browser regression proves active requests abort, cancellation returns promptly, and no new live requests or mounted canvas remain.

Conventional MP4/M4V/MOV with recognized H.264/HEVC/AV1 and AAC/AC-3/E-AC-3 can choose the native iOS lane before loading Movi, provided browser codec probes accept every reported audio codec. The selected URL and encoded quality stay unchanged. Unknown codecs, DTS/TrueHD and Matroska retain the full Movi path; explicit remux/software choices bypass this native optimization. An emulated iPhone-agent planner check validates routing and URL identity; it is not a physical iOS playback test. This change does not resolve or establish support for large 4K MKV on iOS.

A clean separate npm installation exercised the exact-match postinstall patches successfully. No deployment, production change or original Marquee branch mutation was performed.


Final local browser suite: **19 passed, one skipped** in Brave (51.5 s). The skipped case requires a separately supplied real-media matrix. This includes the four provider checks, two startup/cancellation checks and four visible subtitle checks; the generated PGS fixture was present locally. The baseline native/remux checks also passed. The full Movi synthetic run is saved in [compatibility follow-up observations](benchmarks/fusion-compatibility-followup.json): first observed frame 3.21 s, seek 0.41 s, 189 presented frames across the short run. This is a low-bitrate synthetic fixture; it does not establish sustained high-bitrate 4K performance or calibrated A/V synchronization. In `chromium.json`, the historical `fusion` baseline label refers to the Mediabunny compatibility remux, not the full Movi decoder.

## Redeployed large-file check and startup changes — 7 December 2026

The user's redeployed test viewer was exercised on the M1 Mac in Brave. The new build markers were present. History updates were intercepted in the test browser, admin routes were blocked, and playback requests were restricted to each explicitly selected source with `mode: direct`. No deployment or server configuration change was made.

| Source | Size | Picture | Steady sample span / media advance | Forward / backward seek resume |
| --- | --- | --- | --- | --- |
| HEVC / DTS-HD | 83.55 GB | 3840×2160 | 85 s / 85 s | 5.54 s / 3.53 s |
| HEVC / TrueHD, HDR10+ tagged release | 71.96 GB | 3840×2160 | 55 s / 55 s | 4.02 s / 4.03 s |
| AV1 / Opus | 16.51 GB | 3840×2160 | 55 s / 55 s | 4.03 s / 4.03 s |

No waiting state was observed at the five-second steady-playback samples. Seek-related buffering transitions are included in the engine's buffering counters, so these observations do not mean every transition was stall-free. Pause/resume and source locking passed. Real embedded PGS rendered visible bitmaps around 603–625 seconds, changing and clearing between cues; a subsequent source-change check was separate. JS heap ranged approximately 83–158 MiB across these short checks, excluding WASM/GPU/process memory. HDR output, multichannel mapping, physical audio/video synchronization and long-term memory stability are not established by this test. [Sanitized observations](benchmarks/redeployed-large-files.json).

Navigation-to-first-frame polling took about 10.50 s for the initial cold HEVC/DTS load, 6.28 s for HEVC/TrueHD and 5.30 s for AV1/Opus. Fusion's session-first-frame observations were 4.53 s, 4.14 s and 2.55 s respectively. The initial cold link request took 4.32 s. Two raw overall timers included a failed settings-menu lookup before navigation; those misleading timers are omitted from the report. These desktop timings do not predict iOS latency.

Three changes address avoidable startup/switch delays:

1. For a selected non-MP4 source that requires Movi, prepare its code and the upstream cached WASM module while the server prepares the playback link. Previously these waits ran in series. Preparation creates no player, audio context, decoder, transport or second clock. Native MP4 candidates and explicit legacy-engine choices bypass this preparation.
2. Accept the server parser's `avc` spelling for H.264 in the compatible iOS MP4 startup lane. Previously recognized H.264 files could unnecessarily load Movi.
3. Fix provider scope ownership. The deployed manual switch reached the new file in 4.45 s but emitted a null reactive-observer error during teardown. Fusion had reused `ctx.player.scope`, which Vidstack disposes on provider replacement. It now owns an independent scope made by Vidstack's existing factory. A version-checked postinstall shim exposes that factory from the pinned Vidstack 1.15.7 client bundle; it does not implement another reactive system. The old ownership reproduced three null-observer errors in the new repeated-replacement regression; the corrected ownership passed without page errors.

Opening phases (code, format sniff, upstream load, resume, first frame) now appear in advanced diagnostics and `window.__fusion.snapshot().openPhases`. This separates network/metadata/decoder/resume delays on devices that cannot be automated locally.

A controlled local synthetic benchmark with a simulated 1000 ms link lookup measured first frames at 3.43 s serial versus 1.21 s overlapped in the initial pair; with browser code caching, 1.49 s versus 1.23 s. This small, ordered sample is evidence of overlap, not a distribution or an iOS speed guarantee. [Raw benchmark](benchmarks/startup-overlap.json).

Local checks: production build, 49 unit checks, and 22 browser checks passed; one real-media-manifest check was skipped. A clean install using only the Docker pre-install manifests and both patch scripts passed, including idempotent reapplication. Both scripts are copied before `npm ci`, preserving dependency-layer caching. The full physical iPhone 17 Pro / M1 iPad Pro large-file issue remains to be retested after the candidate is deployed by the user.


The candidate production UI was additionally served only inside the automated browser on the test origin; the original response security headers and the live test backend remained in place. The same real manual source change then completed without a page error, with one canvas and continued playback. Observed switch readiness was 4.76 s versus 4.45 s in the earlier deployed-code trial, so this check demonstrates the teardown correction rather than a manual-switch speed improvement. Candidate opening phases showed code already prepared (0.1 ms), format sniff 388 ms cumulative, upstream load 618 ms cumulative, resume ready 1945 ms and first-frame observation 2289 ms. No candidate was deployed to the VPS during this check.
