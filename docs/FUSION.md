# Marquee Fusion: full decoding integration

Development branch: `feature/marquee-fusion`. No VPS deployment or original Marquee branch changes.

## Playback architecture

The default Fusion path runs the published `movi-player/player` 0.4.1 engine: hardware-first WebCodecs video, FFmpeg-WASM software decoding (including dav1d AV1), FFmpeg audio, its audio-master clock, WebGL/canvas presentation and its bounded frame/audio queues. No second native media engine plays concurrently. The native element created by Vidstack is a hidden mount anchor and is never given a playable media source by Fusion.

A custom Vidstack provider forwards commands and engine events, retaining the Marquee player controls and unified settings from `marquee-next`. It emits Vidstack `time-change` events from Movi's clock; it does not create a timer-based playback clock. Embedded text/bitmap subtitles are listed in the same captions menu. PGS uses Movi's decoder; styled ASS/SSA uses JASSUB/libass, manually rendered against Movi's media time. External subtitles and server timing remain supported. Embedded font attachment delivery is an upstream limitation and has not been claimed as complete.

Mediabunny 1.65.2 remains integrated for metadata inspection and the explicit native remux alternative. Inspection shares the selected source's Movi HttpSource, uses no redundant source cache and disposes its parser before Movi starts demux/decode. The explicit native-remux engine uses Mediabunny sinks/muxers and the browser media timeline; it is an alternative, not a concurrent decoding pipeline.

## Source and quality lock

- Movi receives one immutable prebuilt SourceAdapter. This bypasses adaptive-manifest detection and rendition switching. Automatic quality selection is disabled.
- No automatic source/quality switching or provider transcoding is permitted by the client recovery ladder, even if old preferences/server defaults enabled it.
- The initial CDN and proxy alternatives must address the same selected file. Decoding fallback changes implementation, never the media URL, resolution or encoding.
- Automatic episode advancement is disabled; Next Episode remains a manual control.
- PCM decoding/downmixing is now permitted for broad audio compatibility. Multichannel routing and downmix/clipping protection are delegated to the upstream engine; no new custom audio mixer is introduced. PCM playback does not preserve encoded Atmos/DTS:X object metadata as a bitstream.

## Features restored from marquee-next

Provider adapters, smart playback APIs, unified player settings, security/session hardening, diagnostics adapters, advanced admin/monitor/Cloudflare interfaces, encrypted backups/restores, migrations and deployment configuration files were imported from `b4aa00d`. No deployment scripts were executed. Automatic recovery actions that change the source or quality are deliberately overridden by the user's strict-lock requirement. See [feature parity audit](FUSION-NEXT-PARITY.md).

## Memory and buffering

The active Movi HttpSource/cache budget is 24 MiB (conservative), 40 MiB (normal), or 64 MiB (aggressive), with upstream bounded head/metadata caches and decoder queues. This is not a total-process RAM limit: WASM linear memory, decoder surfaces, audio, GPU allocations and transient reads are additional. Hardware capability, bitrate and file indexing affect seeking and buffering. The old MME OPFS read-ahead implementation has not been silently reintroduced; parity requires an equivalent behavior test, not an assertion that identical internals exist.

## Tests and limitations

`cd web && npm ci && npm run build && npm run test:unit && npm test` checks the production build, player adapters and browser behavior. Full media validation is opt-in using a private manifest; no signed URL or viewer credential belongs in Git. See [validation protocol/results](FUSION-VALIDATION.md).

The full Movi path has played the local H.264/AAC fixture with hardware WebCodecs video and FFmpeg audio. Real HDR/HEVC/AV1/DTS/TrueHD observations and sustained test results must be taken from the validation report, not the earlier range-reader benchmarks. Native Safari automation requires Safari's Allow Remote Automation setting; no browser security setting is changed automatically. A platform decoder label alone does not establish actual hardware acceleration (in particular, Apple M1 has no hardware AV1 decoder). Physical HDR luminance and lip-sync require display/audio measurements; metadata and clock agreement do not establish those.

## Upstream API/licence compatibility

Marquee is MIT; Movi's wrapper is Apache-2.0 and its native WASM includes separately licensed components; Mediabunny is MPL-2.0. No upstream codec files were modified. The integration uses public MoviPlayer, SourceAdapter, subtitle-renderer and Vidstack provider APIs. The tested Movi build recipe includes FFmpeg software HEVC, DTS, TrueHD and bitmap subtitle decoders and dav1d AV1. Preserve native notices, corresponding source/build access and LGPL replacement/relink rights when distributing compiled assets. See [third-party notices](THIRD_PARTY_LICENSES.md).

### Pinned Movi compatibility patches

`npm ci` in `web` runs `scripts/patch-movi.mjs`. It preserves Marquee's +12 dB boost by raising the pinned Movi 0.4.1 AudioRenderer volume ceiling from 2 to 4; all scheduling, output mixing and limiting remain upstream. The script checks both version and a single exact bundle match, is idempotent, and fails on upstream drift. Do not install with lifecycle scripts disabled when building this feature. The same script serializes upstream subtitle decode calls, preventing consecutive bitmap packets from sharing an in-flight FFmpeg subtitle result; seek/source generation checks stop obsolete work from resuming the demux loop. It also preserves a valid subtitle timestamp of zero across the upstream C bridge's missing-PTS sentinel. No upstream license notices are removed. See `FUSION-VALIDATION.md` for tests and remaining compatibility work.

### Startup and provider lifecycle

Movi preparation overlaps playback-link lookup for selected non-MP4 sources. It uses upstream's cached WASM module without creating a media pipeline. Advanced opening-phase diagnostics distinguish code preparation, format sniffing, load, resume and first frame.

`npm ci` also runs `scripts/patch-vidstack.mjs`, checked against locked Vidstack 1.15.7. It exposes the existing client scope factory so each Fusion provider owns its own disposable scope. Sharing the UI player's scope caused reactive teardown errors on manual source changes. Review this compatibility export when changing Vidstack versions. Docker copies both postinstall scripts before dependency installation.
