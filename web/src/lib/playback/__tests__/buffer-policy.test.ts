import { describe, expect, it } from "vitest";
import { readCacheMB } from "../../fusion/buffer-policy";

describe("transport cache budgets", () => {
  it("recognizes iPad desktop mode without reducing Mac desktop buffers", () => {
    expect(readCacheMB("auto", { userAgent: "Macintosh", maxTouchPoints: 5 })).toBe(24);
    expect(readCacheMB("auto", { userAgent: "Macintosh", maxTouchPoints: 0 })).toBe(40);
  });
  it("keeps every mobile preference within a bounded cache", () => {
    for (const userAgent of ["iPhone", "iPad", "Android"]) {
      expect(readCacheMB("data-saver", { userAgent, maxTouchPoints: 5 })).toBe(16);
      expect(readCacheMB("long", { userAgent, maxTouchPoints: 5 })).toBe(32);
    }
    expect(readCacheMB("long", { userAgent: "Windows", maxTouchPoints: 0 })).toBe(64);
  });
});
