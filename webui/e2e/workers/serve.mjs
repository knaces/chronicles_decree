// E2E supervisor (ui-foundation.md Phase 0): builds the Go binary once, starts
// one server per worker on a fixed loopback port with its own per-worker copy
// of the selected committed dbtool fixture (ui-cutover.md 7.2), waits for
// every healthz, then stays alive until Playwright stops it.
//
// Plain Node ESM on purpose: it is the `webServer` command body and must not
// depend on the TS fixture modules.
import { spawn, spawnSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const WORKERS = Number(process.env.E2E_WORKERS ?? 2);
const PORT_BASE = Number(process.env.E2E_PORT_BASE ?? 4930);
const RUN_ID = process.env.E2E_RUN_ID ?? String(process.pid);
const FIXTURE = (process.env.E2E_FIXTURE ?? "base").trim() || "base";
const MOCK_PORT = Number(process.env.E2E_MOCK_PORT ?? 4932);
const HEALTH_TIMEOUT_MS = 120_000;
const GO_BIN_DIR = "C:\\Program Files\\Go\\bin";

const workersDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = dirname(dirname(dirname(workersDir)));
const webuiDir = join(repoRoot, "webui");
const serveDir = join(webuiDir, ".serve");
const serverDir = join(repoRoot, "server");
const fixturesDir = join(webuiDir, "e2e", "fixtures");
const fixtureDir = join(fixturesDir, FIXTURE);
const themeBSource = join(fixturesDir, "theme-b");
const mockProviderPath = join(webuiDir, "scripts", "e2e", "mock-provider.mjs");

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
if (!existsSync(join(fixtureDir, "App_Core.db")) || !existsSync(join(fixtureDir, "manifest.json"))) {
  fail(
    `missing fixture ${fixtureDir}; run \`npm run e2e:fixtures\` to build the committed backups`,
  );
}
if (!existsSync(join(themeBSource, "index.html"))) {
  fail(`missing synthetic theme fixture ${join(themeBSource, "index.html")}`);
}

// Mount the synthetic metadata-less theme beside the assembled UI builds
// (ui-cutover.md 7.2): direct /theme-b/ access and /uis listing.
rmSync(join(serveDir, "theme-b"), { recursive: true, force: true });
cpSync(themeBSource, join(serveDir, "theme-b"), { recursive: true });
console.log(`serve:assemble: theme-b -> .serve/theme-b (fixture)`);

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

// --- mock provider ---------------------------------------------------------

const children = new Set();
let mockChild = null;

async function healthOk(url) {
  try {
    const res = await fetch(url);
    return res.status === 200;
  } catch {
    return false;
  }
}

async function startMockProvider() {
  const healthUrl = `http://127.0.0.1:${MOCK_PORT}/healthz`;
  if (await healthOk(healthUrl)) return;
  mockChild = spawn(process.execPath, [mockProviderPath], {
    cwd: webuiDir,
    env: { ...process.env, E2E_MOCK_PORT: String(MOCK_PORT) },
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
  });
  children.add(mockChild);
  mockChild.on("exit", (code, signal) => {
    children.delete(mockChild);
    mockChild = null;
    console.error(`[e2e:mock] provider exited (code=${code ?? "null"} signal=${signal ?? "none"})`);
    if (started) process.exit(1);
    startupFailed = true;
  });
  for (const stream of [mockChild.stdout, mockChild.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      for (const line of String(chunk).split(/\r?\n/)) {
        if (!line) continue;
        console.log(line.startsWith("[e2e:mock]") ? line : `[e2e:mock] ${line}`);
      }
    });
  }
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (startupFailed) throw new Error(`mock provider exited before healthz`);
    if (await healthOk(healthUrl)) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`mock provider healthz timed out on ${MOCK_PORT}`);
}

// --- per-worker server -----------------------------------------------------

function dataDirFor(index) {
  return join(tmpdir(), "chronicles-e2e", RUN_ID, `w${index}`, "data");
}

function copyFixtureInto(dataDir) {
  rmSync(dataDir, { recursive: true, force: true });
  mkdirSync(dataDir, { recursive: true });
  const manifestPath = join(fixtureDir, "manifest.json");
  cpSync(fixtureDir, dataDir, {
    recursive: true,
    filter: (source) => source !== manifestPath,
  });
  mkdirSync(join(dataDir, "defaults", "configs"), { recursive: true });
  // Strict deployment override: parallel servers must not bind companion 8099.
  writeFileSync(
    join(dataDir, "defaults", "configs", "app.json"),
    `${JSON.stringify({ app: { companion: { autolaunch: false } } }, null, 2)}\n`,
  );
}

function startWorker(index) {
  const dataDir = dataDirFor(index);
  const port = PORT_BASE + index;
  copyFixtureInto(dataDir);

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

try {
  await startMockProvider();
} catch (err) {
  console.error(`[e2e] ${err.message}`);
  shutdown();
  process.exit(1);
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
      `fixture=${FIXTURE} binary=${binPath} staticRoot=${serveDir} mock=${MOCK_PORT}`,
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
