/**
 * Captures the running demo at phone, tablet and desktop widths:
 * `bun run shots [--views summary,resources] [--only "<selector>"] [--out dir]`.
 * It fails when a page throws or scrolls sideways.
 */
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { views } from "../../src/components/views/routes";
import { account, demoOrigin } from "./account";

const WIDTHS = [1440, 1000, 390];
/** Limit of the wait for the images of one page. */
const IMAGES_MS = 5_000;
const { values } = parseArgs({
  options: {
    views: { type: "string", default: views.join(",") },
    only: { type: "string" },
    out: { type: "string", default: "test-results/shots" },
  },
});
const chosen = values.views.split(",");
const unknown = chosen.filter((view) => !(views as readonly string[]).includes(view));
if (unknown.length)
  throw new Error(`Vistas desconocidas: ${unknown.join(", ")}. Hay: ${views.join(", ")}`);
mkdirSync(values.out, { recursive: true });

const browser = await chromium.launch();
const problems: string[] = [];
try {
  const signIn = await browser.newContext();
  const response = await signIn.request.post(
    `${demoOrigin}/api/auth/sign-in/email`,
    {
      headers: { Origin: demoOrigin },
      data: { email: account.email, password: account.password },
    },
  );
  if (!response.ok()) throw new Error(`No se pudo entrar: ${response.status()}`);
  const storageState = await signIn.storageState();
  await Promise.all(
    WIDTHS.map(async (width) => {
      const context = await browser.newContext({
        storageState,
        viewport: { width, height: 900 },
        reducedMotion: "reduce",
      });
      const page = await context.newPage();
      let view = "";
      page.on("pageerror", (error) =>
        problems.push(`${view} ${width}px: ${error.message}`),
      );
      for (view of chosen) {
        await page.goto(`${demoOrigin}/?view=${view}`);
        await page.locator(`[data-view="${view}"][data-host]`).waitFor();
        if (view === "summary")
          await page.locator('[data-home="ready"]').waitFor();
        if (view === "jellyfin") {
          await page.locator('[data-jellyfin="ready"]').waitFor();
          await page.locator("[data-addition]").first().waitFor();
        }
        // Late reads and the first layout of the charts.
        await page.waitForTimeout(700);
        // The capture is of the whole page, so the lazy images load too.
        const loaded = await page.evaluate(
          (limit) =>
            Promise.race([
              Promise.all(
                [...document.images].map((image) => {
                  image.loading = "eager";
                  return image.decode().catch(() => {});
                }),
              ).then(() => true),
              new Promise<boolean>((resolve) =>
                setTimeout(() => resolve(false), limit),
              ),
            ]),
          IMAGES_MS,
        );
        if (!loaded) console.warn(`${view} ${width}px: faltan imágenes`);
        const path = join(values.out, `${view}-${width}.png`);
        if (values.only) await page.locator(values.only).first().screenshot({ path });
        else await page.screenshot({ path, fullPage: true });
        const extra = await page.evaluate(
          () => document.documentElement.scrollWidth - window.innerWidth,
        );
        if (extra > 0) problems.push(`${view} ${width}px: se desborda ${extra}px`);
      }
      await context.close();
    }),
  );
} finally {
  await browser.close();
}
console.log(`${chosen.length * WIDTHS.length} capturas en ${values.out}`);
for (const problem of problems) console.error(problem);
if (problems.length) process.exitCode = 1;
