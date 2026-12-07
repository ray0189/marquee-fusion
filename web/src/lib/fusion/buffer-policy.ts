import type { BufferingStrategy } from "./preferences";

/** Transport cache only; decoder frames, WASM and GPU allocations are additional. */
export function readCacheMB(strategy: BufferingStrategy, device: { userAgent: string; maxTouchPoints: number }) {
  // iPadOS can use a desktop Macintosh user agent.
  const mobile = /iPhone|iPad|iPod|Android/i.test(device.userAgent) ||
    (/Macintosh/i.test(device.userAgent) && device.maxTouchPoints > 1);
  if (mobile) return strategy === "data-saver" ? 16 : strategy === "long" ? 32 : 24;
  return strategy === "data-saver" ? 24 : strategy === "long" ? 64 : 40;
}
