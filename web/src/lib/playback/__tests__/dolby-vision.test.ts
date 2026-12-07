import { describe, expect, it } from "vitest";
import { ALL_FORMATS, BufferSource, EncodedPacketSink, Input } from "mediabunny";
import { hvccLengthSize, stripEnhancementLayer, stripEnhancementLayerAnnexB } from "../../fusion/dovi";

const nalTypes = (d: Uint8Array, len: number) => {
  const t: number[] = [];
  for (let i = 0; i < d.length;) { let n = 0; for (let k = 0; k < len; k++) n = n * 256 + d[i + k]; t.push((d[i + len] >> 1) & 0x3f); i += len + n; }
  return t;
};

describe("Dolby Vision profile 7 enhancement layer", () => {
  it("removes only type-63 units from a real profile 7 sample", async () => {
    const fs = await import(/* @vite-ignore */ `node:${"fs"}`);
    const bytes = fs.readFileSync(new URL("./fixtures/dv-p7-3frames.mkv", import.meta.url));
    const input = new Input({ source: new BufferSource(bytes), formats: ALL_FORMATS });
    const track = (await input.getPrimaryVideoTrack())!;
    const len = hvccLengthSize((await track.getDecoderConfig())!.description)!;
    expect(len).toBe(4);
    const key = (await new EncodedPacketSink(track).getFirstPacket())!;
    const before = nalTypes(key.data, len);
    expect(before).toContain(63);
    const after = nalTypes(stripEnhancementLayer(key.data, len), len);
    expect(after).not.toContain(63);
    expect(after).toEqual(before.filter((t) => t !== 63)); // base layer + RPU untouched, in order
  });
  it("leaves clean HEVC untouched (same array)", () => {
    const clean = new Uint8Array([0, 0, 0, 3, 0x02, 0x01, 0xaa]);
    expect(stripEnhancementLayer(clean, 4)).toBe(clean);
  });
  it("handles Annex B samples", () => {
    const d = new Uint8Array([0, 0, 0, 1, 0x02, 0x01, 0xaa, 0, 0, 1, 0x7e, 0x01, 0xbb]);
    expect([...stripEnhancementLayerAnnexB(d)]).toEqual([0, 0, 0, 1, 0x02, 0x01, 0xaa]);
  });
});
