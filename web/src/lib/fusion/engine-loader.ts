/** Cache code loading; upstream caches the shared WASM module independently. */
let code: Promise<typeof import("movi-player/player")> | null = null;
export function loadMoviEngine() {
  return code ??= import("movi-player/player").catch(error => { code = null; throw error; });
}

/** Overlap engine download/compilation with link preparation. Creates no player, decoder,
 * audio context or transport; the eventual session uses upstream's same shared WASM module.
 */
export async function warmMoviEngine() {
  const engine = await loadMoviEngine();
  await engine.loadWasmModule();
}
