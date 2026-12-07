import { describe, expect, it } from "vitest";
import { sampleEntryFourcc, withSampleEntry } from "../../fusion/inspect-core";
const stsd = (entry: string) => { const b = new Uint8Array(32); const put = (s: string, at: number) => [...s].forEach((c, k) => (b[at + k] = c.charCodeAt(0)));
  put("stsd", 4); put(entry, 20); return b; };
describe("real HEVC sample entry (Mediabunny always reports hev1.)", () => {
  it("reads the stsd video entry", () => {
    expect(sampleEntryFourcc([stsd("hvc1")])).toBe("hvc1");
    expect(sampleEntryFourcc([new Uint8Array(8), stsd("dvh1")])).toBe("dvh1");
    expect(sampleEntryFourcc([stsd("mp4a")])).toBe(null);
  });
  it("corrects the codec string so hvc1 files keep the native lane and hev1 files leave it", () => {
    expect(withSampleEntry("hev1.2.4.H150.90", "hvc1")).toBe("hvc1.2.4.H150.90");
    expect(withSampleEntry("hev1.2.4.H150.90", "hev1")).toBe("hev1.2.4.H150.90");
    expect(withSampleEntry("hev1.2.4.H150.90", null)).toBe("hev1.2.4.H150.90");
    expect(withSampleEntry("avc1.640033", "hvc1")).toBe("avc1.640033");
  });
});
