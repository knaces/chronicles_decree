// E2E supervisor (ui-foundation.md Phase 0): builds the Go binary once, starts
// one server per worker on a fixed loopback port with its own fresh data dir,
// waits for every healthz, then stays alive until Playwright stops it.
//
// Plain Node ESM on purpose: it is the `webServer` command body and must not
// depend on the TS fixture modules.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WORKERS = Number(process.env.E2E_WORKERS ?? 2);
const PORT_BASE = Number(process.env.E2E_PORT_BASE ?? 4930);
const RUN_ID = process.env.E2E_RUN_ID ?? String(process.pid);
const HEALTH_TIMEOUT_MS = 120_000;
const GO_BIN_DIR = "C:\\Program Files\\Go\\bin";

const workersDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(dirname(dirname(workersDir)));
const webuiDir = join(repoRoot, "webui");
const serveDir = join(webuiDir, ".serve");
const serverDir = join(repoRoot, "server");

function fail(message) {
  console.error(`[e2e] ${message}`);
  process.exit(1);
}

function log(i, line) {
  console.log(`[e2e:w${i}] ${line}`);
}

if (!existsSync(join(serveDir, "react", "index.html"))) {
  fail(
    `missing ${join(serveDir, "react", "index.html")}; run \`npm run build:react\` ` +
      "then `npm run serve:assemble` (the webServer command already runs the latter)",
  );
}

// --- one build -------------------------------------------------------------

const binDir = join(tmpdir(), `chronicles-e2e-${RUN_ID}`);
const binPath = join(binDir, winBinaryName());
mkdirSync(binDir, { recursive: true });

function winBinaryName() {
  return process.platform === "win32" ? "chronicles-e2e.exe" : "chronicles-e2e";
}

const goEnv = { ...process.env };
if (process.platform === "win32") {
  goEnv.Path = [GO_BIN_DIR, goEnv.Path].filter(Boolean).join(";");
}

const build = spawnSync(goExecutable(), ["build", "-o", binPath, "./src"], {
  cwd: serverDir,
  env: goEnv,
  stdio: "inherit",
  windowsHide: true,
});
if (build.error) fail(`go build failed to start: ${build.error.message}`);
if (build.status !== 0) fail(`go build exited with status ${build.status}`);

function goExecutable() {
  if (process.platform !== "win32") return "go";
  const exe = join(GO_BIN_DIR, "go.exe");
  return existsSync(exe) ? exe : "go";
}

// --- per-worker server -----------------------------------------------------

const children = new Set();

function dataDirFor(index) {
  return join(tmpdir(), "chronicles-e2e", RUN_ID, `w${index}`, "data");
}

function startWorker(index) {
  const dataDir = dataDirFor(index);
  const port = PORT_BASE + index;
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(join(dataDir, "defaults", "configs"), { recursive: true });
  // Strict deployment override: parallel servers must not bind companion 8099.
  writeFileSync(
    join(dataDir, "defaults", "configs", "app.json"),
    `${JSON.stringify({ app: { companion: { autolaunch: false } } }, null, 2)}\n`,
  );

  const args = [
    "-listen",
    `127.0.0.1:${port}`,
    "-data",
    dataDir,
    "-webui-root",
    serveDir,
    "-universe-root",
    join(repoRoot, "defaults", "universe"),
    "-character-root",
    join(repoRoot, "defaults", "character"),
    "-defaults",
    join(repoRoot, "defaults"),
  ];
  const child = spawn(binPath, args, {
    cwd: repoRoot,
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(child);
  child.on("exit", (code, signal) => {
    children.delete(child);
    console.error(`[e2e:w${index}] server exited (code=${code ?? "null"} signal=${signal ?? "none"})`);
    if (started) process.exit(1);
    startupFailed = true;
  });

  for (const stream of [child.stdout, child.stderr]) {
    let pending = "";
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      pending += chunk;
      let newline;
      while ((newline = pending.indexOf("\n")) >= 0) {
        log(index, pending.slice(0, newline));
        pending = pending.slice(newline + 1);
      }
    });
    stream.on("end", () => {
      if (pending.length > 0) log(index, pending);
    });
  }

  return { index, port, dataDir, child };
}

let started = false;
let startupFailed = false;

async function waitForHealth(worker) {
  const url = `http://127.0.0.1:${worker.port}/healthz`;
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    if (startupFailed) {
      throw new Error(`w${worker.index} exited before becoming healthy`);
    }
    try {
      const res = await fetch(url);
      if (res.status === 200) return;
    } catch {
      // not listening yet
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`w${worker.index} healthz timed out after ${HEALTH_TIMEOUT_MS}ms`);
}

const workers = [];
for (let index = 0; index < WORKERS; index += 1) {
  workers.push(startWorker(index));
}

try {
  await Promise.all(workers.map((worker) => waitForHealth(worker)));
} catch (err) {
  console.error(`[e2e] ${err.message}`);
  shutdown();
  process.exit(1);
}

started = true;
for (const worker of workers) {
  console.log(
    `[e2e] w${worker.index} ready port=${worker.port} data=${worker.dataDir} ` +
      `binary=${binPath} staticRoot=${serveDir}`,
  );
}

function shutdown() {
  for (const child of children) {
    child.kill();
  }
  children.clear();
}

for (const signal of ["SIGINT", "SIGTERM", "SIGBREAK"]) {
  process.on(signal, () => {
    shutdown();
    process.exit(0);
  });
}
process.on("exit", shutdown);
