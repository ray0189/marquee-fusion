import { wrap, type Remote } from "comlink";
import type { InspectApi } from "./inspect.worker";
import type { NativeVideoInfo } from "./native-start";
import { inspectNativeVideo } from "./inspect-core";

let remote: Remote<InspectApi> | null = null;
let broken = false;
function worker(): Remote<InspectApi> | null {
  if (broken || typeof Worker === "undefined") return null;
  try {
    remote ??= wrap<InspectApi>(new Worker(new URL("./inspect.worker.ts", import.meta.url), { type: "module" }));
    return remote;
  } catch { broken = true; return null; }
}

/** Header inspection in a Comlink worker when available, else on this thread. A worker that
 * fails to start (CSP, old browser) is not retried; the same probe runs here instead. */
export async function inspect(url: string, fileSize: number): Promise<NativeVideoInfo | null> {
  const w = worker();
  if (w) {
    try { return await w.inspectNativeVideo(url, fileSize); }
    catch (error) { if (/Worker|import|module|DataCloneError/i.test(String(error))) broken = true; else throw error; }
  }
  return inspectNativeVideo(url, fileSize);
}
