/** Did a native <video> decode any picture? Safari plays the audio of an HEVC file it cannot
 * display (hev1 sample entry, Dolby Vision profile 5, a level above the device decoder) with no
 * error event: the clock advances over a black screen. Returns null when the browser can't tell.
 */
export type VideoCounters = {
  videoWidth: number; videoHeight: number;
  webkitDecodedFrameCount?: number;
  getVideoPlaybackQuality?: () => { totalVideoFrames: number };
};
export function videoMissing(v: VideoCounters): boolean | null {
  if (!v.videoWidth || !v.videoHeight) return true;
  if (typeof v.webkitDecodedFrameCount === "number") return v.webkitDecodedFrameCount === 0;
  const quality = v.getVideoPlaybackQuality?.();
  return quality ? quality.totalVideoFrames === 0 : null;
}
