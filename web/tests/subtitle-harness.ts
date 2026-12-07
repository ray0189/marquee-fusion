import { Logger, LogLevel } from "movi-player/player";

export function enableSubtitleDiagnostics() {
  const logs: string[] = [];
  (globalThis as unknown as { __movilog: object }).__movilog = {
    debug: (...values: unknown[]) => { const text = values.join(" "); if (/subtitle|pgs/i.test(text)) logs.push(text); },
    info: () => undefined, warn: () => undefined, error: () => undefined,
  };
  Logger.setLevel(LogLevel.DEBUG);
  return logs;
}
