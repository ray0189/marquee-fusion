import { defineConfig } from "@playwright/test";
export default defineConfig({
  testDir: "./tests", timeout: 90_000, workers: 1,
  use: { channel: "chromium", baseURL: "http://127.0.0.1:5173", launchOptions: { executablePath: process.env.PW_EXECUTABLE_PATH, args: ["--autoplay-policy=no-user-gesture-required"] } },
  webServer: { command: "npm run dev -- --host 127.0.0.1", url: "http://127.0.0.1:5173", reuseExistingServer: !process.env.CI },
});
