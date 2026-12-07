import { describe, expect, it } from "vitest";
import { nativeStart } from "../../fusion/native-start";
import type { PlayResult } from "../../../types";
const file = { file: { name: "movie.mp4", size: 1 }, hints: { codec: "hevc", audio: ["aac"], container: "mp4" } } as PlayResult;
describe("native direct lane (every platform)", () => {
  it("uses native playback only when both encoded tracks are supported", () => {
    expect(nativeStart(file, () => "probably")).toBe(true);
    // The server's release parser calls H.264 "avc".
    expect(nativeStart({ ...file, hints: { ...file.hints, codec: "avc" } }, () => "probably")).toBe(true);
    expect(nativeStart(file, () => "")).toBe(false);
    // Chrome: H.264/AAC MP4 plays natively (was sent to Movi outside iOS); E-AC-3 it can't play stays off.
    const chrome = (m: string) => (/ec-3|ac-3/.test(m) ? "" : "probably");
    expect(nativeStart({ ...file, hints: { ...file.hints, codec: "avc" } }, chrome)).toBe(true);
    expect(nativeStart({ ...file, hints: { ...file.hints, audio: ["eac3"] } }, chrome)).toBe(false);
  });
  it("keeps unknown formats and software-only audio on Movi", () => {
    for (const audio of [["dts"], ["truehd"], ["aac", "dts"], []])
      expect(nativeStart({ ...file, hints: { ...file.hints, audio } }, () => "probably")).toBe(false);
    expect(nativeStart({ ...file, file: { name: "movie.mkv", size: 1 } }, () => "probably")).toBe(false);
    expect(nativeStart({ ...file, hints: { ...file.hints, codec: "unknown" } }, () => "probably")).toBe(false);
  });
});
