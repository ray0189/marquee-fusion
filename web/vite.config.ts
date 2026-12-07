import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

process.env.VITE_APP_NAME ||= "Marquee";
export default defineConfig({
  plugins: [react()],
  resolve: { dedupe: ["mediabunny"] },
  server: { port: 5173, proxy: { "/api": { target: process.env.API_URL ?? "http://localhost:8100", changeOrigin: false } } },
  worker: { format: "es" },
  build: { sourcemap: false, chunkSizeWarningLimit: 900 },
});
