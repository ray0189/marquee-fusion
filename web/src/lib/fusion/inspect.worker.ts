/// <reference lib="webworker" />
import { expose } from "comlink";
import { inspectNativeVideo } from "./inspect-core";

/** Mediabunny inspection off the main thread (UI and playback keep their frames). */
const api = { inspectNativeVideo };
export type InspectApi = typeof api;
expose(api);
