import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";
import { origin, port } from "./tests/e2e/origin";
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
/** `bun run test:e2e:parallel` sets it to run several servers at once. */
const ownPort = process.env.E2E_PORT !== undefined;
export default defineConfig({
  testDir: "tests/e2e",
  outputDir: ownPort ? `test-results/e2e-${port}` : "test-results",
  workers: 1,
  fullyParallel: false,
  // Only a crashed browser or worker is retried; a failed assertion never is.
  retries: [
    {
      count: 2,
      condition: /Target crashed|worker process exited unexpectedly/,
    },
  ],
  use: {
    baseURL: origin,
    // The trace keeps the DOM of every step; the film strip only slows the tests.
    trace: { mode: "retain-on-failure", screenshots: false },
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "bun run start",
    url: `${origin}/api/setup`,
    reuseExistingServer: !process.env.CI && !ownPort,
    env: {
      // Turns the section on; nothing listens there, the tests answer for it.
      JELLYFIN_URL: "http://127.0.0.1:9",
      JELLYFIN_API_KEY: "ci-only-jellyfin-key",
      ...(ownPort
        ? {
            PORT: String(port),
            BETTER_AUTH_URL: origin,
            TRUSTED_ORIGINS: origin,
          }
        : {}),
    },
  },
});
