import { describe, expect, it } from "vitest";
import { preferNativeRemux } from "../../fusion/lane";
import type { PlayResult } from "../../../types";
const r = (codec: string, audio: string[], name = "film.mkv", container = "mkv") =>
  ({ file: { name, size: 1 }, hints: { codec, audio, container } }) as unknown as PlayResult;
describe("4K native lane selection", () => {
  it("sends natively decodable Matroska to the hardware player", () => {
    expect(preferNativeRemux(r("hevc", ["aac"]), true)).toBe(true);
    expect(preferNativeRemux(r("hevc", ["eac3", "atmos"]), true)).toBe(true); // DD+ Atmos
    expect(preferNativeRemux(r("av1", ["opus"], "x.webm", "webm"), true)).toBe(true);
  });
  it("keeps TrueHD/DTS, unknown codecs, MP4 and non-MSE devices on their existing paths", () => {
    expect(preferNativeRemux(r("hevc", ["truehd", "atmos"]), true)).toBe(false);
    expect(preferNativeRemux(r("hevc", ["dts"]), true)).toBe(false);
    expect(preferNativeRemux(r("mpeg2", ["ac3"]), true)).toBe(false);
    expect(preferNativeRemux(r("hevc", []), true)).toBe(false);
    expect(preferNativeRemux(r("hevc", ["aac"], "film.mp4", "mp4"), true)).toBe(false);
    expect(preferNativeRemux(r("hevc", ["aac"]), false)).toBe(false);
  });
});
