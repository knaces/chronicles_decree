// Builds the committed P6 E2E fixtures (ui-cutover.md 7.2): API-driven seeding
// into a throwaway data dir, version-stamped `dbtool` backup, deterministic
// timestamp/name/key normalization, and a FIXTURE_SHA256 manifest.
//
//	cd webui
//	node e2e/fixtures/build.ts            # rebuild base, bulk, states, cutover
//	node e2e/fixtures/build.ts --check    # verify committed fixtures + hashes
//
// Runs under Node's native TypeScript type-stripping (no enums/namespaces/
// parameter properties; explicit import extensions).
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import {
  FIXTURE_NAMES,
  verifyFixtureHash,
  writeFixtureHash,
} from "./hash.mjs";
import { findTransient } from "./states.ts";
import type { StateRow } from "./states.ts";

const fixturesDir = dirname(fileURLToPath(import.meta.url));
const e2eDir = dirname(fixturesDir);
const webuiDir = dirname(e2eDir);
const repoRoot = dirname(webuiDir);
const serverDir = join(repoRoot, "server");
const mockProviderPath = join(webuiDir, "scripts", "e2e", "mock-provider.mjs");
const serveDir = join(webuiDir, ".serve");
const GO_BIN_DIR = "C:\\Program Files\\Go\\bin";

const MOCK_PORT = 4932;
const MOCK_BASE_URL = `http://127.0.0.1:${MOCK_PORT}/v1`;

// Pinned fixture constants (ui-cutover.md 7.2: byte-stable baselines).
const FIXED_CODE = "7L7";
const FIXED_TOKEN = "2026-01-01T00:00:00.000000001Z";
const FIXED_UNIX = 1767225600; // 2026-01-01T00:00:00Z
const FIXED_MILLIS = FIXED_UNIX * 1000 + 500;
const MANIFEST_CREATED_AT = "2026-01-01T00:00:00Z";
const FIXED_KEY = createHash("sha256")
  .update("chronicles-decree-e2e-fixture-key")
  .digest();
const ISO_RE = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
const INTEGER_TIME_COLUMNS = new Set([
  "created_at",
  "updated_at",
  "edited_at",
  "seeded_at",
  "last_login_at",
  "last_seen_at",
  "refresh_expires_at",
  "expires_at",
  "ts",
]);

interface FixtureContext {
  serverBin: string;
  dbtoolBin: string;
  tmpRoot: string;
}

interface ChatsMeta {
  id: string;
  name: string;
  role: string;
  universe: string;
  turns: number;
}

interface FixtureMeta {
  fixture: string;
  description: string;
  chatId: string;
  chats: ChatsMeta[];
  counts: Record<string, number>;
  ids: Record<string, unknown>;
  states?: Record<string, unknown>;
}

// --- CLI --------------------------------------------------------------------

if (process.argv.includes("--check")) {
  const result = verifyFixtureHash(fixturesDir);
  if (!result.ok) {
    for (const error of result.errors) console.error(`[fixtures] ${error}`);
    process.exit(1);
  }
  console.log(`[fixtures] ok (${result.files} files)`);
  process.exit(0);
}

await main();

async function main(): Promise<void> {
  const started = Date.now();
  const tmpRoot = mkdtempSync(join(tmpdir(), "chronicles-fixtures-"));
  let mockChild: ReturnType<typeof spawn> | null = null;
  try {
    mockChild = await ensureMockProvider();
    const binDir = join(tmpRoot, "bin");
    mkdirSync(binDir, { recursive: true });
    const serverBin = join(binDir, binaryName("chronicles-fixture"));
    const dbtoolBin = join(binDir, binaryName("dbtool"));
    runGo(["build", "-o", serverBin, "./src"]);
    runGo(["build", "-o", dbtoolBin, "./cmd/dbtool"]);
    const ctx: FixtureContext = { serverBin, dbtoolBin, tmpRoot };
    const onlyArg = process.argv.find((arg) => arg.startsWith("--only="));
    const selected = onlyArg ? [onlyArg.slice("--only=".length)] : FIXTURE_NAMES;
    for (const name of selected) {
      const fixtureStarted = Date.now();
      const meta = await buildFixture(name, ctx);
      console.log(
        `[fixtures] ${name}: chat=${meta.chatId} counts=${JSON.stringify(meta.counts)} ` +
          `(${((Date.now() - fixtureStarted) / 1000).toFixed(1)}s)`,
      );
    }
    writeFixtureHash(fixturesDir);
    console.log(
      `[fixtures] wrote FIXTURE_SHA256 (${((Date.now() - started) / 1000).toFixed(1)}s total)`,
    );
  } finally {
    stopChild(mockChild);
    rmSync(tmpRoot, { recursive: true, force: true });
  }
}

// --- Go + binaries ----------------------------------------------------------

function goExecutable(): string {
  if (process.platform !== "win32") return "go";
  const exe = join(GO_BIN_DIR, "go.exe");
  return existsSync(exe) ? exe : "go";
}

function binaryName(base: string): string {
  return process.platform === "win32" ? `${base}.exe` : base;
}

function goEnv(): NodeJS.ProcessEnv {
  const env = { ...process.env };
  if (process.platform === "win32") {
    env.Path = [GO_BIN_DIR, env.Path].filter(Boolean).join(";");
  }
  return env;
}

