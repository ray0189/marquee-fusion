import { describe, expect, it } from "vitest";
import { aacCopyUnsafe } from "../../fusion/lane";
describe("AAC 7.1 in the native lane", () => {
  it("copies stereo and 5.1 AAC, re-packages 7.1", () => {
    expect(aacCopyUnsafe("aac", 2)).toBe(false);
    expect(aacCopyUnsafe("aac", 6)).toBe(false);
    expect(aacCopyUnsafe("aac", 8)).toBe(true);
    expect(aacCopyUnsafe("eac3", 8)).toBe(false);
  });
});

import { fixFlacSampleSize } from "../../fusion/lane";
describe("FLAC init segment", () => {
  const build = (entryBits: number, streaminfoBps: number) => {
    const d = new Uint8Array(80);
    d.set([0x66, 0x4c, 0x61, 0x43], 0); // fLaC
    d[4 + 18] = entryBits >> 8; d[4 + 19] = entryBits & 0xff;
    d.set([0x64, 0x66, 0x4c, 0x61], 40); // dfLa
    const si = 40 + 12, b = streaminfoBps - 1;
    d[si + 12] = (b >> 4) & 1; d[si + 13] = (b & 0xf) << 4;
    return d;
  };
  it("copies STREAMINFO bit depth into the sample entry", () => {
    const out = fixFlacSampleSize(build(16, 24));
    expect((out[22] << 8) | out[23]).toBe(24);
  });
  it("leaves matching and non-FLAC data untouched", () => {
    const ok = build(16, 16);
    expect(fixFlacSampleSize(ok)).toBe(ok);
    const other = new Uint8Array(32);
    expect(fixFlacSampleSize(other)).toBe(other);
  });
});

import { muxedCodecString } from "../../fusion/lane";
describe("native lane codec label", () => {
  it("labels HEVC as hvc1 (what the muxer writes, and all Safari accepts)", () => {
    expect(muxedCodecString("hev1.2.4.H150.90")).toBe("hvc1.2.4.H150.90");
    expect(muxedCodecString("dvhe.08.06")).toBe("dvh1.08.06");
    expect(muxedCodecString("av01.0.12M.10")).toBe("av01.0.12M.10");
  });
});
