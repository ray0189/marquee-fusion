# Initial Fusion range-reader benchmarks (superseded)

These observations describe the earlier native-remux architecture. They do not measure the new full Movi decoding path. See [current validation](FUSION-VALIDATION.md).

Measured 7 December 2026 on an Apple M1, 8 GiB RAM, macOS 15.8.3, Node 26.14.0. Browser: installed Brave/Chromium, reported HeadlessChrome 158.0.0.0. Playwright uses a temporary profile, not the user's browsing profile. All media requests use local Vite servers. No VPS or production service was used.

## Playback measurements

These are **single observations, not statistical speedup claims**. Each file is 12 seconds, 24 fps, H.264 with two AAC tracks. Pictures contain a flat background, a moving rectangle and periodic white flashes. They are exceptionally easy to decode and much lower bitrate than films. The 4K fixture is SDR, not HDR.

| Engine | Fixture | First frame, ms | Buffered seek to 8s, ms | Dropped/total frames |
| --- | --- | ---: | ---: | ---: |
| MME a198707 | 720p MP4 | 1154.8 | 5.6 | 6/89 |
| MME a198707 | 4K MKV | 108.5 | 13.7 | 0/82 |
| Native | 720p MP4 | 337.8 | 5.7 | 0/83 |
| Fusion | 720p MP4 | 146.0 | 5.5 | 0/83 |
| Native | 4K MKV | 60.4 | 31.3 | 0/83 |
| Fusion | 4K MKV | 94.5 | 15.6 | 0/83 |

First-frame latency includes session opening and the first requestVideoFrameCallback. Seek latency ends at `seeked`, not physical display scanout. Playback is observed for 2 seconds before the seek and approximately 1.2 seconds afterward. MME baseline used original revision a198707 and the same fixture bytes; hashes were compared. Baseline and Fusion ran separately, in a fixed order, with different module/worker startup and cache states. The first 720p MME sample includes substantial startup work and is not evidence of a general 8x or 10x improvement. Native direct play started faster than Fusion for the 4K sample. A longer randomized cold/warm benchmark campaign is required for comparative performance claims.

Raw observations: [Fusion/native](benchmarks/chromium.json), [MME baseline](benchmarks/mme-baseline.json). CDP Media properties report `VideoToolboxVideoDecoder` and a platform video decoder for Fusion on this Mac. This confirms the platform decoding path was selected; it does not measure GPU utilization or guarantee hardware support on other devices.

JS heap sampled during Fusion playback was approximately 17 MiB. This excludes native buffers, decoder surfaces, workers and GPU memory, and is not a peak or total-process RAM measurement. A/V synchronization is delegated to the single browser media timeline; physical lip-sync error was not measured.

## Build footprint

The original production build contains 21,145,197 bytes; Fusion contains approximately 4.06 MB before compression. The removed MME WASM artifacts alone total 9,257,135 bytes. These compare total generated build directories, including lazy assets, not first-page network downloads. Removing unused DTS/TrueHD/JASSUB and MME runtime code contributes to the reduction. Codec capability also changes; footprint reduction does not establish equivalent universal codec coverage.

## Checks

- Production TypeScript/Vite build: passed.
- Eight local Playwright checks: passed. Native/Fusion 720p and 4K playback, seeking and teardown; no-transcode unsupported-source policy; concurrent HTTP reads at offsets above 4 GiB; source close rejection; aborted probe cleanup; resume and rapid seeks during audio switches.
- GitHub CI for initial Fusion commit 071f897: all five jobs passed, including **34 API tests**, web build, line-ending checks, Windows checkout and isolated Compose smoke. [Run](https://github.com/ray0189/marquee-fusion/actions/runs/47724767465). Later frontend hardening adds browser tests to CI, pinned to Ubuntu 24.04 because the tested Playwright release does not support the newer `ubuntu-latest` image.
- Local full API suite: installation blocked by the configured package index not exposing the repository's pinned FastAPI version. GitHub's API job passed with the unchanged pins. Modified Python file compiled locally.
- `git diff --check`: passed.
- `npm audit`: four inherited findings (Vite/esbuild and React Router dependency chains); this change does not perform a breaking framework/toolchain upgrade. Do not treat it as a security certification.

## Reproduce

From `web/`: `npm ci`, `npx playwright install chromium`, `npm test`, `npm run build`. On this machine the automatic browser download was incomplete, so the local run used `PW_EXECUTABLE_PATH='/Applications/Brave Browser.app/Contents/MacOS/Brave Browser' npm test`. CI installs its own browser. Checked-in fixtures avoid relying on OS-specific AAC encoding. Regenerate them only on a browser supporting H.264/AAC encoding: `GENERATE_FIXTURES=1 npm test`.

For the historical comparison, clone original Marquee at a198707, run its Vite server on port 5174, copy the two fixture files into its `web/public/` as `fusion-fixture.mp4` and `fusion-fixture.mkv`, then run `MME_CHECKOUT=/absolute/original/checkout PW_EXECUTABLE_PATH=/path/to/chromium node tests/baseline.mjs` from Fusion's `web/`. The baseline harness is test-only; no MME runtime is included in Fusion.

## Outstanding release validation

Real high-bitrate 4K HDR10/HLG/Dolby Vision, 10-bit and open-GOP streams, HEVC/AV1 across GPU generations, long playback and quota-pressure stress, physical A/V sync, Safari/iOS and Firefox, casting, subtitle variants and native-only object/HD audio remain unverified. The full Movi software-video decoder is not integrated. Unsupported native video or fidelity-unsafe audio fails visibly. The full requested performance/compatibility target is **not yet proven**; no deployment is approved or performed.

## Fixture provenance

Fixtures are generated entirely by `web/tests/harness.ts` and contain no third-party media. SHA-256:

- `720p.mp4`: `ef651ecac4ed979a7b4705e767d1d9fc29ef2d06eb8bdc3dfab936c7dc9c0996`
- `4k.mkv`: `7325af0b0dc5d72a8e697e014b259fe43d2c25eb2d0ac83ed2915debf696a0d6`
