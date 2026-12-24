/**
 * Runs the Playwright suite in groups at the same time, each with its own
 * server, port and database: `pnpm test:e2e:parallel [groups]`. It needs
 * `pnpm build` and a local DATABASE_URL. The full output of each group stays in
 * `test-results/`.
 */
import { spawn } from "node:child_process";
import { createWriteStream, mkdirSync } from "node:fs";
import { localEnv, temporaryDatabase } from "./local-database";

const groups = Number(process.argv[2] ?? 3);
if (!Number.isInteger(groups) || groups < 1 || groups > 8)
  throw new Error("El número de grupos va de 1 a 8");
const FIRST_PORT = 3101;
mkdirSync("test-results", { recursive: true });

async function run(group: number): Promise<boolean> {
  const database = await temporaryDatabase("hub_e2e");
  const log = `test-results/group-${group}.log`;
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        "pnpm",
        ["exec", "playwright", "test", `--shard=${group}/${groups}`],
        {
          env: {
            ...process.env,
            ...localEnv,
            DATABASE_URL: database.url,
            E2E_PORT: String(FIRST_PORT + group - 1),
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const file = createWriteStream(log);
      child.stdout.pipe(file, { end: false });
      child.stderr.pipe(file, { end: false });
      child.on("error", reject);
      child.on("close", (status) => file.end(() => resolve(status)));
    });
    console.log(`Grupo ${group}: ${code === 0 ? "correcto" : "FALLA"} · ${log}`);
    return code === 0;
  } finally {
    await database.drop();
  }
}

const results = await Promise.all(
  Array.from({ length: groups }, (_, index) => run(index + 1)),
);
process.exitCode = results.every(Boolean) ? 0 : 1;
