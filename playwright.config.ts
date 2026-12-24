import { defineConfig, devices } from "@playwright/test";
import { existsSync } from "node:fs";
import { origin, port } from "./tests/e2e/origin";
if (existsSync(".env.local")) process.loadEnvFile(".env.local");
/** `pnpm test:e2e:parallel` sets it to run several servers at once. */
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
  use: { baseURL: origin, trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  webServer: {
    command: "pnpm start",
    url: `${origin}/api/setup`,
    reuseExistingServer: !process.env.CI && !ownPort,
    ...(ownPort
      ? {
          env: {
            PORT: String(port),
            BETTER_AUTH_URL: origin,
            TRUSTED_ORIGINS: origin,
          },
        }
      : {}),
  },
});
