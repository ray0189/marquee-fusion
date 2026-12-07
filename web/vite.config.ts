import { resolve } from "node:path";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

process.env.VITE_APP_NAME ||= "Marquee";
export default defineConfig({
  plugins: [react()],
  resolve: { alias: [{ find: /^rvfc-polyfill$/, replacement: resolve(__dirname, "src/lib/fusion/rvfc-shim.ts") },{ find: /^@marquee\/fusion\/(.*)$/, replacement: resolve(__dirname, "src/lib/fusion") + "/$1" }], dedupe: ["mediabunny"] },
  optimizeDeps: { exclude: ["jassub"], include: ["jassub > throughput", "jassub > abslink", "jassub > abslink/w3c", "jassub > lfa-ponyfill"] },
  server: { port: 5173, headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless" }, proxy: { "/api": { target: process.env.API_URL ?? "http://localhost:8100", changeOrigin: false } } },
  worker: { format: "es" },
  preview: { headers: { "Cross-Origin-Opener-Policy": "same-origin", "Cross-Origin-Embedder-Policy": "credentialless" } },
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
});
