/**
 * Runs the Playwright suite in groups at the same time, each with its own
 * server, port and database: `bun run test:e2e:parallel [groups] [shard/total]`.
 * It needs `bun run build` and a local DATABASE_URL. The full output of each group
 * stays in `test-results/`. Files are shared out by the times in
 * `tests/e2e/durations.json`, which `--record` renews; a stale time only makes
 * the groups uneven. A long file in `parallel` mode, whose tests do not depend on
 * each other, is split in two. CI gives each of its machines one shard.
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

/** Files for one Playwright command, or one part of a single file. */
type Unit = { file: string; ms: number; part?: string };

/** Halves a file longer than this; starting a server costs a few seconds. */
const SPLIT_MS = 14_000;

function units(file: string, ms: number): Unit[] {
  const splittable = readFileSync(`${SPECS}/${file}`, "utf8").includes(
    'configure({ mode: "parallel" })',
  );
  if (!splittable || ms <= SPLIT_MS || groups * shards === 1)
    return [{ file, ms }];
  return ["1/2", "2/2"].map((part) => ({ file, ms: ms / 2, part }));
}

/**
 * Longest file first, always to the group with the least work. Every shard
 * computes the same split and takes its own groups.
 */
function shareOut(): Unit[][] {
  const known = readDurations();
  const pending = readdirSync(SPECS)
    .filter((file) => file.endsWith(".spec.ts"))
    // A file never timed counts one second per kilobyte.
    .flatMap((file) =>
      units(file, known[file] ?? statSync(`${SPECS}/${file}`).size),
    )
    .sort((a, b) => b.ms - a.ms);
  const shares = Array.from({ length: groups * shards }, () => ({
    units: [] as Unit[],
    ms: 0,
  }));
  for (const unit of pending) {
    const least = shares.reduce((a, b) => (b.ms < a.ms ? b : a));
    least.units.push(unit);
    least.ms += unit.ms;
  }
  return shares
    .filter((share, index) => index % shards === shard - 1 && share.units.length)
    .map((share) => share.units);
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

/** One Playwright command; its output goes to the end of `log`. */
function playwright(args: string[], env: NodeJS.ProcessEnv, log: string) {
  return new Promise<number | null>((resolve, reject) => {
    const child = spawn(
      "bun",
      ["x", "playwright", "test", "--reporter=list,json", ...args],
      { env, stdio: ["ignore", "pipe", "pipe"] },
    );
    const file = createWriteStream(log, { flags: "a" });
    child.stdout.pipe(file, { end: false });
    child.stderr.pipe(file, { end: false });
    child.on("error", reject);
    child.on("close", (status) => file.end(() => resolve(status)));
  });
}

async function run(share: Unit[], group: number): Promise<boolean> {
  const database = await temporaryDatabase("hub_e2e");
  const port = await freePort();
  const log = `test-results/group-${group}.log`;
  const report = `test-results/group-${group}.json`;
  const started = Date.now();
  writeFileSync(log, "");
  const path = (unit: Unit) => `/${SPECS}/${unit.file}`;
  const whole = share.filter((unit) => !unit.part).map(path);
  // `--shard` splits everything it is given, so a part has its own command.
  const commands = [
    ...(whole.length ? [whole] : []),
    ...share.flatMap((unit) =>
      unit.part ? [[path(unit), "--fully-parallel", `--shard=${unit.part}`]] : [],
    ),
  ];
  try {
    let passed = true;
    for (const args of commands) {
      const code = await playwright(
        args,
        {
          ...process.env,
          ...localEnv,
          DATABASE_URL: database.url,
          PLAYWRIGHT_JSON_OUTPUT_FILE: report,
          E2E_PORT: String(port),
        },
        log,
      );
      passed = code === 0;
      // The next command would empty the traces of this one.
      if (!passed) break;
      const { suites } = JSON.parse(readFileSync(report, "utf8")) as JSONReport;
      for (const suite of suites)
        measured[suite.file] = (measured[suite.file] ?? 0) + suiteDuration(suite);
    }
    const seconds = Math.round((Date.now() - started) / 1000);
    const names = share.map(({ file, part }) => (part ? `${file} ${part}` : file));
    console.log(
      `Grupo ${group}: ${passed ? "correcto" : "FALLA"} · ${seconds} s · ${names.join(", ")} · ${log}`,
    );
    if (!passed) console.log(readFileSync(log, "utf8"));
    return passed;
  } finally {
    await database.drop();
  }
}

const measured: Record<string, number> = {};
const results = await Promise.all(
  shareOut().map((share, index) => run(share, index + 1)),
);
if (record && results.every(Boolean)) {
  const durations = { ...readDurations(), ...measured };
  writeFileSync(
    DURATIONS,
    `${JSON.stringify(durations, Object.keys(durations).sort(), 2)}\n`,
  );
}
process.exitCode = results.every(Boolean) ? 0 : 1;
