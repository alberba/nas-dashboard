import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";
/** With a database most files create and migrate their own copy of it. */
const database = Boolean(process.env.DATABASE_URL);
export default defineConfig({
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  test: {
    include: ["tests/**/*.test.ts"],
    // A busy machine makes those files slow, not wrong.
    ...(database
      ? {
          testTimeout: 30_000,
          hookTimeout: 60_000,
          maxWorkers: 4,
          // The concurrent tests of the worker mostly wait.
          maxConcurrency: 10,
        }
      : {}),
  },
});
