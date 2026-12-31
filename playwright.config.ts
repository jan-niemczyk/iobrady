import { defineConfig } from "@playwright/test";

const GLOBAL_STATE = /(modules|inquiries|correspondence|totp|seat-proxy|deputy-seat|terms|vote-lifecycle|vote-derive|vote-blocks|block-view|acceptance|weighted-votes)\.spec\.ts$/;

export default defineConfig({
  testDir: "./tests/e2e",
  timeout: 30_000,
  use: {
    baseURL: process.env.E2E_BASE_URL ?? "http://localhost:3000",
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  // Testy przełączające moduły całej instalacji (docs/MODULY.md) biegną po pozostałych, pojedynczo.
  projects: [
    { name: "main", testIgnore: GLOBAL_STATE },
    { name: "global-state", testMatch: GLOBAL_STATE, dependencies: ["main"], workers: 1 },
  ],
  webServer: process.env.E2E_BASE_URL ? undefined : {
    command: "npm run start",
    url: "http://localhost:3000",
    reuseExistingServer: true,
    timeout: 60_000,
  },
});
