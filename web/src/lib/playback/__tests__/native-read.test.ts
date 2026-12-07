import { describe, expect, it } from "vitest";
import { readRange } from "../../fusion/source";
const ok = (n: number) => new Uint8Array(n).buffer;
describe("native lane range reads", () => {
  it("retries Movi's retriable window miss, then fetches the exact span", async () => {
    let calls = 0;
    const transport = { read: async (_o: number, n: number) => { if (calls++ < 1) throw new Error("Incomplete read at 5: 0/4 bytes buffered"); return ok(n); } };
    expect((await readRange(transport, "u", 0, 4)).byteLength).toBe(4);
    const asked: string[] = [];
    const never = { read: async () => { throw new Error("Incomplete read at 0"); } };
    const fetcher = (async (_u: string, init: RequestInit) => { asked.push(new Headers(init.headers).get("Range")!); return new Response(ok(4), { status: 206 }); }) as typeof fetch;
    expect((await readRange(never, "u", 10, 14, fetcher)).byteLength).toBe(4);
    expect(asked).toEqual(["bytes=10-13"]);
  });
  it("does not hide real errors or accept a non-ranged answer", async () => {
    await expect(readRange({ read: async () => { throw new Error("Video not found."); } }, "u", 0, 4)).rejects.toThrow("Video not found");
    const full = (async () => new Response(ok(99), { status: 200 })) as unknown as typeof fetch;
    await expect(readRange({ read: async () => { throw new Error("Incomplete read"); } }, "u", 0, 4, full)).rejects.toThrow("Incomplete media range");
  });
});
