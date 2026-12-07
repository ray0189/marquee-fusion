import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { videoMissing } from "../../fusion/video-presence";
import { nativeVideoConfirmed } from "../../fusion/native-start";
import { classify } from "../classify";
import { planFor } from "../recovery";

describe("iOS black screen: native picture check", () => {
  it("flags a clock that advances with no decoded picture", () => {
    expect(videoMissing({ videoWidth: 0, videoHeight: 0 })).toBe(true);
    expect(videoMissing({ videoWidth: 3840, videoHeight: 2160, webkitDecodedFrameCount: 0 })).toBe(true);
    expect(videoMissing({ videoWidth: 3840, videoHeight: 2160, webkitDecodedFrameCount: 96 })).toBe(false);
    expect(videoMissing({ videoWidth: 3840, videoHeight: 2160, getVideoPlaybackQuality: () => ({ totalVideoFrames: 0 }) })).toBe(true);
    expect(videoMissing({ videoWidth: 3840, videoHeight: 2160 })).toBe(null);
  });
  it("recovers only by changing decoder for the same file", () => {
    expect(classify({ kind: "no_video" })).toMatchObject({ cls: "no_video", act: true });
    expect(planFor("no_video")).toEqual(["engine"]);
  });
});

describe("iOS black screen: real sample-entry codec", () => {
  // Node modules via a computed specifier: the app tsconfig has no Node types (browser build).
  type Req = { headers: { range?: string } };
  type Res = { writeHead(status: number, headers: Record<string, string | number>): void; end(body: Uint8Array): void };
  type Server = { listen(port: number, host: string, cb: () => void): void; address(): { port: number }; close(): void };
  let server: Server; let url = "";
  beforeAll(async () => {
    const node = (name: string) => import(/* @vite-ignore */ `node:${name}`);
    const { createServer } = await node("http") as { createServer(h: (req: Req, res: Res) => void): Server };
    const { readFileSync } = await node("fs") as { readFileSync(u: URL): Uint8Array };
    const bytes = readFileSync(new URL("../../../../tests/fixtures/720p.mp4", import.meta.url));
    server = createServer((req, res) => {
      const m = /bytes=(\d+)-(\d*)/.exec(req.headers.range ?? "");
      const start = m ? +m[1] : 0, end = m && m[2] ? +m[2] : bytes.length - 1;
      res.writeHead(m ? 206 : 200, { "Content-Length": end - start + 1, "Accept-Ranges": "bytes",
        "Content-Range": `bytes ${start}-${end}/${bytes.length}`, "Content-Type": "video/mp4" });
      res.end(bytes.subarray(start, end + 1));
    });
    await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
    url = `http://127.0.0.1:${server.address().port}/movie.mp4`;
  });
  afterAll(() => server.close());
  it("asks Safari about the file's actual codec string, not the release name", async () => {
    const asked: string[] = [];
    expect(await nativeVideoConfirmed(url, mime => (asked.push(mime), "probably"))).toBe(true);
    expect(asked[0]).toMatch(/^video\/mp4; codecs="avc1\.[0-9a-f]{6}"$/i);
    expect(await nativeVideoConfirmed(url, () => "")).toBe(false);
  });
  it("is unknown (keeps the hint decision) when the header can't be read", async () => {
    expect(await nativeVideoConfirmed("http://127.0.0.1:9/none.mp4", () => "probably", undefined, 500)).toBe(null);
  });
});
