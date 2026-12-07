import { describe, expect, it } from "vitest";
import { nativeDecodeVerdict, type MediaCapabilitiesLike, type NativeVideoInfo } from "../../fusion/native-start";

const hdr4k: NativeVideoInfo = { codec: "hvc1.2.4.L153.B0", width: 3840, height: 2160, framerate: 24, bitrate: 60e6, primaries: "bt2020", transfer: "pq" };
const mc = (r: { supported: boolean; smooth: boolean; powerEfficient?: boolean }, seen: Record<string, unknown>[] = []): MediaCapabilitiesLike =>
  ({ decodingInfo: async c => (seen.push(c), { powerEfficient: false, ...r }) });
const yes = () => "probably", no = () => "";

describe("Media Capabilities decoder-lane choice", () => {
  it("goes native when the real 4K HDR stream decodes supported and smooth", async () => {
    const seen: Record<string, unknown>[] = [];
    const v = await nativeDecodeVerdict(hdr4k, mc({ supported: true, smooth: true, powerEfficient: true }, seen), no);
    expect(v).toMatchObject({ native: true, via: "media-capabilities", powerEfficient: true });
    expect(seen[0]).toMatchObject({ type: "file", video: { contentType: 'video/mp4; codecs="hvc1.2.4.L153.B0"', width: 3840, height: 2160,
      bitrate: 60e6, transferFunction: "pq", colorGamut: "rec2020", hdrMetadataType: "smpteSt2086" } });
  });
  it("keeps Movi when supported but not smooth (4K above the device decoder)", async () => {
    expect(await nativeDecodeVerdict(hdr4k, mc({ supported: true, smooth: false }), yes)).toMatchObject({ native: false, reason: "not smooth at this size/bitrate" });
  });
  it("keeps Movi when the HDR transfer function is unsupported", async () => {
    const hdrOnly: MediaCapabilitiesLike = { decodingInfo: async c => ({ supported: !(c.video as { transferFunction?: string }).transferFunction, smooth: true, powerEfficient: true }) };
    expect(await nativeDecodeVerdict(hdr4k, hdrOnly, yes)).toMatchObject({ native: false, reason: "unsupported" });
    expect(await nativeDecodeVerdict({ ...hdr4k, transfer: "bt709", primaries: "bt709" }, hdrOnly, yes)).toMatchObject({ native: true });
  });
  it("falls back to canPlayType when the API is missing or throws", async () => {
    expect(await nativeDecodeVerdict(hdr4k, undefined, yes)).toMatchObject({ native: true, via: "can-play-type" });
    expect(await nativeDecodeVerdict(hdr4k, undefined, no)).toMatchObject({ native: false, via: "can-play-type" });
    const broken: MediaCapabilitiesLike = { decodingInfo: async () => { throw new TypeError("bad config"); } };
    expect(await nativeDecodeVerdict(hdr4k, broken, yes)).toMatchObject({ native: true, via: "can-play-type" });
  });
  it("never sends hev1 / Dolby Vision dvhe sample entries to the native lane", async () => {
    const ok = mc({ supported: true, smooth: true, powerEfficient: true });
    expect(await nativeDecodeVerdict({ ...hdr4k, codec: "hev1.2.4.L153.B0" }, ok, yes)).toMatchObject({ native: false });
    expect(await nativeDecodeVerdict({ ...hdr4k, codec: "dvhe.05.06" }, ok, yes)).toMatchObject({ native: false });
  });
});
