// Worker-scoped base fixtures (ui-foundation.md Phase 0, I-33/I-34;
// ui-cutover.md 7.2): one real Go server per worker booted on its own copy of
// the selected committed dbtool backup (`E2E_FIXTURE`, default `base`). No
// mutable fixture is shared across workers; every worker proves isolation
// through its own seeded `layout/shell.wide.left` marker.
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { test as base, expect } from "@playwright/test";
import type { WorkerInfo } from "@playwright/test";
import { dataDirFor, portFor, serverUrlFor } from "../workers/ports";
import { joinUi, normalizeUiBase, uiIdFromBase } from "./config";
import { layoutShellValue, loadStates } from "./states";
import type { StateRow } from "./states";

export interface E2EServer {
  readonly index: number;
  readonly port: number;
  readonly url: string;
  readonly dataDir: string;
  readonly uiBase: string;
  /** This worker's `layout/shell.wide.left`, seeded and readable only here. */
  readonly expectedLayoutLeft: number;
  /** Absolute URL for a path relative to the UI base; never a bare base. */
  uiUrl(path?: string): string;
}

export interface FixtureMeta {
  fixture: string;
  description: string;
  chatId: string;
  chats: Array<{
    id: string;
    name: string;
    role: string;
    universe: string;
    turns: number;
  }>;
  counts: Record<string, number>;
  ids: Record<string, unknown>;
  states?: Record<string, unknown>;
}

interface Seed {
  server: E2EServer;
  chatId: string;
  meta: FixtureMeta;
}

interface WorkerFixtures {
  seed: Seed;
  server: E2EServer;
  chatId: string;
  fixtureMeta: FixtureMeta;
}

interface TestFixtures {}

const HEALTH_TIMEOUT_MS = 120_000;
const JSON_HEADERS = { "content-type": "application/json" };
const fixturesDir = dirname(fileURLToPath(import.meta.url));

export function fixtureName(): string {
  return (process.env.E2E_FIXTURE ?? "base").trim() || "base";
}

export function loadFixtureMeta(name = fixtureName()): FixtureMeta {
  const path = join(fixturesDir, `${name}.meta.json`);
  const parsed = JSON.parse(readFileSync(path, "utf8")) as FixtureMeta;
  if (parsed.fixture !== name) {
    throw new Error(`e2e fixture meta mismatch: ${path} names ${parsed.fixture}`);
  }
  return parsed;
}

function pause(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

async function bodyOrThrow(res: Response, what: string): Promise<unknown> {
  const text = await res.text();
  if (!res.ok) throw new Error(`${what}: HTTP ${res.status} ${text}`);
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${what}: response is not JSON: ${text.slice(0, 200)}`);
  }
}

async function waitForHealth(url: string): Promise<void> {
  const deadline = Date.now() + HEALTH_TIMEOUT_MS;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${url}/healthz`);
      if (res.status === 200) return;
    } catch {
      // server not listening yet
    }
    await pause(250);
  }
  throw new Error(`e2e: ${url}/healthz did not answer within ${HEALTH_TIMEOUT_MS}ms`);
}

async function assertFixtureChat(url: string, meta: FixtureMeta): Promise<void> {
  const res = await fetch(`${url}/chats`);
  const body = await bodyOrThrow(res, "fixture chats");
  const chats = isRecord(body) && Array.isArray(body.chats) ? body.chats : [];
  const ids = chats
    .map((chat) => (isRecord(chat) && chat.id !== undefined ? String(chat.id) : ""))
    .filter(Boolean);
  if (!ids.includes(meta.chatId)) {
    throw new Error(
      `e2e: worker server at ${url} is not serving fixture "${meta.fixture}" ` +
        `(missing chat ${meta.chatId}; found ${ids.join(",") || "none"})`,
    );
  }
}

async function putRow(url: string, uiId: string, row: StateRow): Promise<void> {
  const address = `${url}/ui-state/${encodeURIComponent(uiId)}/${row.namespace}/${row.key}?scope=ui`;
  await bodyOrThrow(
    await fetch(address, {
      method: "PUT",
      headers: JSON_HEADERS,
      body: JSON.stringify({ revision: 0, value: row.value, overwrite: true }),
    }),
    `ui-state ${row.namespace}/${row.key}`,
  );
}

async function rowPresent(url: string, uiId: string, row: StateRow): Promise<boolean> {
  const address = `${url}/ui-state/${encodeURIComponent(uiId)}/${row.namespace}/${row.key}?scope=ui`;
  const res = await fetch(address);
  if (res.status === 404) return false;
  if (!res.ok) throw new Error(`ui-state ${row.namespace}/${row.key}: HTTP ${res.status}`);
  return true;
}

/**
 * Per-worker isolation writes `layout/shell` from the shared template with a
 * shifted `wide.left`; every other template row (`theme/active`,
 * `prefs/safeMode`) is written only when the fixture does not already carry it.
 */
async function setupWorker(workerInfo: WorkerInfo): Promise<Seed> {
  // `parallelIndex` is the stable worker slot (0..WORKERS-1). `workerIndex` is
  // unique per process and changes when Playwright restarts a failed worker,
  // which would point the fixture at a non-existent port/data dir (>= WORKERS).
  const index = workerInfo.parallelIndex;
  const port = portFor(index);
  const url = serverUrlFor(index);
  const dataDir = dataDirFor(index);
  const uiBase = normalizeUiBase();
  const uiId = uiIdFromBase(uiBase);
  const meta = loadFixtureMeta();
  const layout = layoutShellValue(index);

  await waitForHealth(url);
  await assertFixtureChat(url, meta);

  let written = 0;
  let preserved = 0;
  for (const row of loadStates()) {
    const isLayout = row.namespace === "layout" && row.key === "shell";
    if (isLayout) {
      await putRow(url, uiId, { ...row, value: layout });
      written += 1;
    } else if (await rowPresent(url, uiId, row)) {
      preserved += 1;
    } else {
      await putRow(url, uiId, row);
      written += 1;
    }
  }

  const server: E2EServer = {
    index,
    port,
    url,
    dataDir,
    uiBase,
    expectedLayoutLeft: layout.wide.left,
    uiUrl: (path = "") => joinUi(url, uiBase, path),
  };
  console.log(
    `[e2e] w${index} fixture=${meta.fixture} ready ${url} data=${dataDir} ui=${uiBase} ` +
      `chat=${meta.chatId} rowsWritten=${written} rowsKept=${preserved} ` +
      `layoutLeft=${layout.wide.left}`,
  );
  return { server, chatId: meta.chatId, meta };
}

export const test = base.extend<TestFixtures, WorkerFixtures>({
  seed: [
    async ({}, use, workerInfo) => {
      await use(await setupWorker(workerInfo));
    },
    { scope: "worker" },
  ],
  server: [
    async ({ seed }, use) => {
      await use(seed.server);
    },
    { scope: "worker" },
  ],
  chatId: [
    async ({ seed }, use) => {
      await use(seed.chatId);
    },
    { scope: "worker" },
  ],
  fixtureMeta: [
    async ({ seed }, use) => {
      await use(seed.meta);
    },
    { scope: "worker" },
  ],
});

export { expect };
