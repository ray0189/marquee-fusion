# Marquee Fusion

Development branch: `feature/marquee-fusion`. No VPS deployment or production changes.

## Architecture

Fusion composes the public `HttpSource` export from `movi-player/demuxer` 0.4.1 with Mediabunny 1.65.2's `CustomSource`, `Input`, encoded packet sinks, fragmented MP4 output and audio conversion. It does **not** instantiate MoviPlayer alongside another player. Movi's transport owns the range cache; Mediabunny's redundant source cache and prefetch are disabled. Serialized reads protect Movi's single sliding window when audio and video request different ranges.

One HTMLVideoElement is the playback clock and decoding/presentation owner. One FusionSession manages its MediaSource and audio/video SourceBuffers. The video elementary stream is copied without resizing, frame-rate changes or video encoding. Native direct play is an alternative path for the same selected file; it never runs concurrently with remux playback. Browser/GPU policy selects hardware decoding. The web application cannot force hardware availability.

The existing React/Vidstack UI, navigation, resume/history, language selection, external subtitle tracks and timing controls, next episode controls, fullscreen, casting and volume boost remain in place. Subtitle shifts use the existing server endpoint rather than the removed Rust subtitle converter. The server HLS API remains for compatibility with other clients, but Fusion does not request it or pre-start a transcode.

MME's SDK, worker pipeline, custom Rust core, libav codec artifacts, feature flags, renderer, old benchmark harness and build aliases have been removed. The small existing audio scoring and platform helpers now live inside the web application. This is a composition of upstream transport/media APIs and Marquee's existing remux integration, not a fork of two full playback engines.

## Invariants

- No automatic release/file replacement, episode advancement or server-transcoding fallback. Next-episode controls remain manual. An unsupported source produces an actionable error and leaves source selection to the viewer.
- CDN/proxy retries refer to the same resolved file. Failed probes are disposed before the next route is opened. Timed-out probes are aborted.
- Seek/restart/audio-switch operations are serialized. A newer out-of-buffer seek is retained while an older one completes.
- Encoded video packets and decoder configuration are preserved. HDR metadata is passed through the muxer; actual HDR output depends on the browser, OS and display.
- Movi's sliding window is capped at 32 MiB, plus its upstream bounded 4 MiB head and 8 MiB metadata caches. Mediabunny has no extra source cache. MSE uses an aggregate compressed bitrate budget of 80 MiB on mobile or 120 MiB on desktop, plus retained rewind data. These are targets, **not total process-memory limits**; browser decoder surfaces, muxer fragments and transient reads consume additional memory.
- Native-compatible audio is copied. Non-native ordinary AAC/MP3/Opus/Vorbis/AC-3 can use on-demand upstream decoders and FLAC output, preserving channel count with 24-bit output instead of implicit stereo AAC. DTS, TrueHD and E-AC-3 must be natively copied or fail visibly: PCM conversion cannot guarantee retention of HD extensions or object metadata.

## API and licence audit

| Repository | Inspected revision | Integration |
| --- | --- | --- |
| Marquee | `a198707` | Existing application, remux and server playback flow; MIT |
| Movi | `8bd0b50d7cdfcef635e015ea93e365876088969d` (0.4.1) | Apache-2.0; published public HttpSource API, unmodified |
| Mediabunny | `4fc067952d9c2a92832409325863df5111596949` (upstream 1.66.5) | MPL-2.0; integration deliberately retains Marquee's locked 1.65.2 and matching codec extensions |

Compatibility is exercised against the installed 1.65.2 declarations and browser tests, rather than assuming the latest checkout's API. Movi `read(offset, length)` maps to Mediabunny `read(start, end)`; disposal closes the transport and rejects reads. Neither Movi's clock, decoder, adaptive quality logic nor full player is used. Source URLs are never supplied as a ladder of interchangeable media files.

MIT application code can be distributed alongside unmodified Apache-2.0 and MPL-2.0 dependencies while retaining their respective notices and source availability. This does not relicense those dependencies as MIT. Movi's FFmpeg/WASM decoding path is not invoked. The AC-3 codec extension includes separate LGPL/native dependencies; preserve their notices and corresponding source/build access for any distribution. See [licences](THIRD_PARTY_LICENSES.md). This is a technical licence audit, not a claim that every possible future bundle or native build has been approved.

## Validation and limitations

Run `cd web && npm ci && npx playwright install chromium && npm test`. Tests use checked-in synthetic H.264/AAC MP4 and 4K Matroska fixtures, then exercise native and Fusion playback, seeking, repeated teardown and unsupported-source policy. `PW_EXECUTABLE_PATH` can point to an installed Chromium-based browser with a temporary test profile. Regenerate fixtures on a browser with AAC encoding using `GENERATE_FIXTURES=1 npm test`. `npm run build` checks TypeScript and production bundling. `window.__fusion.snapshot()` exposes non-invasive playback counters.

See [benchmark results](FUSION-BENCHMARKS.md). Synthetic low-complexity fixtures do not establish real-world 4K HDR performance. Native HEVC/AV1/Dolby Vision support varies; no alternate software-video pipeline is implemented. Unsupported MSE video codecs fail rather than being re-encoded. Native-only DTS/TrueHD/E-AC-3 playback is deliberately conservative; no lossy-core or object-metadata-stripping fallback is allowed. Full Movi software-video decoding is not integrated: codec coverage is therefore narrower than the complete Movi player. Full HDR display validation, long high-bitrate remux stress, physical A/V sync measurement, Safari/iOS, Firefox, casting, encrypted media and all subtitle formats require device coverage before release. JS heap counters exclude native/GPU memory. No maximum-speed or universal-codec claim is justified by this implementation.