function runGo(args: string[]): void {
  const result = spawnSync(goExecutable(), args, {
    cwd: serverDir,
    env: goEnv(),
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw new Error(`go ${args.join(" ")} failed to start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`go ${args.join(" ")} exited with ${result.status}`);
}

function runDbtool(dbtoolBin: string, args: string[]): void {
  const result = spawnSync(dbtoolBin, args, {
    cwd: repoRoot,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error) throw new Error(`dbtool failed to start: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`dbtool exited with ${result.status}`);
}

// --- mock provider ----------------------------------------------------------

async function mockHealthy(): Promise<boolean> {
  try {
    const res = await fetch(`http://127.0.0.1:${MOCK_PORT}/healthz`);
    if (!res.ok) return false;
    const body = (await res.json()) as { status?: string };
    return body.status === "ok";
  } catch {
    return false;
  }
}

async function ensureMockProvider(): Promise<ReturnType<typeof spawn> | null> {
  if (await mockHealthy()) return null;
  const env = { ...process.env, E2E_MOCK_PORT: String(MOCK_PORT) };
  const child = spawn(process.execPath, [mockProviderPath], {
    cwd: webuiDir,
    env,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });
  let log = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    log += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    log += chunk;
  });
  const deadline = Date.now() + 10_000;
  while (Date.now() < deadline) {
    if (await mockHealthy()) return child;
    if (child.exitCode !== null) {
      throw new Error(`mock provider exited early (${child.exitCode}): ${log.trim()}`);
    }
    await sleep(100);
  }
  stopChild(child);
  throw new Error(`mock provider did not become healthy on ${MOCK_PORT}: ${log.trim()}`);
}

function stopChild(child: ReturnType<typeof spawn> | null): void {
  if (!child || child.exitCode !== null) return;
  try {
    child.kill();
  } catch {
    // already gone
  }
}

// --- per-fixture server -----------------------------------------------------

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const address = srv.address();
      if (!address || typeof address === "string") {
        srv.close();
        reject(new Error("no loopback port"));
        return;
      }
      const port = address.port;
      srv.close(() => resolve(port));
    });
  });
}

async function waitForHealth(baseUrl: string, timeoutMs = 60_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.status === 200) return;
    } catch {
      // not listening yet
    }
    await sleep(100);
  }
  throw new Error(`${baseUrl}/healthz timed out`);
}

function appJson(disableCompression: boolean): string {
  const app: Record<string, unknown> = {
    companion: { autolaunch: false },
  };
  if (disableCompression) {
    app.compression = { server: { enabled: false } };
  }
  return `${JSON.stringify({ app }, null, 2)}\n`;
}

