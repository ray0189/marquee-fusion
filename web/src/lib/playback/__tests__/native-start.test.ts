import { describe, expect, it } from "vitest";
import { iosNativeStart } from "../../fusion/native-start";
import type { PlayResult } from "../../../types";
const file = { file: { name: "movie.mp4", size: 1 }, hints: { codec: "hevc", audio: ["aac"], container: "mp4" } } as PlayResult;
const iphone = { userAgent: "iPhone", maxTouchPoints: 5 };
describe("iOS native startup lane", () => {
  it("uses native playback only when both encoded tracks are supported", () => {
    expect(iosNativeStart(file, iphone, () => "probably")).toBe(true);
    // The server's release parser calls H.264 "avc".
    expect(iosNativeStart({ ...file, hints: { ...file.hints, codec: "avc" } }, iphone, () => "probably")).toBe(true);
    expect(iosNativeStart(file, iphone, () => "")).toBe(false);
    expect(iosNativeStart(file, { userAgent: "Macintosh", maxTouchPoints: 5 }, () => "probably")).toBe(true);
    expect(iosNativeStart(file, { userAgent: "Macintosh", maxTouchPoints: 0 }, () => "probably")).toBe(false);
  });
  it("keeps unknown formats and software-only audio on Movi", () => {
    for (const audio of [["dts"], ["truehd"], ["aac", "dts"], []])
      expect(iosNativeStart({ ...file, hints: { ...file.hints, audio } }, iphone, () => "probably")).toBe(false);
    expect(iosNativeStart({ ...file, file: { name: "movie.mkv", size: 1 } }, iphone, () => "probably")).toBe(false);
    expect(iosNativeStart({ ...file, hints: { ...file.hints, codec: "unknown" } }, iphone, () => "probably")).toBe(false);
  });
});
