import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";
import { baseURL, serverEnv } from "./environment";

export default defineConfig({
  testDir: ".",
  testMatch: "*.browser.ts",
  workers: 1,
  use: { baseURL, browserName: "chromium", locale: "en-US", serviceWorkers: "block", trace: "retain-on-failure" },
  webServer: {
    command: `env -i PATH="$PATH" ${serverEnv} bun --no-env-file server/index.ts`,
    cwd: resolve(import.meta.dirname, ".."),
    url: `${baseURL}/health/ready`,
    timeout: 60_000,
  },
});
