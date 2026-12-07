# Marquee Next preservation audit

Reference: original Marquee `feature/marquee-next`, revision `b4aa00d` (read-only upstream). Fusion remains on `feature/marquee-fusion` in its separate repository. No production deployment is part of this work.

This is an implementation audit, not a declaration that every feature has been exercised against live services. The initial Fusion branch was based on `a198707` and omitted the later application features listed below. The continuation imports these features before adapting the engine boundary.

| Feature group from marquee-next | Relevant files | Preservation and validation requirement |
| --- | --- | --- |
| Atomic device registration, device-bound/sliding sessions, scoped media handles, source authorization, log redaction | `api/app/devices.py`, `security.py`, `deps.py`, `logsafe.py`, `routes/watch.py` | Imported from the reference. Keep the expanded auth tests and do not weaken origin/source checks for test convenience. |
| Provider abstraction; TorBox, Real-Debrid, AllDebrid, Premiumize, Debrid-Link and Offcloud; resilience and health | `api/app/providers/`, `resolver.py`, `library.py`, `routes/providers_admin.py` | Imported with adapter tests. Tests use mocked provider HTTP; live-account compatibility is not established by mocked tests. |
| Playback plan, failure/refresh API, source ranking, measured throughput, metrics | `api/app/smart.py`, `recovery.py`, `routes/playback_api.py`, `web/src/lib/playback/` | Preserve API and manual ranking. Override automatic source/quality/provider changes under Fusion's strict lock. Same-file refresh must be checked against the selected media identity. |
| Unified player settings, remembered device preferences, quality/audio/subtitle/speed/engine controls, diagnostics | `PlayerControls.tsx`, `PlayerSettings.tsx`, `web/src/lib/playback/prefs.ts` | Imported. Engine controls must address Fusion/Movi rather than removed MME, and must not expose non-functional settings. Browser interaction coverage is required after the provider bridge is wired. |
| Volume boost up to +12 dB and persistence across sources | `web/src/lib/boost.ts`, `PlayerControls.tsx` | Imported. Canvas/Web Audio playback needs an equivalent gain path; the HTMLVideoElement-only boost path cannot be counted as preserved for Movi without wiring it. |
| Advanced settings, live monitoring, worker heartbeat and runtime cache TTL | `api/app/advanced.py`, `monitor.py`, `metrics.py`, admin Advanced/Monitor tabs | Imported with tests. Preserve polling pause when hidden and server-side admin authorization. |
| Cloudflare setup, encrypted credentials, verify/plan/apply | `api/app/cloudflare.py`, `routes/cloudflare.py`, admin Cloudflare tab | Imported. Do not invoke apply during playback development. Existing upstream tests use mocked HTTP. |
| Encrypted portable backup, scheduled backup, restore preview/staging and offline recovery | `backup_*.py`, `portable_backup.py`, `restore.py`, admin Backup tab | Imported with tests. No real production backup, restore or restart was requested. |
| Migration pairing, secure transfer and approved handover | `migration.py`, `routes/migration.py`, admin Migration tab | Imported with tests. These are application capabilities, not authorization to pair or alter a live server. |
| Database/worker startup safety, compressed static assets, CSP, resource guardrails | `api/docker-entrypoint.sh`, `compose.yaml`, `deploy/` | Retain source configuration, but do not deploy it. Verify local/CI builds and isolated smoke tests. |
| Player subtitle selection and timing, ASS/SSA styling/fonts, embedded PGS | next `mme/sdk/src/subtitle-tracks.ts`, `subtitle-overlay.ts` | The removed MME Rust/worker implementation cannot simply be called “preserved.” Replacement Movi/libass paths require embedded/external selection, timing, seek flush, styling, fonts and bitmap composition tests. |
| BS.775 multichannel downmix with center-channel retention, limiter/normalization, layout mapping | next `mme/core/src/downmix.rs`, `mme/sdk/src/downmix.ts` | Movi's software audio path must be validated with channel-identified 5.1/7.1 material. A successful decode or two output channels alone does not prove correct mapping. |
| Disk read-ahead (OPFS), one prioritized download, bounded read cache, MSE memory reserve, minute-behind seek cache, rebuffer gates | next `mme/sdk/src/disk-cache.ts`, `session.ts`, `libav-backend.ts` | Movi's bounded transport/backpressure is an alternative implementation, not proven feature equivalence. Document any omitted disk cache/reserve behavior and compare sustained memory, refill and back-seek results. |
| Dolby Vision detection from the file, HDR color/BT.2390 behavior, hardware/software decode governor | next `dovi.ts`, `render/color.ts`, Rust governor/planner | Actual HDR/display/device validation is required. Display-P3 capability or “HDR” metadata is insufficient to establish HDR10/Dolby Vision correctness. Quality/source lock prohibits reducing resolution when decode falls behind. |

## Source-lock policy takes precedence

The reference deliberately implements recovery steps that conflict with the user's Fusion requirements: automatic source/quality switching, provider transcoding and automatic next-episode navigation. Preserve their *manual* source/quality/next controls, not their automatic transitions. Stored preferences and server defaults must not re-enable those transitions. Also remove direct-play requests that silently pre-start a server transcode.

These conflicts occur at several boundaries, not only the planner: the server transcode warm-up, initial provider-transcoding preference, old-browser fallback, client recovery ladder, server failure recommendations, Watch source switching, expired-link refresh and the end-of-file handler. Test requests and selected file identity through failures and stale async completions.

## Import evidence

At the initial continuation audit, all **72** changed/added `api/` files and all **8** changed/added admin UI feature files from `a198707..b4aa00d` were byte-identical to the reference snapshot. Later intentional engine/source-lock edits can change those hashes. Twelve of sixteen playback adapter files were identical; the four expected differences were engine contracts, diagnostics, capability/client mapping and preferences. This is source-preservation evidence only; it is not a replacement for running the expanded suites.

Upstream's own progress reports contain unverified items. Keep their distinction between mocked/unit evidence and real PostgreSQL, provider, S3, Cloudflare, migration and hardware playback evidence. Do not inherit an upstream “done” label as a fresh validation result.

## Compatibility follow-up

The continuation restores canvas-provider audio boost and corrects embedded subtitle selection plus ASS timing/host/lifecycle behavior. See `FUSION-VALIDATION.md` for evidence and unresolved parity items. It also removes an overlooked end-of-file automatic Next transition; this intentionally follows source locking rather than the reference's automatic navigation. Movi diagnostics now replace measurements from the inactive native video anchor. OPFS read-ahead, embedded attachment fonts, calibrated channel mapping and HDR output remain open; their original requirements above still apply.
