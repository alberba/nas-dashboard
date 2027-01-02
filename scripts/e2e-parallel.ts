/**
 * Runs the Playwright suite in groups at the same time, each with its own
 * server, port and database: `bun run test:e2e:parallel [groups] [shard/total]`.
 * It needs `bun run build` and a local DATABASE_URL. The full output of each group
 * stays in `test-results/`. Files are shared out by the times in
 * `tests/e2e/durations.json`, which `--record` renews; a stale time only makes
 * the groups uneven. CI gives each of its machines one shard.
 */
import { spawn } from "node:child_process";
import {
  createWriteStream,
  mkdirSync,
  readdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { createServer, type AddressInfo } from "node:net";
import type { JSONReport, JSONReportSuite } from "@playwright/test/reporter";
import { localEnv, temporaryDatabase } from "./local-database";

const record = process.argv.includes("--record");
const [groupsArgument = "3", shardArgument = "1/1"] = process.argv
  .slice(2)
  .filter((argument) => argument !== "--record");
const groups = Number(groupsArgument);
if (!Number.isInteger(groups) || groups < 1 || groups > 8)
  throw new Error("El número de grupos va de 1 a 8");
const [shard, shards] = shardArgument.split("/").map(Number);
if (!Number.isInteger(shard) || !(shard >= 1 && shard <= shards))
  throw new Error("La parte se escribe como 1/4");
const SPECS = "tests/e2e";
const DURATIONS = "tests/e2e/durations.json";
mkdirSync("test-results", { recursive: true });

/** Milliseconds each file took when they were last recorded. */
function readDurations(): Record<string, number> {
  try {
    return JSON.parse(readFileSync(DURATIONS, "utf8"));
  } catch {
    return {};
  }
}

/**
 * Longest file first, always to the group with the least work. Every shard
 * computes the same split and takes its own groups.
 */
function shareOut(): string[][] {
  const known = readDurations();
  const files = readdirSync(SPECS)
    .filter((file) => file.endsWith(".spec.ts"))
    // A file never timed counts one second per kilobyte.
    .map((file) => ({ file, ms: known[file] ?? statSync(`${SPECS}/${file}`).size }))
    .sort((a, b) => b.ms - a.ms);
  const shares = Array.from({ length: groups * shards }, () => ({
    files: [] as string[],
    ms: 0,
  }));
  for (const { file, ms } of files) {
    const least = shares.reduce((a, b) => (b.ms < a.ms ? b : a));
    least.files.push(`/${SPECS}/${file}`);
    least.ms += ms;
  }
  return shares
    .filter((share, index) => index % shards === shard - 1 && share.files.length)
    .map((share) => share.files);
}

/** Any free port: another checkout may be running its own suite. */
const freePort = () =>
  new Promise<number>((resolve, reject) => {
    const probe = createServer();
    probe.on("error", reject);
    probe.listen(0, () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => resolve(port));
    });
  });

const suiteDuration = (suite: JSONReportSuite): number =>
  suite.specs
    .flatMap((spec) => spec.tests.flatMap((test) => test.results))
    .reduce((sum, result) => sum + result.duration, 0) +
  (suite.suites ?? []).reduce((sum, child) => sum + suiteDuration(child), 0);

async function run(files: string[], group: number): Promise<boolean> {
  const database = await temporaryDatabase("hub_e2e");
  const port = await freePort();
  const log = `test-results/group-${group}.log`;
  const started = Date.now();
  const report = `test-results/group-${group}.json`;
  try {
    const code = await new Promise<number | null>((resolve, reject) => {
      const child = spawn(
        "bun",
        ["x", "playwright", "test", "--reporter=list,json", ...files],
        {
          env: {
            ...process.env,
            ...localEnv,
            DATABASE_URL: database.url,
            PLAYWRIGHT_JSON_OUTPUT_FILE: report,
            E2E_PORT: String(port),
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
    const seconds = Math.round((Date.now() - started) / 1000);
    const names = files.map((file) => file.split("/").at(-1)).join(", ");
    console.log(
      `Grupo ${group}: ${code === 0 ? "correcto" : "FALLA"} · ${seconds} s · ${names} · ${log}`,
    );
    if (code !== 0) {
      console.log(readFileSync(log, "utf8"));
      return false;
    }
    const { suites } = JSON.parse(readFileSync(report, "utf8")) as JSONReport;
    for (const suite of suites) durations[suite.file] = suiteDuration(suite);
    return true;
  } finally {
    await database.drop();
  }
}

const durations = readDurations();
const results = await Promise.all(
  shareOut().map((files, index) => run(files, index + 1)),
);
if (record)
  writeFileSync(
    DURATIONS,
    `${JSON.stringify(durations, Object.keys(durations).sort(), 2)}\n`,
  );
process.exitCode = results.every(Boolean) ? 0 : 1;
