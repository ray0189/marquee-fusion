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

The harness records elapsed wall time, first observed presented frame (20 ms polling resolution, not physical scanout), selected-source identity, current position, decoded-frame events, presented-frame health, decoder/session statistics, seeks and JS heap snapshots where available. It rejects unexpected `/api/` requests, including transcode and source-replacement requests. Real-media tests are explicitly skipped without a supplied manifest; a skip is not a pass for the codec matrix.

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
- Full Movi tests must be run after the new session/provider integration builds. Test preparation is not test execution, and no real codec or sustained-playback pass is claimed here until results are recorded.
