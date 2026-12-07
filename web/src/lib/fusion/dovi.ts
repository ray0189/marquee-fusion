/** Dolby Vision profile 7 (UHD Blu-ray remuxes) carries an enhancement layer as HEVC NAL units of type 63
 *  interleaved with the base-layer picture. Apple's VideoToolbox (iPhone/iPad/Mac Safari) produces no frames
 *  for such samples, so the film opens to a black screen. Every non-Dolby-Vision player shows the base layer:
 *  a full-resolution HDR10 picture. We do the same, removing only the type-63 units; the base layer and the
 *  RPU (type 62) are copied byte for byte. */

const EL = 63;

/** lengthSizeMinusOne from an hvcC record; null when the description is missing or Annex B. */
export function hvccLengthSize(description: AllowSharedBufferSource | undefined): number | null {
  if (!description) return null;
  const d = description instanceof Uint8Array ? description
    : ArrayBuffer.isView(description) ? new Uint8Array(description.buffer, description.byteOffset, description.byteLength)
    : new Uint8Array(description as ArrayBufferLike);
  if (d.length < 23 || d[0] !== 1) return null; // configurationVersion 1; Annex B starts with 0
  return (d[21] & 3) + 1;
}

/** Remove enhancement-layer NAL units from a length-prefixed HEVC sample. Returns the same array when
 *  there is nothing to remove (the common case costs one walk over the NAL headers). */
export function stripEnhancementLayer(data: Uint8Array, lengthSize = 4): Uint8Array {
  const keep: Array<[number, number]> = [];
  let dropped = false;
  for (let i = 0; i < data.length;) {
    if (i + lengthSize > data.length) return data; // malformed: leave untouched
    let n = 0;
    for (let k = 0; k < lengthSize; k++) n = n * 256 + data[i + k];
    const end = i + lengthSize + n;
    if (n < 2 || end > data.length) return data;
    if (((data[i + lengthSize] >> 1) & 0x3f) === EL) dropped = true;
    else keep.push([i, end]);
    i = end;
  }
  if (!dropped) return data;
  const out = new Uint8Array(keep.reduce((s, [a, b]) => s + b - a, 0));
  let o = 0;
  for (const [a, b] of keep) { out.set(data.subarray(a, b), o); o += b - a; }
  return out;
}

/** Same for Annex B samples (start codes), which Movi feeds when the file's extradata is Annex B. */
export function stripEnhancementLayerAnnexB(data: Uint8Array): Uint8Array {
  const starts: number[] = [];
  for (let i = 0; i + 3 <= data.length; i++) {
    if (data[i] === 0 && data[i + 1] === 0 && data[i + 2] === 1) { starts.push(i + 3); i += 2; }
  }
  if (!starts.some((s) => s < data.length && ((data[s] >> 1) & 0x3f) === EL)) return data;
  const parts: Uint8Array[] = [];
  starts.forEach((s, j) => {
    let end = j + 1 < starts.length ? starts[j + 1] - 3 : data.length;
    while (end > s && data[end - 1] === 0) end--; // the zero of a 4-byte start code belongs to the next unit
    if (s < data.length && ((data[s] >> 1) & 0x3f) !== EL) parts.push(data.subarray(s, end));
  });
  const out = new Uint8Array(parts.reduce((t, p) => t + 4 + p.length, 0));
  let o = 0;
  for (const p of parts) { out.set([0, 0, 0, 1], o); out.set(p, o + 4); o += 4 + p.length; }
  return out;
}

/** Movi decodes through WebCodecs. Wrap VideoDecoder so HEVC chunks lose their enhancement layer before
 *  the hardware decoder sees them. Installed once; other codecs and clean HEVC pass through unchanged. */
export function installDolbyVisionFilter(): void {
  const VD = (globalThis as { VideoDecoder?: typeof VideoDecoder }).VideoDecoder;
  if (!VD || (VD.prototype as { __doviFilter?: boolean }).__doviFilter) return;
  const proto = VD.prototype as VideoDecoder & { __doviFilter?: boolean; __doviLen?: number | null; __doviHevc?: boolean };
  proto.__doviFilter = true;
  const configure = proto.configure;
  const decode = proto.decode;
  proto.configure = function (this: typeof proto, config: VideoDecoderConfig) {
    this.__doviHevc = /^(hev1|hvc1|dvh1|dvhe)/.test(config.codec);
    this.__doviLen = this.__doviHevc ? hvccLengthSize(config.description) : null;
    return configure.call(this, config);
  };
  proto.decode = function (this: typeof proto, chunk: EncodedVideoChunk) {
    if (!this.__doviHevc) return decode.call(this, chunk);
    const raw = new Uint8Array(chunk.byteLength);
    chunk.copyTo(raw);
    const out = this.__doviLen ? stripEnhancementLayer(raw, this.__doviLen) : stripEnhancementLayerAnnexB(raw);
    if (out === raw) return decode.call(this, chunk);
    return decode.call(this, new EncodedVideoChunk({ type: chunk.type, timestamp: chunk.timestamp, duration: chunk.duration ?? undefined, data: out }));
  };
}
