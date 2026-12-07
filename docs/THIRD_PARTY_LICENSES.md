# Third-party licences and source access

Marquee remains MIT (root LICENSE). Dependencies retain their own licences.

- **Movi 0.4.1**, Ujjawal Kashyap and contributors: Apache-2.0. [Source](https://github.com/MrUjjwalG/movi-player/tree/8bd0b50d7cdfcef635e015ea93e365876088969d), [published package/source](https://registry.npmjs.org/movi-player/-/movi-player-0.4.1.tgz), [licence text](licenses/MOVI-APACHE-2.0.txt). Only the HTTP source is used; Movi's WASM is not loaded. DTS/TrueHD decoder packages were removed because automatic PCM conversion cannot satisfy the strict quality policy.
- **Mediabunny 1.65.2**, Vanilagy and contributors: MPL-2.0. [Source](https://github.com/Vanilagy/mediabunny), [exact package/source](https://registry.npmjs.org/mediabunny/-/mediabunny-1.65.2.tgz), [licence text](licenses/MEDIABUNNY-MPL-2.0.txt). Unmodified library; any modifications to covered files retain MPL source obligations.
- **@mediabunny/ac3 1.65.2**: MPL-2.0 wrappers and bundled FFmpeg/native LGPL components. Corresponding package `src/`, `licenses/` and build instructions must accompany source availability. [Repository](https://github.com/Vanilagy/mediabunny/tree/main/packages). Exact versions are in `web/package-lock.json`.
- **@mediabunny/flac-encoder 1.65.2**: MPL-2.0 wrapper with upstream native-library notices in the package's `licenses/` directory. [Repository](https://github.com/Vanilagy/mediabunny/tree/main/packages/flac-encoder).
- JASSUB and its GPL `rvfc-polyfill` dependency were removed with the unused MME subtitle renderer. External subtitles and server-side retiming remain supported.
- React, React Router, Vidstack, hls.js, lucide, QRCode and font packages retain the notices shipped in their npm packages; inspect exact resolved versions in the lockfile.

Do not publish a binary distribution without shipping the relevant notices and establishing corresponding source/build access for LGPL components. Separate WASM files alone do not discharge LGPL obligations. No new written source-offer promise is made here. This development repository is private and has not been deployed.