async function buildFixture(name: string, ctx: FixtureContext): Promise<FixtureMeta> {
  const workDir = join(ctx.tmpRoot, name);
  const dataDir = join(workDir, "data");
  rmSync(workDir, { recursive: true, force: true });
  mkdirSync(join(dataDir, "defaults", "configs"), { recursive: true });
  // Build-time deployment override: keep the background compressor from
  // rewriting seeded turns while the fixture is being built.
  writeFileSync(
    join(dataDir, "defaults", "configs", "app.json"),
    appJson(true),
  );
  const webuiRoot = join(workDir, "webui-root");
  mkdirSync(webuiRoot, { recursive: true });
  const port = await freePort();
  const baseUrl = `http://127.0.0.1:${port}`;

  const child = spawn(
    ctx.serverBin,
    [
      "-listen",
      `127.0.0.1:${port}`,
      "-data",
      dataDir,
      "-webui-root",
      webuiRoot,
      "-universe-root",
      join(repoRoot, "defaults", "universe"),
      "-character-root",
      join(repoRoot, "defaults", "character"),
      "-defaults",
      join(repoRoot, "defaults"),
    ],
    {
      cwd: repoRoot,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let serverLog = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    serverLog += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    serverLog += chunk;
  });
  let meta: FixtureMeta;
  try {
    await waitForHealth(baseUrl);
    meta = await seedFixture(name, baseUrl);
  } catch (err) {
    console.error(serverLog);
    throw err;
  } finally {
    await stopServer(child);
  }

  normalizeDataDir(dataDir);
  // Deployment defaults restored to the committed fixture shape (companion off
  // only; the build-only compression override is not part of the fixture).
  writeFileSync(join(dataDir, "defaults", "configs", "app.json"), appJson(false));

  const outDir = join(fixturesDir, name);
  rmSync(outDir, { recursive: true, force: true });
  runDbtool(ctx.dbtoolBin, ["-data", dataDir, "-out", outDir]);
  const manifestPath = join(outDir, "manifest.json");
  const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as {
    format?: string;
    version?: number;
    created_at?: string;
    files?: string[];
  };
  if (manifest.format !== "chronicles-decree-backup" || manifest.version !== 1) {
    throw new Error(`${name}: unexpected manifest ${JSON.stringify(manifest)}`);
  }
  manifest.created_at = MANIFEST_CREATED_AT;
  writeFileSync(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`, "utf8");
  writeFileSync(
    join(fixturesDir, `${name}.meta.json`),
    `${JSON.stringify(meta, null, 2)}\n`,
    "utf8",
  );
  return meta;
}

function stopServer(child: ReturnType<typeof spawn>): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.killed) {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      try {
        child.kill("SIGKILL");
      } catch {
        // ignore
      }
      resolve();
    }, 5_000);
    child.once("exit", () => {
      clearTimeout(timer);
      resolve();
    });
    try {
      child.kill();
    } catch {
      clearTimeout(timer);
      resolve();
    }
  });
}

// --- HTTP helpers -----------------------------------------------------------

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function api(
  base: string,
  method: string,
  path: string,
  body?: unknown,
  allow: number[] = [200, 201, 202, 204],
): Promise<any> {
  const res = await fetch(`${base}${path}`, {
    method,
    headers: body === undefined ? undefined : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed: any = undefined;
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = text;
    }
  }
  if (!allow.includes(res.status)) {
    throw new Error(`${method} ${path}: HTTP ${res.status} ${text}`);
  }
  return parsed;
}

async function setupProfile(base: string): Promise<void> {
  await api(base, "POST", "/auth/setup", {
    username: "e2e",
    password: "",
    mode: "single",
  });
  await api(base, "PATCH", "/user", { name: "E2E" });
}

async function setupConnection(base: string, maxConcurrency = 0): Promise<{ apiId: number; connectionId: number }> {
  const apiConfig: Record<string, unknown> = {
    endpoint: { mode: "api" },
    auth_scheme: "none",
  };
  if (maxConcurrency > 0) apiConfig.max_concurrency = maxConcurrency;
  const apiRow = await api(base, "POST", "/apis", {
    name: "E2E Mock",
    protocol: "openai",
    connection: MOCK_BASE_URL,
    config: apiConfig,
  });
  const conn = await api(base, "POST", "/connections", {
    type: "multimodal",
    name: "e2e-mock",
    api_id: apiRow.id,
    config: {
      model: "e2e-mock",
      multimodal: { image: true },
      params: { chat: { stream: true }, image: {} },
    },
  });
  await api(base, "PATCH", "/user", {
    config: { image: { image_connection: conn.id } },
  });
  return { apiId: apiRow.id, connectionId: conn.id };
}

function todayCode(): string {
  const now = new Date();
  const utcYear = now.getUTCFullYear();
  const start = Date.UTC(utcYear, 0, 1);
  const current = Date.UTC(utcYear, now.getUTCMonth(), now.getUTCDate());
  const yday = Math.floor((current - start) / 86400000) + 1;
  const value = (utcYear % 100) * 366 + yday;
  const digits = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ";
  let v = value;
  let out = "";
  while (v > 0) {
    out = digits[v % 36] + out;
    v = Math.floor(v / 36);
  }
  return out.padStart(3, "0");
}

function normalizedName(name: string): string {
  const code = todayCode();
  return name.split(code).join(FIXED_CODE);
}

async function createUniverse(
  base: string,
  displayName: string,
  card: Record<string, unknown>,
): Promise<{ id: string; name: string }> {
  const saved = await api(base, "PUT", `/universes/${encodeURIComponent(displayName)}`, {
    ...card,
    name: displayName,
  });
  return { id: String(saved.id ?? ""), name: String(saved.name) };
}

async function createCharacter(
  base: string,
  name: string,
  description: string,
): Promise<{ id: number; name: string }> {
  const saved = await api(base, "POST", "/characters", {
    name,
    description: { content: description },
    notes: { content: "" },
  });
  return { id: Number(saved.id), name: String(saved.name) };
}

async function createChat(
  base: string,
  opts: {
    universe: string;
    name: string;
    connectionId: number;
    scenario?: string;
    greetingIndex?: number;
    promptbook?: string[];
  },
): Promise<{ id: string; name: string; universe: string }> {
  const body: Record<string, unknown> = {
    universe: opts.universe,
    name: opts.name,
    connection_id: opts.connectionId,
  };
  if (opts.scenario !== undefined) body.scenario = opts.scenario;
  if (opts.greetingIndex !== undefined) body.greeting_index = opts.greetingIndex;
  if (opts.promptbook !== undefined) body.promptbook = opts.promptbook;
  const created = await api(base, "POST", "/chats", body);
  return {
    id: String(created.id),
    name: String(created.name ?? opts.name),
    universe: String(created.universe ?? opts.universe),
  };
}

async function appendTurn(
  base: string,
  chatId: string,
  role: string,
  text: string,
  member?: number,
): Promise<void> {
  const body: Record<string, unknown> = { role, text };
  if (member !== undefined) body.member = member;
  await api(base, "POST", `/chats/${chatId}/turns?limit=1`, body);
}

async function listTurns(base: string, chatId: string, limit = 200): Promise<any[]> {
  const result = await api(base, "GET", `/chats/${chatId}/turns?limit=${limit}`);
  return Array.isArray(result.turns) ? result.turns : [];
}

async function chatTurnCount(base: string, chatId: string): Promise<number> {
  const chat = await api(base, "GET", `/chats/${chatId}`);
  return Number(chat.turns ?? 0);
}

async function listImages(base: string, chatId: string): Promise<any[]> {
  const result = await api(base, "GET", `/chats/${chatId}/images?limit=200`);
  return Array.isArray(result.images) ? result.images : [];
}

async function waitJob(
  base: string,
  chatId: string,
  jobId: string,
  acceptStates: string[] = ["done"],
  timeoutMs = 15_000,
): Promise<any> {
  const deadline = Date.now() + timeoutMs;
  let last: any = null;
  while (Date.now() < deadline) {
    const result = await api(base, "GET", `/chats/${chatId}/jobs/${encodeURIComponent(jobId)}`);
    last = result.job ?? result;
    if (acceptStates.includes(last.state)) return last;
    await sleep(50);
  }
  throw new Error(
    `job ${jobId} on chat ${chatId} did not reach ${acceptStates.join("|")}: ${JSON.stringify(last)}`,
  );
}

async function seedImage(
  base: string,
  chatId: string,
  prompt: string,
  anchorTurnId?: number,
  expect: "done" | "error" = "done",
): Promise<{ imageId: number; jobId: string; job: any }> {
  const started = Date.now();
  const body: Record<string, unknown> = { mode: "raw", prompt };
  if (anchorTurnId !== undefined) body.turn_id = anchorTurnId;
  const created = await api(base, "POST", `/chats/${chatId}/images`, body);
  const jobId = String(created.job.id);
  const imageId = Number(created.image.id);
  const job = await waitJob(base, chatId, jobId, [expect]);
  if (process.env.FIXTURE_TRACE) {
    console.log(`[fixtures:trace] image ${imageId} (${jobId}) ${expect} ${Date.now() - started}ms`);
  }
  return { imageId, jobId, job };
}

async function putUiState(
  base: string,
  uiId: string,
  row: StateRow,
): Promise<void> {
  const hit = findTransient(row.key, `${uiId}/${row.namespace}/${row.key}`) ??
    findTransient(row.value, `${uiId}/${row.namespace}/${row.key}`);
  if (hit) throw new Error(`transient state is not a fixture: ${hit}`);
  await api(
    base,
    "PUT",
    `/ui-state/${encodeURIComponent(uiId)}/${row.namespace}/${row.key}?scope=ui`,
    { revision: 0, value: row.value, overwrite: true },
  );
}

// --- fixture seeds ----------------------------------------------------------

async function seedFixture(name: string, base: string): Promise<FixtureMeta> {
  await setupProfile(base);
  switch (name) {
    case "base":
      return seedBase(base);
    case "bulk":
      return seedBulk(base);
    case "states":
      return seedStates(base);
    case "cutover":
      return seedCutover(base);
    default:
      throw new Error(`unknown fixture ${name}`);
  }
}

function universeCard(displayName: string, note: string, greeting: string[]): Record<string, unknown> {
  return {
    name: displayName,
    note,
    created_by: "e2e",
    version: "1",
    instructions: [
      { name: "Core", instructions: `Narrate the ${displayName} fixture scene.`, default_toggle: true },
    ],
    scenarios: [
      {
        name: "Opening",
        note: "Fixture opening",
        instruction: "Open the scene.",
        first_messages: greeting,
      },
    ],
  };
}

async function seedBase(base: string): Promise<FixtureMeta> {
  const universeNames: string[] = [];
  for (let i = 1; i <= 3; i += 1) {
    const card = universeCard(`Base Universe ${i}`, `Base fixture universe ${i}`, [
      `Welcome to Base Universe ${i}.`,
    ]);
    const created = await createUniverse(base, `Base Universe ${i}`, card);
    universeNames.push(created.name);
  }
  const characterIds: number[] = [];
  for (let i = 1; i <= 3; i += 1) {
    const created = await createCharacter(
      base,
      `Base Character ${i}`,
      `Base fixture character ${i} description.`,
    );
    characterIds.push(created.id);
  }
  const { connectionId } = await setupConnection(base);
  const chat1 = await createChat(base, {
    universe: universeNames[0],
    name: "Base Chat 1",
    connectionId,
  });
  const chat2 = await createChat(base, {
    universe: universeNames[1],
    name: "Base Chat 2",
    connectionId,
  });
  let turnNo = 0;
  for (let i = 1; i <= 12; i += 1) {
    turnNo += 1;
    const role = i % 2 === 1 ? "user" : "assistant";
    await appendTurn(
      base,
      chat1.id,
      role,
      role === "user" ? `Base chat 1 prompt ${turnNo}.` : `Base chat 1 reply ${turnNo}.`,
      role === "user" ? 0 : undefined,
    );
  }
  for (let i = 1; i <= 8; i += 1) {
    turnNo += 1;
    const role = i % 2 === 1 ? "user" : "assistant";
    await appendTurn(
      base,
      chat2.id,
      role,
      role === "user" ? `Base chat 2 prompt ${turnNo}.` : `Base chat 2 reply ${turnNo}.`,
      role === "user" ? 0 : undefined,
    );
  }
  await api(base, "POST", `/chats/${chat1.id}/party`, {
    persona: characterIds[0],
    config: {},
  });
  const chat1Assistants = (await listTurns(base, chat1.id))
    .filter((turn) => turn.role === "assistant")
    .map((turn) => Number(turn.id));
  const chat2Assistants = (await listTurns(base, chat2.id))
    .filter((turn) => turn.role === "assistant")
    .map((turn) => Number(turn.id));
  for (let i = 1; i <= 5; i += 1) {
    await seedImage(
      base,
      chat1.id,
      `base image ${i}`,
      chat1Assistants[(i - 1) % chat1Assistants.length],
    );
  }
  for (let i = 6; i <= 8; i += 1) {
    await seedImage(
      base,
      chat2.id,
      `base image ${i}`,
      chat2Assistants[(i - 6) % chat2Assistants.length],
    );
  }
  verifyPersistent("base", "image statuses", (await listImages(base, chat1.id)).map((i) => i.status));

  const universes = (await api(base, "GET", "/universes")).universes ?? [];
  const characters = (await api(base, "GET", "/characters")).characters ?? [];
  const chats = (await api(base, "GET", "/chats")).chats ?? [];
  const connections = (await api(base, "GET", "/connections")).connections ?? [];
  const turns1 = await chatTurnCount(base, chat1.id);
  const turns2 = await chatTurnCount(base, chat2.id);
  const images = (await listImages(base, chat1.id)).length + (await listImages(base, chat2.id)).length;
  if (universes.length !== 3 || characters.length !== 3) {
    throw new Error(`base: universes=${universes.length} characters=${characters.length}`);
  }
  if (chats.length !== 2 || turns1 + turns2 !== 20 || connections.length !== 1 || images !== 8) {
    throw new Error(
      `base: chats=${chats.length} turns=${turns1 + turns2} connections=${connections.length} images=${images}`,
    );
  }
  return {
    fixture: "base",
    description:
      "3 universes, 3 characters, 2 chats, 20 turns, 1 connection (mock provider), 1 party member, 8 images",
    chatId: chat1.id,
    chats: [
      { id: chat1.id, name: chat1.name, role: "primary", universe: normalizedName(universeNames[0]), turns: turns1 },
      { id: chat2.id, name: chat2.name, role: "secondary", universe: normalizedName(universeNames[1]), turns: turns2 },
    ],
    counts: {
      universes: universes.length,
      characters: characters.length,
      chats: chats.length,
      turns: turns1 + turns2,
      connections: connections.length,
      party_members: 1,
      images,
    },
    ids: {
      api: 1,
      connection: connectionId,
      characters: characterIds,
      universes: universeNames.map(normalizedName),
    },
  };
}

async function seedBulk(base: string): Promise<FixtureMeta> {
  const universe = await createUniverse(
    base,
    "Bulk Universe",
    universeCard("Bulk Universe", "Bulk fixture universe", ["Bulk opening."]),
  );
  const { connectionId } = await setupConnection(base);
  const chat = await createChat(base, {
    universe: universe.name,
    name: "Bulk Chat",
    connectionId,
  });

  for (let i = 1; i <= 1000; i += 1) {
    const role = i % 2 === 1 ? "user" : "assistant";
    await appendTurn(
      base,
      chat.id,
      role,
      role === "user" ? `Bulk prompt ${i}.` : `Bulk reply ${i}.`,
      role === "user" ? 0 : undefined,
    );
  }

  const categories = ["General", "Combat", "Social"];
  for (let i = 1; i <= 500; i += 1) {
    const name = `QR-${String(i).padStart(3, "0")}`;
    await api(base, "PUT", `/quickreplies/${encodeURIComponent(name)}`, {
      text: `Quick reply ${i}.`,
      shortcut: "",
      category: categories[(i - 1) % categories.length],
    });
  }

  const toProvider: Record<string, unknown>[] = [];
  const fromProvider: Record<string, unknown>[] = [];
  for (let i = 1; i <= 60; i += 1) {
    const id = `bulk-rule-${String(i).padStart(3, "0")}`;
    toProvider.push({
      id,
      name: `Bulk to-provider rule ${i}`,
      targets: ["user_message"],
      find: `bulk-find-${i}`,
      replace: `bulk-replace-${i}`,
      instruction: true,
    });
  }
  for (let i = 61; i <= 120; i += 1) {
    const id = `bulk-rule-${String(i).padStart(3, "0")}`;
    fromProvider.push({
      id,
      name: `Bulk from-provider rule ${i}`,
      targets: ["to_user_response"],
      find: `bulk-find-${i}`,
      replace: `bulk-replace-${i}`,
    });
  }
  await api(base, "PATCH", "/user", {
    config: { regex: { to_provider: toProvider, from_provider: fromProvider } },
  });

  const bookName = `${FIXED_CODE}_Bulk Lore`;
  for (let i = 1; i <= 100; i += 1) {
    const entryName = `Bulk Entry ${String(i).padStart(3, "0")}`;
    const query =
      `?scope=user&lorebook=${encodeURIComponent(bookName)}&entry=${encodeURIComponent(entryName)}`;
    await api(base, "POST", `/lorebook/entry${query}`, {
      description: `Bulk lore entry ${i} description.`,
      match: { keyword: { list: [`bulk-key-${i}`] } },
    });
  }

  for (let i = 1; i <= 60; i += 1) {
    const anchor = 2 * (((i - 1) * 13) % 500 + 1);
    await seedImage(base, chat.id, `bulk image ${i}`, anchor);
  }

  const quickReplies = (await api(base, "GET", "/quickreplies")).quick_replies ?? [];
  const profile = await api(base, "GET", "/user");
  const regex = profile.config?.regex ?? {};
  const regexCount = (regex.to_provider?.length ?? 0) + (regex.from_provider?.length ?? 0);
  const books = (await api(base, "GET", `/lorebooks?scope=user&lorebook=${encodeURIComponent(bookName)}&return=entries`)).books ?? [];
  const lorebookEntries = books.length > 0 ? Number(books[0].count ?? 0) : 0;
  const turns = await chatTurnCount(base, chat.id);
  const images = (await listImages(base, chat.id)).length;
  const connections = (await api(base, "GET", "/connections")).connections ?? [];
  if (
    quickReplies.length !== 500 ||
    regexCount !== 120 ||
    lorebookEntries !== 100 ||
    turns !== 1000 ||
    images !== 60 ||
    connections.length !== 1
  ) {
    throw new Error(
      `bulk: quickReplies=${quickReplies.length} regex=${regexCount} lorebook=${lorebookEntries} ` +
        `turns=${turns} images=${images} connections=${connections.length}`,
    );
  }
  verifyPersistent("bulk", "image statuses", (await listImages(base, chat.id)).map((i) => i.status));
  return {
    fixture: "bulk",
    description: "one 1000-turn chat, 500 quick replies, 120 regex rules, 60 images, 100 lorebook entries",
    chatId: chat.id,
    chats: [
      { id: chat.id, name: chat.name, role: "primary", universe: normalizedName(universe.name), turns },
    ],
    counts: {
      universes: 1,
      characters: 0,
      chats: 1,
      turns,
      connections: connections.length,
      quick_replies: quickReplies.length,
      regex_rules: regexCount,
      images,
      lorebook_entries: lorebookEntries,
    },
    ids: {
      api: 1,
      connection: connectionId,
      universe: normalizedName(universe.name),
      lorebook_book: bookName,
    },
  };
}

async function seedStates(base: string): Promise<FixtureMeta> {
  const universe = await createUniverse(
    base,
    "States Universe",
    universeCard("States Universe", "States fixture universe", [
      "Greeting opener one.",
      "Greeting opener two.",
    ]),
  );
  const characterIds: number[] = [];
  for (let i = 1; i <= 2; i += 1) {
    const created = await createCharacter(
      base,
      `States Character ${i}`,
      `States fixture character ${i} description.`,
    );
    characterIds.push(created.id);
  }
  const { connectionId } = await setupConnection(base, 1);

  // Greeting state: a scenario greeting is the only committed turn.
  const greetingChat = await createChat(base, {
    universe: universe.name,
    name: "Greeting",
    connectionId,
    scenario: "Opening",
    greetingIndex: 0,
  });
  const greetingTurns = await listTurns(base, greetingChat.id);
  if (greetingTurns.length !== 1 || greetingTurns[0].origin !== "greeting") {
    throw new Error(`states: greeting chat turns = ${JSON.stringify(greetingTurns)}`);
  }

  // Broken pipeline: the last row is a user boundary with no reply.
  const brokenChat = await createChat(base, {
    universe: universe.name,
    name: "Broken",
    connectionId,
  });
  await appendTurn(base, brokenChat.id, "user", "Broken pipeline prompt without reply.", 0);
  const brokenTurns = await listTurns(base, brokenChat.id);
  if (brokenTurns.length !== 1 || brokenTurns[0].role !== "user") {
    throw new Error(`states: broken chat turns = ${JSON.stringify(brokenTurns)}`);
  }

  // Stale state: a generated reply with prompt metadata, then edit the user
  // boundary so the downstream prompt is marked stale.
  const staleChat = await createChat(base, {
    universe: universe.name,
    name: "Stale",
    connectionId,
  });
  const replyStarted = await api(base, "POST", `/chats/${staleChat.id}/reply`, {
    text: "Stale prompt request",
  });
  await waitJob(base, staleChat.id, String(replyStarted.job.id), ["done"], 20_000);
  const staleTurns = await listTurns(base, staleChat.id);
  const userRow = staleTurns.find((turn) => turn.role === "user");
  const assistantRow = staleTurns.find((turn) => turn.role === "assistant");
  if (!userRow || !assistantRow) {
    throw new Error(`states: stale chat turns = ${JSON.stringify(staleTurns)}`);
  }
  await api(
    base,
    "PATCH",
    `/chats/${staleChat.id}/turns/${userRow.id}`,
    { text: "Stale prompt request edited" },
  );
  const staleAssistant = await api(base, "GET", `/chats/${staleChat.id}/turns/${assistantRow.id}`);
  if (staleAssistant.meta?.prompt?.stale !== true) {
    throw new Error(`states: stale prompt flag missing: ${JSON.stringify(staleAssistant.meta)}`);
  }

  // Persistent media/job states: ready (done), variant, error (failed), and
  // cancelled. Queued/running/streaming/paused are never stored.
  const mediaChat = await createChat(base, {
    universe: universe.name,
    name: "Media States",
    connectionId,
  });
  await appendTurn(base, mediaChat.id, "user", "Media states prompt.", 0);
  await appendTurn(base, mediaChat.id, "assistant", "Media states reply.");
  const mediaTurns = await listTurns(base, mediaChat.id);
  const anchorTurn = Number(mediaTurns[mediaTurns.length - 1].id);
  const ready = await seedImage(base, mediaChat.id, "states ready image", anchorTurn);
  const variantStarted = await api(
    base,
    "POST",
    `/chats/${mediaChat.id}/images/${ready.imageId}/regenerate`,
    { prompt: "states ready variant", seed: 4242 },
  );
  await waitJob(base, mediaChat.id, String(variantStarted.job.id), ["done"]);
  const failed = await seedImage(
    base,
    mediaChat.id,
    "[fail] states failed image",
    anchorTurn,
    "error",
  );
  const slowStarted = await api(base, "POST", `/chats/${mediaChat.id}/images`, {
    mode: "raw",
    prompt: "[slow] states slow image",
    turn_id: anchorTurn,
  });
  const slowJobId = String(slowStarted.job.id);
  await waitJob(base, mediaChat.id, slowJobId, ["running"], 5000);
  const cancelledStarted = await api(base, "POST", `/chats/${mediaChat.id}/images`, {
    mode: "raw",
    prompt: "states cancelled image",
    turn_id: anchorTurn,
  });
  const cancelledJobId = String(cancelledStarted.job.id);
  await api(base, "POST", `/chats/${mediaChat.id}/jobs/${encodeURIComponent(cancelledJobId)}/cancel`);
  await waitJob(base, mediaChat.id, cancelledJobId, ["cancelled"], 5000);
  await waitJob(base, mediaChat.id, slowJobId, ["done"], 15_000);
  const mediaImages = await listImages(base, mediaChat.id);
  const statuses = mediaImages.map((image) => image.status);
  verifyPersistent("states", "image statuses", statuses);
  if (
    !statuses.includes("ready") ||
    !statuses.includes("error") ||
    !statuses.includes("cancelled") ||
    !mediaImages.some((image) => Number(image.variant_of ?? 0) > 0)
  ) {
    throw new Error(`states: media statuses = ${JSON.stringify(statuses)}`);
  }
  const failedRecord = mediaImages.find((image) => Number(image.id) === failed.imageId);
  if (!failedRecord || failedRecord.status !== "error" || !failedRecord.error) {
    throw new Error(`states: failed image row = ${JSON.stringify(failedRecord)}`);
  }

  // Empty chat state.
  const emptyChat = await createChat(base, {
    universe: universe.name,
    name: "Empty Chat",
    connectionId,
  });

  // Editor fixture entities (clean/saved baselines, compare tokens, empty book).
  const promptbook = await api(base, "PUT", `/promptbook/${encodeURIComponent("States Note")}`, {
    text: "Fixture promptbook note text.",
    note: "States editor fixture",
    placement: "instruction",
    scope: ["user", "party", "universe"],
  });
  await api(base, "PUT", `/quickreplies/${encodeURIComponent("States Quick Reply")}`, {
    text: "States quick reply text.",
    shortcut: "/states",
    category: "General",
  });
  const statesBook = `${FIXED_CODE}_States Lore`;
  await api(
    base,
    "POST",
    `/lorebook/entry?scope=user&lorebook=${encodeURIComponent(statesBook)}&entry=${encodeURIComponent("State Entry One")}`,
    {
      description: "States fixture lore entry.",
      match: { keyword: { list: ["states-key"] } },
    },
  );
  const emptyBook = `${FIXED_CODE}_Empty Lore`;
  await api(base, "POST", `/lorebook?scope=user&lorebook=${encodeURIComponent(emptyBook)}`, {
    entries: {},
  });
  await api(base, "PATCH", "/user", {
    config: {
      regex: {
        to_provider: [
          {
            id: "states-rule-1",
            name: "States to-provider rule",
            targets: ["user_message"],
            find: "states-find",
            replace: "states-replace",
            instruction: true,
          },
        ],
        from_provider: [
          {
            id: "states-rule-2",
            name: "States from-provider rule",
            targets: ["to_user_response"],
            find: "states-find-two",
            replace: "states-replace-two",
          },
        ],
      },
    },
  });

  const chats = [
    { id: greetingChat.id, name: greetingChat.name, role: "greeting", universe: normalizedName(universe.name), turns: 1 },
    { id: brokenChat.id, name: brokenChat.name, role: "broken", universe: normalizedName(universe.name), turns: 1 },
    { id: staleChat.id, name: staleChat.name, role: "stale", universe: normalizedName(universe.name), turns: staleTurns.length },
    { id: mediaChat.id, name: mediaChat.name, role: "media", universe: normalizedName(universe.name), turns: 2 },
    { id: emptyChat.id, name: emptyChat.name, role: "empty", universe: normalizedName(universe.name), turns: 0 },
  ];
  const totalTurns = chats.reduce((sum, chat) => sum + chat.turns, 0);
  return {
    fixture: "states",
    description: "persistent states only: failed, broken, greeting, stale, terminal job labels, editor baselines",
    chatId: greetingChat.id,
    chats,
    counts: {
      universes: 1,
      characters: characterIds.length,
      chats: chats.length,
      turns: totalTurns,
      connections: 1,
      images: mediaImages.length,
      quick_replies: 1,
      lorebook_entries: 1,
      lorebook_books: 2,
      promptbook_entries: 1,
      regex_rules: 2,
    },
    ids: {
      api: 1,
      connection: connectionId,
      characters: characterIds,
      universe: normalizedName(universe.name),
      promptbook: normalizedName(String(promptbook.name ?? "States Note")),
      states_lorebook: statesBook,
      empty_lorebook: emptyBook,
      image_states: {
        ready: ready.imageId,
        variant: Number(variantStarted.image.id),
        failed: failed.imageId,
        slow: Number(slowStarted.image.id),
        cancelled: Number(cancelledStarted.image.id),
      },
    },
    states: {
      persisted: {
        failed: "image.status=error with error text (turn/job error is derived at runtime; no stored turn failure)",
        broken: "chat whose last committed row is a user boundary with no reply",
        greeting: "scenario greeting row (origin=greeting, meta.owner_kind=greeting)",
        stale: "assistant turn meta.prompt.stale=true after editing the user boundary",
        job_labels: {
          done: "image.status=ready",
          failed: "image.status=error",
          cancelled: "image.status=cancelled",
        },
        image_states: statuses,
      },
      transient_not_baked: ["pending", "streaming", "running", "saving", "queued", "paused"],
      derived_at_runtime: {
        job_paused: "retry_after/network_issue on the live job view (mock provider)",
        job_queued_running: "live in-memory job store; never persisted",
        job_streaming: "live job phase; never persisted",
      },
      editor: {
        persisted: "existing universe/character/lorebook/promptbook/quick-reply/regex rows with compare tokens; one empty user book",
        transient: "dirty/saving/saved/save-error/validation/conflict/delete-confirm/deleting/loading are interaction states; locked is role/session-derived",
      },
    },
  };
}

async function seedCutover(base: string): Promise<FixtureMeta> {
  const universe = await createUniverse(
    base,
    "Cutover Universe",
    universeCard("Cutover Universe", "Cutover fixture universe", ["Cutover opening."]),
  );
  const { connectionId } = await setupConnection(base);
  const chat = await createChat(base, {
    universe: universe.name,
    name: "Cutover Chat",
    connectionId,
  });
  await appendTurn(base, chat.id, "user", "Cutover prompt.", 0);
  await appendTurn(base, chat.id, "assistant", "Cutover reply.");

  const uid = "Cutover User";
  const tabs = (seeded: boolean): Record<string, unknown> => ({
    rails: {
      left: { order: [], active: null, pinned: [] },
      right: { order: [], active: null, pinned: [] },
    },
    seeded,
  });
  const rowsByUi: Record<string, StateRow[]> = {
    react: [
      {
        namespace: "theme",
        key: "active",
        value: {
          activeId: "default",
          themes: [
            {
              id: "default",
              name: "Default",
              config: { colorScheme: "dark", sizePreset: "comfortable" },
            },
          ],
        },
      },
      { namespace: "layout", key: "shell", value: { lastClass: "wide", wide: { left: 260, right: 300 } } },
      { namespace: "tabs", key: "rails", value: tabs(true) },
      { namespace: "windows", key: "registry", value: { open: [], host: {} } },
      { namespace: "windows", key: "popouts", value: { byKey: {} } },
      { namespace: "prefs", key: "safeMode", value: false },
    ],
    default: [
      {
        namespace: "theme",
        key: "active",
        value: {
          activeId: "preview",
          themes: [
            {
              id: "preview",
              name: "Preview",
              config: { colorScheme: "light", sizePreset: "compact" },
            },
          ],
        },
      },
      { namespace: "layout", key: "shell", value: { lastClass: "wide", wide: { left: 280, right: 320 } } },
      { namespace: "tabs", key: "rails", value: tabs(false) },
      { namespace: "windows", key: "registry", value: { open: [], host: {} } },
      { namespace: "windows", key: "popouts", value: { byKey: {} } },
      { namespace: "prefs", key: "safeMode", value: false },
    ],
    classic: [
      {
        namespace: "theme",
        key: "active",
        value: {
          activeId: "classic",
          themes: [
            {
              id: "classic",
              name: "Classic",
              config: { colorScheme: "contrast", sizePreset: "spacious" },
            },
          ],
        },
      },
      { namespace: "layout", key: "shell", value: { lastClass: "wide", wide: { left: 240, right: 280 } } },
      { namespace: "tabs", key: "rails", value: tabs(true) },
      { namespace: "windows", key: "registry", value: { open: [], host: {} } },
      { namespace: "windows", key: "popouts", value: { byKey: {} } },
      { namespace: "prefs", key: "safeMode", value: true },
    ],
  };
  for (const [uiId, rows] of Object.entries(rowsByUi)) {
    for (const row of rows) await putUiState(base, uiId, row);
  }
  await api(base, "PATCH", "/user", {
    config: {
      ui: { activeTheme: "default", colorScheme: "dark", sizePreset: "comfortable" },
      layout: { leftWidth: 260, rightWidth: 300 },
    },
  });
  const profile = await api(base, "GET", "/user");
  if (!profile.config?.ui || !profile.config?.layout) {
    throw new Error(`cutover: user.config.ui/layout missing: ${JSON.stringify(profile.config)}`);
  }
  const uiCounts: Record<string, number> = {};
  for (const uiId of Object.keys(rowsByUi)) {
    const index = await api(base, "GET", `/ui-state/${uiId}`);
    uiCounts[uiId] = Array.isArray(index.rows) ? index.rows.length : 0;
  }
  return {
    fixture: "cutover",
    description:
      "ui_state rows under react, default, and archival classic; user.config.ui/layout present",
    chatId: chat.id,
    chats: [
      { id: chat.id, name: chat.name, role: "primary", universe: normalizedName(universe.name), turns: 2 },
    ],
    counts: {
      universes: 1,
      characters: 0,
      chats: 1,
      turns: 2,
      connections: 1,
      ui_state_react: uiCounts.react ?? 0,
      ui_state_default: uiCounts.default ?? 0,
      ui_state_classic: uiCounts.classic ?? 0,
    },
    ids: {
      api: 1,
      connection: connectionId,
      universe: normalizedName(universe.name),
      ui_ids: ["react", "default", "classic"],
    },
  };
}

function verifyPersistent(label: string, name: string, value: unknown): void {
  const hit = findTransient(value, `${label}/${name}`);
  if (hit) throw new Error(`transient state is not a fixture: ${hit}`);
}

// --- deterministic normalization -------------------------------------------

function normalizeDataDir(dataDir: string): void {
  const code = todayCode();
  const systemDb = join(dataDir, "App_Core.db");
  if (existsSync(systemDb)) normalizeDb(systemDb, code);
  const profileDb = join(dataDir, "users", "1", "profile.db");
  if (existsSync(profileDb)) normalizeDb(profileDb, code);
  const chatsDir = join(dataDir, "users", "1");
  if (existsSync(chatsDir)) {
    for (const entry of readdirSync(chatsDir).sort()) {
      if (entry.startsWith("Chat_") && entry.endsWith(".db")) {
        normalizeDb(join(chatsDir, entry), code, true);
      }
    }
  }
  for (const keyPath of [
    join(dataDir, "session.key"),
    join(dataDir, "users", "1", "secret.key"),
  ]) {
    if (!existsSync(keyPath)) {
      throw new Error(`missing key file ${keyPath}`);
    }
    writeFileSync(keyPath, FIXED_KEY);
  }
}

function normalizeDb(path: string, code: string, isChat = false): void {
  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout = 5000");
    const tables = (db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' " +
          "AND name NOT LIKE '%_search%' AND COALESCE(sql, '') NOT LIKE 'CREATE VIRTUAL%'",
      )
      .all() as { name: string }[]).map((row) => row.name);

    for (const table of tables) {
      const columns = db
        .prepare(`PRAGMA table_info("${table}")`)
        .all() as { name: string; type: string; pk: number }[];
      const pkColumns = columns.filter((col) => col.pk > 0).map((col) => col.name);
      for (const column of columns) {
        const type = String(column.type || "").toUpperCase();
        const col = column.name;
        if (type.includes("TEXT")) {
          if (code !== FIXED_CODE) {
            db.prepare(
              `UPDATE "${table}" SET "${col}" = replace("${col}", ?, ?) WHERE instr("${col}", ?) > 0`,
            ).run(code, FIXED_CODE, code);
          }
          const candidates = db
            .prepare(
              `SELECT ${[...pkColumns, col].map((name) => `"${name}"`).join(", ")} FROM "${table}" ` +
                `WHERE "${col}" GLOB '*[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T*'`,
            )
            .all() as Record<string, unknown>[];
          for (const row of candidates) {
            const value = row[col];
            if (typeof value !== "string") continue;
            const next = value.replace(ISO_RE, FIXED_TOKEN);
            if (next === value) continue;
            if (pkColumns.length === 0) {
              throw new Error(`${path}: table ${table} has text timestamp but no pk`);
            }
            const where = pkColumns.map((name) => `"${name}" = ?`).join(" AND ");
            db.prepare(`UPDATE "${table}" SET "${col}" = ? WHERE ${where}`).run(
              next,
              ...pkColumns.map((name) => row[name]),
            );
          }
        } else if (type.includes("INT") && INTEGER_TIME_COLUMNS.has(col)) {
          db.prepare(`UPDATE "${table}" SET "${col}" = ? WHERE "${col}" != 0`).run(FIXED_UNIX);
        }
      }
    }

    if (isChat) {
      db.prepare(
        `UPDATE universe_settings SET value = ? WHERE type = 'config' AND key IN ('chat.created', 'chat.last_activity')`,
      ).run(String(FIXED_UNIX));
      // InitChatSession writes the settings map in Go map order, which assigns
      // AUTOINCREMENT ids nondeterministically. Rebuild the table sorted by
      // (type, key) with fresh sequential ids.
      const settings = db
        .prepare("SELECT type, key, value FROM universe_settings ORDER BY type, key")
        .all() as { type: string; key: string; value: string | null }[];
      db.exec("DELETE FROM universe_settings");
      const insertSetting = db.prepare(
        "INSERT INTO universe_settings (id, type, key, value) VALUES (?, ?, ?, ?)",
      );
      settings.forEach((row, index) => {
        insertSetting.run(index + 1, row.type, row.key, row.value);
      });
      db.prepare("DELETE FROM sqlite_sequence WHERE name = 'universe_settings'").run();
      db.prepare("INSERT INTO sqlite_sequence (name, seq) VALUES ('universe_settings', ?)").run(
        settings.length,
      );
      const metaRows = db
        .prepare(
          `SELECT id, meta FROM chatlog WHERE meta LIKE '%"prompt"%' OR meta LIKE '%"job_id"%'`,
        )
        .all() as { id: number; meta: string }[];
      for (const row of metaRows) {
        let meta: any;
        try {
          meta = JSON.parse(row.meta);
        } catch {
          continue;
        }
        if (meta && typeof meta === "object") {
          if (meta.job_id) meta.job_id = `job_fixture_${row.id}`;
          if (meta.prompt && typeof meta.prompt === "object") {
            meta.prompt.generated_at = FIXED_MILLIS;
            meta.prompt.finished_at = FIXED_MILLIS + 120;
            meta.prompt.time_to_generate_ms = 120;
            meta.prompt.first_token_ms = 40;
          }
          db.prepare("UPDATE chatlog SET meta = ? WHERE id = ?").run(JSON.stringify(meta), row.id);
        }
      }
    }
    db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    db.close();
  }
}
