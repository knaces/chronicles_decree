import { expect } from '@playwright/test';
import type { Locator, Page } from '@playwright/test';
import { spawn, spawnSync } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { cpSync, createWriteStream, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { normalizeText } from './smoke-helpers';
import { startStubProvider } from './stub-provider';
import type { StubProvider } from './stub-provider';

export {
  clickStop,
  expectLivePartial,
  livePartialText,
  liveProse,
  liveStages,
  normalizeText,
  rowMarkdownText,
} from './smoke-helpers';

// Shared harness for the real-server smoke gate (`tests/real-smoke.spec.ts`):
// spawns a fresh built Go server per test on an isolated temp data dir, seeds
// through browser-origin fetch (session cookies/UA/loopback binding stay in the
// real browser context), and drives the scripted local stub provider. Session
// API calls must run from the page (`page.evaluate`) because Playwright's
// APIRequestContext has a different User-Agent/IP binding.

export const SMOKE_USERNAME = 'admin';
export const SMOKE_PASSWORD = 'smoke-pass-1';
export const SMOKE_NEW_PASSWORD = 'smoke-pass-2';
export const STUB_MODEL = 'smoke-model';

export interface RealServer {
  origin: string;
  port: number;
  dataDir: string;
  logPath: string;
  stop(): Promise<void>;
}

export interface RealEnvironment {
  stub: StubProvider;
  server: RealServer;
  origin: string;
  /** Stop the server; the returned call starts it again on the same port and data. */
  stopServer(): Promise<() => Promise<void>>;
}

export interface RealServerOptions {
  /** Reuse a stopped server's port and data directory. */
  previous?: RealServer;
  /** Theme parent directory (default: the built UI project). */
  themes?: string;
  /** Listen on one port chosen up front, so an in-place reload comes back to it. */
  fixedPort?: boolean;
}

export interface BrowserApiResponse<T> {
  status: number;
  data: T | null;
  text: string;
}

export interface ChatSummary {
  id: string;
  name: string;
  created_at?: number;
  updated_at?: number;
  revision: number;
}

export interface ChatRow {
  id: string;
  position?: number;
  parent?: string;
  role: string;
  text: string;
  origin?: string;
  meta?: { phase?: string; job_id?: string } | null;
  turn_ordinal?: number;
}

export interface JobResponse {
  id: string;
  action_id?: string;
  kind?: string;
  state: string;
  phase?: string;
  owner?: { kind?: string; id?: string };
  chat_id?: string;
  error?: string;
  code?: string;
  retry_attempt?: number;
  retry_after?: number;
  attempt_errors?: unknown[];
}

export interface ActionItem {
  id: string;
  type?: string;
  state?: string;
  job_id?: string;
}

export interface ChatStateResponse {
  chat: ChatSummary;
  settings?: { values?: Record<string, unknown>; revision?: number };
  rows: ChatRow[];
  jobs: JobResponse[];
  actions: ActionItem[];
  stages?: unknown[];
}

export interface SeededWorld {
  connectionId: string;
  universeId: string;
  chatId: string;
  chatRevision: number;
}

export interface SseFrame {
  id: string;
  event: string;
  data: unknown;
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(`Missing ${name}; run the real-server smoke gate with: npm run smoke:real (from ui/nuxtui)`);
  }
  return value;
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => resolve(typeof address === 'object' && address ? address.port : 0));
    });
  });
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Ends the server at once, like a crash: a gentle stop would first save the reply under way. */
function killChild(child: ChildProcess): void {
  if (child.exitCode !== null || child.signalCode !== null || child.pid === undefined) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
  } else {
    child.kill('SIGKILL');
  }
}

async function waitForHealth(origin: string, logPath: string): Promise<void> {
  const deadline = Date.now() + 15_000;
  let lastError = '';
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${origin}/healthz`);
      if (response.ok) return;
      lastError = `status ${response.status}`;
    } catch (error) {
      lastError = error instanceof Error ? error.message : String(error);
    }
    await delay(25);
  }
  throw new Error(`real server health check failed at ${origin} (${lastError}); see ${logPath}`);
}

export async function startRealServer(options: RealServerOptions = {}): Promise<RealServer> {
  const bin = requireEnv('SMOKE_REAL_SERVER_BIN');
  const defaults = requireEnv('SMOKE_REAL_DEFAULTS');
  const themes = options.themes ?? requireEnv('SMOKE_REAL_THEMES');
  const workDir = requireEnv('SMOKE_REAL_WORK_DIR');
  const listenPort = options.previous?.port ?? (options.fixedPort ? await freePort() : 0);
  const dir = mkdtempSync(join(workDir, 'srv-'));
  const dataDir = options.previous?.dataDir ?? join(dir, 'data');
  const logPath = join(dir, 'server.log');
  const log = createWriteStream(logPath, { flags: 'a' });
  const child = spawn(
    bin,
    [
      '-data',
      dataDir,
      '-defaults',
      defaults,
      '-themes',
      themes,
      '-listen',
      `127.0.0.1:${listenPort}`,
    ],
    {
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
      env: process.env,
    },
  );
  try {
    const port = await new Promise<number>((resolve, reject) => {
      let buffered = '';
      let settled = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const finish = (error: Error | null, value?: number): void => {
        if (settled) return;
        settled = true;
        if (timer !== undefined) clearTimeout(timer);
        if (error) reject(error);
        else resolve(value ?? 0);
      };
      timer = setTimeout(
        () => finish(new Error(`real server did not log listen addr within 20s; see ${logPath}`)),
        20_000,
      );
      const onData = (chunk: Buffer): void => {
        log.write(chunk);
        buffered += chunk.toString('utf8');
        const match = /addr=([0-9.]+):(\d+)/.exec(buffered);
        if (match) finish(null, Number.parseInt(match[2], 10));
        if (buffered.length > 16_384) buffered = buffered.slice(-8192);
      };
      child.stdout?.on('data', onData);
      child.stderr?.on('data', onData);
      child.once('error', (error) => finish(error instanceof Error ? error : new Error(String(error))));
      child.once('exit', (code, signal) =>
        finish(
          new Error(
            `real server exited before listen (code=${code ?? 'null'}, signal=${signal ?? 'null'}); see ${logPath}`,
          ),
        ),
      );
    });
    const origin = `http://127.0.0.1:${port}`;
    await waitForHealth(origin, logPath);
    let stopped = false;
    const stop = async (): Promise<void> => {
      if (stopped) return;
      stopped = true;
      if (child.exitCode === null && child.signalCode === null) {
        killChild(child);
        if (child.exitCode === null && child.signalCode === null) {
          await Promise.race([
            new Promise<void>((resolve) => child.once('exit', () => resolve())),
            delay(5000),
          ]);
        }
        if (child.exitCode === null && child.signalCode === null) child.kill();
      }
      await new Promise<void>((resolve) => log.end(() => resolve()));
    };
    return { origin, port, dataDir, logPath, stop };
  } catch (error) {
    killChild(child);
    await new Promise<void>((resolve) => log.end(() => resolve()));
    throw error;
  }
}

export async function withRealEnvironment(
  run: (env: RealEnvironment) => Promise<void>,
  options: RealServerOptions = {},
): Promise<void> {
  const stub = await startStubProvider();
  let server: RealServer | null = null;
  const stopServer = async (): Promise<() => Promise<void>> => {
    const previous = server!;
    await previous.stop();
    return async () => {
      server = await startRealServer({ ...options, previous });
    };
  };
  try {
    server = await startRealServer(options);
    await run({ stub, server, origin: server.origin, stopServer });
  } finally {
    if (server) await server.stop();
    await stub.close();
  }
}

/** Themes directory whose UI can be replaced while the server is stopped, like an update. */
export function replaceableTheme(): { themes: string; update(): void } {
  const themes = mkdtempSync(join(requireEnv('SMOKE_REAL_WORK_DIR'), 'themes-'));
  const target = join(themes, 'nuxtui');
  cpSync(join(requireEnv('SMOKE_REAL_THEMES'), 'nuxtui'), target, { recursive: true });
  return {
    themes,
    update: () => {
      const index = join(target, 'index.html');
      writeFileSync(index, readFileSync(index, 'utf8').replace('<head>', '<head><meta name="updated">'));
    },
  };
}

/**
 * Install a copy of the interface as if its project folder had been copied to
 * `name` and built there: the only difference is the address in the build.
 */
export function installInterfaceCopy(themes: string, name: string): string {
  const target = join(themes, name);
  cpSync(join(themes, 'nuxtui'), target, { recursive: true });
  for (const file of readdirSync(target, { recursive: true, encoding: 'utf8' })) {
    if (!/\.(html|js|css)$/.test(file)) continue;
    const path = join(target, file);
    const text = readFileSync(path, 'utf8');
    if (text.includes('/nuxtui/')) writeFileSync(path, text.replaceAll('/nuxtui/', `/${name}/`));
  }
  return target;
}

/** Count the documents a window loads from now on. */
export function countLoads(page: Page): () => number {
  let loads = 0;
  page.on('domcontentloaded', () => (loads += 1));
  return () => loads;
}

/** Pretend the window was hidden or shown again (headless windows are always visible). */
export async function setVisible(page: Page, visible: boolean): Promise<void> {
  await page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    document.dispatchEvent(new Event('visibilitychange'));
  }, visible ? 'visible' : 'hidden');
}

/** Evaluate in every sync worker of the browser; one result per worker. */
export async function inSyncWorkers(page: Page, expression: string): Promise<unknown[]> {
  const cdp = await page.context().browser()!.newBrowserCDPSession();
  const { targetInfos } = await cdp.send('Target.getTargets');
  const results: unknown[] = [];
  for (const { targetId } of targetInfos.filter((target) => target.type === 'shared_worker')) {
    const { sessionId } = await cdp.send('Target.attachToTarget', { targetId, flatten: false });
    const answer = new Promise<unknown>((resolve) => {
      cdp.on('Target.receivedMessageFromTarget', (event) => {
        const message = JSON.parse(event.message) as {
          id?: number;
          result?: { result?: { value?: unknown } };
        };
        if (event.sessionId === sessionId && message.id === 1) resolve(message.result?.result?.value);
      });
    });
    await cdp.send('Target.sendMessageToTarget', {
      sessionId,
      message: JSON.stringify({
        id: 1,
        method: 'Runtime.evaluate',
        params: { expression, returnByValue: true },
      }),
    });
    results.push(await answer);
  }
  await cdp.detach();
  return results;
}

/** Records every full-page boot/error screen a page shows from now on. */
export async function watchForBootScreens(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const seen: string[] = [];
    (window as unknown as { __bootScreens: string[] }).__bootScreens = seen;
    const look = (): void => {
      const text = document.body.innerText;
      for (const screen of ['Connecting to your local library', 'Unable to start', 'Redirecting to sign in']) {
        if (text.includes(screen)) seen.push(screen);
      }
    };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true });
  });
  return () =>
    page.evaluate(() => (window as unknown as { __bootScreens: string[] }).__bootScreens);
}

export async function browserApi<T = unknown>(
  page: Page,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<BrowserApiResponse<T>> {
  const hasBody = options.body !== undefined;
  const raw = await page.evaluate(
    async ({ method: requestMethod, path: requestPath, sendBody, requestBody, headers }) => {
      const init: RequestInit = {
        method: requestMethod,
        headers: {
          ...(sendBody ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        credentials: 'same-origin',
      };
      if (sendBody) init.body = JSON.stringify(requestBody);
      const response = await fetch(requestPath, init);
      const text = await response.text();
      let data: unknown = null;
      if (text.length > 0) {
        try {
          data = JSON.parse(text) as unknown;
        } catch {
          data = null;
        }
      }
      return { status: response.status, text, data };
    },
    {
      method,
      path,
      sendBody: hasBody,
      requestBody: options.body ?? null,
      headers: options.headers ?? {},
    },
  );
  return { status: raw.status, text: raw.text, data: raw.data as T | null };
}

export async function apiOk<T>(
  page: Page,
  method: string,
  path: string,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<T> {
  const response = await browserApi<T>(page, method, path, options);
  if (response.status < 200 || response.status >= 300) {
    throw new Error(`API ${method} ${path} -> ${response.status}: ${response.text.slice(0, 500)}`);
  }
  if (response.data === null) {
    throw new Error(
      `API ${method} ${path} -> ${response.status} with non-JSON body: ${response.text.slice(0, 500)}`,
    );
  }
  return response.data;
}

export async function apiExpect(
  page: Page,
  method: string,
  path: string,
  expectedStatus: number,
  options: { body?: unknown; headers?: Record<string, string> } = {},
): Promise<BrowserApiResponse<unknown>> {
  const response = await browserApi(page, method, path, options);
  if (response.status !== expectedStatus) {
    throw new Error(
      `API ${method} ${path}: expected ${expectedStatus}, got ${response.status}: ${response.text.slice(0, 500)}`,
    );
  }
  return { status: response.status, data: response.data, text: response.text };
}

/** Establish the local admin session through browser-origin fetch before the app boots. */
export async function setupAccountViaApi(
  page: Page,
  origin: string,
  password: string = SMOKE_PASSWORD,
): Promise<void> {
  await page.goto(`${origin}/healthz`, { waitUntil: 'domcontentloaded' });
  const response = await browserApi<{ account?: { username?: string } }>(page, 'POST', '/auth/setup', {
    body: { username: SMOKE_USERNAME, ...(password ? { password } : {}) },
  });
  if (response.status !== 200 || response.data?.account?.username !== SMOKE_USERNAME) {
    throw new Error(`POST /auth/setup failed -> ${response.status}: ${response.text.slice(0, 500)}`);
  }
  const status = await apiOk<{ authenticated?: boolean }>(page, 'GET', '/auth/status');
  if (status.authenticated !== true) {
    throw new Error('browser session is not authenticated after /auth/setup');
  }
  // What the profile starts with: nothing.
  await apiOk(page, 'POST', '/library/templates/import', { body: { universes: [], characters: [], mode: 'skip' } });
}

/** Drive the first-account setup form through the real UI. */
export async function setupFirstAccountViaUI(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(/\/setup$/);
  await expect(page.locator('[data-view="auth"]')).toBeVisible();
  await expect(page.locator('[data-server-use]').getByRole('radio', { name: 'Just me' })).toBeChecked();
  await expect(page.locator('[data-reach-choice]').getByRole('radio', { name: 'Only this computer' })).toBeChecked();
  await page.locator('input[name="username"]').fill(SMOKE_USERNAME);
  await page.locator('input[name="password"]').fill(SMOKE_PASSWORD);
  await page.locator('input[name="confirm-password"]').fill(SMOKE_PASSWORD);
  await page.getByRole('button', { name: 'Create account', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  // Nothing came in unasked; the preselected default set does now.
  await expect(page.locator('[data-starter]')).toBeVisible();
  const universes = async () => (await apiOk<{ universes: unknown[] }>(page, 'GET', '/universes')).universes.length;
  expect(await universes()).toBe(0);
  await page.locator('[data-starter-skip]').click();
  await expect(page.locator('[data-starter-connection]')).toBeVisible();
  await page.locator('[data-starter-skip]').click();
  await page.locator('[data-starter-submit]').click();
  await expect(page.locator('[data-starter]')).toHaveCount(0);
  expect(await universes()).toBeGreaterThan(0);
  await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
}

export async function loginViaUI(
  page: Page,
  origin: string,
  password: string = SMOKE_PASSWORD,
): Promise<void> {
  await page.goto(`${origin}/login`, { waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-view="auth"]')).toBeVisible();
  await page.locator('input[name="username"]').fill(SMOKE_USERNAME);
  await page.locator('input[name="password"]').fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
}

/** Seed secret -> stub API -> chat connection -> profile adaptive/profile default -> universe -> chat. */
export async function seedStubWorld(page: Page, stub: StubProvider): Promise<SeededWorld> {
  await apiOk(page, 'PUT', '/secrets/skprov', { body: { value: 'sk-prov' } });
  const api = await apiOk<{ api: { id: string } }>(page, 'POST', '/apis', {
    body: {
      name: 'Smoke API',
      protocol: 'openai',
      base_url: `${stub.url}/v1`,
      endpoint_mode: 'api',
      auth_mode: 'bearer',
      secret_name: 'skprov',
      max_concurrency: 1,
    },
  });
  const connection = await apiOk<{ connection: { id: string } }>(page, 'POST', '/connections', {
    body: {
      name: 'Smoke Connection',
      type: 'chat',
      api_id: api.api.id,
      model: STUB_MODEL,
      context_size: 8192,
      max_concurrency: 1,
    },
  });
  const profile = await apiOk<{ revision: number }>(page, 'GET', '/profile/config');
  await apiOk(page, 'PATCH', '/profile/config', {
    body: {
      expected_revision: profile.revision,
      patch: {
        'generation.adaptive.initial_cooldown_secs': 0,
        'generation.adaptive.max_cooldown_secs': 0,
        'generation.adaptive.max_retry_wait_secs': 0,
        'chat.connection_id': connection.connection.id,
      },
    },
  });
  const universe = await apiOk<{ universe: { id: string } }>(page, 'POST', '/universes', {
    body: {
      name: 'Smoke World',
      data: { scenarios: [{ name: 'Harbor', greetings: ['Gulls wake the pier.'] }] },
    },
  });
  const chat = await apiOk<{ chat: ChatSummary }>(page, 'POST', '/chats', {
    body: {
      name: 'Smoke Chat',
      universe_id: universe.universe.id,
      scenario: '',
      connection_id: connection.connection.id,
      promptbook_refs: [],
    },
  });
  return {
    connectionId: connection.connection.id,
    universeId: universe.universe.id,
    chatId: chat.chat.id,
    chatRevision: chat.chat.revision,
  };
}

export async function createSmokeChat(
  page: Page,
  world: SeededWorld,
  name: string,
): Promise<ChatSummary> {
  const created = await apiOk<{ chat: ChatSummary }>(page, 'POST', '/chats', {
    body: {
      name,
      universe_id: world.universeId,
      scenario: '',
      connection_id: world.connectionId,
      promptbook_refs: [],
    },
  });
  return created.chat;
}

export async function gotoChat(page: Page, origin: string, chatId: string): Promise<void> {
  await page.goto(`${origin}/chat/${chatId}`, { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL(new RegExp(`/chat/${escapeRegExp(chatId)}$`));
  await expect(page.getByRole('log', { name: 'Chat history' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message text' })).toBeVisible();
}

export async function openChatFromList(
  page: Page,
  origin: string,
  chatId: string,
  name: string,
): Promise<void> {
  await page.goto(`${origin}/`, { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
  const row = page.locator('[data-chats-list] [data-chat-card]').filter({ hasText: name });
  await expect(row).toBeVisible();
  await row.getByText(name, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`/chat/${escapeRegExp(chatId)}$`));
  await expect(page.getByRole('log', { name: 'Chat history' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message text' })).toBeVisible();
}

export async function sendChatMessage(page: Page, text: string): Promise<void> {
  const composer = page.getByRole('textbox', { name: 'Message text' });
  const primary = page.locator('[data-composer-primary]');
  await composer.fill(text);
  await expect(composer).toHaveValue(text);
  await expect(primary).toBeEnabled();
  await expect(primary).toHaveText('Send');
  await primary.click();
}

export async function getChatState(page: Page, chatId: string): Promise<ChatStateResponse> {
  return apiOk(page, 'GET', `/chats/${encodeURIComponent(chatId)}/state`);
}

export async function getChatRows(page: Page, chatId: string): Promise<ChatRow[]> {
  const response = await apiOk<{ rows: ChatRow[] }>(
    page,
    'GET',
    `/chats/${encodeURIComponent(chatId)}/rows`,
  );
  return response.rows;
}

export async function waitForRows(page: Page, chatId: string, count: number): Promise<ChatRow[]> {
  let rows: ChatRow[] = [];
  await expect
    .poll(
      async () => {
        const state = await getChatState(page, chatId);
        rows = state.rows;
        return state.rows.length;
      },
      { timeout: 15_000 },
    )
    .toBe(count);
  return rows;
}

export async function waitForActiveJob(page: Page, chatId: string): Promise<JobResponse> {
  let found: JobResponse | null = null;
  await expect
    .poll(
      async () => {
        const state = await getChatState(page, chatId);
        found = state.jobs.find((job) => job.state === 'running') ?? null;
        return found ? found.id : '';
      },
      { timeout: 15_000 },
    )
    .not.toBe('');
  if (!found) throw new Error(`no running job found for chat ${chatId}`);
  return found;
}

export async function waitForJobState(
  page: Page,
  jobId: string,
  expectedState: string,
): Promise<JobResponse> {
  let current: JobResponse | null = null;
  await expect
    .poll(
      async () => {
        const response = await browserApi<JobResponse>(
          page,
          'GET',
          `/jobs/${encodeURIComponent(jobId)}`,
        );
        current = response.status === 200 ? response.data : null;
        return current?.state ?? `status:${response.status}`;
      },
      { timeout: 15_000 },
    )
    .toBe(expectedState);
  if (!current) throw new Error(`job ${jobId} not returned by GET /jobs/{id}`);
  return current;
}

export async function expectCommittedRowText(
  page: Page,
  rowId: string,
  expected: string,
): Promise<void> {
  const row = page.locator(`[data-row-id="${rowId}"]`);
  await expect(row).toBeVisible();
  // Versions beside the one shown are there too, out of sight.
  const prose = row.locator('[data-markdown-prose]:not([data-swipe-page="near"] *)').first();
  await expect
    .poll(async () => normalizeText(await prose.innerText()), { timeout: 10_000 })
    .toBe(expected);
}

export function parseSseFrames(text: string): SseFrame[] {
  const frames: SseFrame[] = [];
  for (const block of text.split(/\r?\n\r?\n/)) {
    const lines = block.split(/\r?\n/);
    let id = '';
    let event = '';
    const dataLines: string[] = [];
    for (const line of lines) {
      if (line === '' || line.startsWith(':')) continue;
      const colon = line.indexOf(':');
      const field = colon < 0 ? line : line.slice(0, colon);
      let value = colon < 0 ? '' : line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
      if (field === 'id') id = value;
      else if (field === 'event') event = value;
      else if (field === 'data') dataLines.push(value);
    }
    if (event === '' && dataLines.length === 0) continue;
    let data: unknown = null;
    if (dataLines.length > 0) {
      const raw = dataLines.join('\n');
      try {
        data = JSON.parse(raw) as unknown;
      } catch {
        data = raw;
      }
    }
    frames.push({ id, event, data });
  }
  return frames;
}

export async function readJobEventFrames(page: Page, jobId: string): Promise<SseFrame[]> {
  const response = await page.evaluate(
    async (id: string) => {
      const res = await fetch(`/jobs/${encodeURIComponent(id)}/events`, {
        headers: { Accept: 'text/event-stream' },
        credentials: 'same-origin',
      });
      const text = await res.text();
      return { status: res.status, text };
    },
    jobId,
  );
  if (response.status !== 200) {
    throw new Error(
      `GET /jobs/${jobId}/events -> ${response.status}: ${response.text.slice(0, 500)}`,
    );
  }
  return parseSseFrames(response.text);
}

export function snapshotFromFrames(frames: SseFrame[]): Record<string, unknown> {
  const frame = frames.find((item) => item.event === 'snapshot');
  if (
    !frame ||
    frame.data === null ||
    typeof frame.data !== 'object' ||
    Array.isArray(frame.data)
  ) {
    throw new Error('job events missing a snapshot frame');
  }
  return frame.data as Record<string, unknown>;
}

export async function openDeleteChatDialog(page: Page): Promise<Locator> {
  await page.locator('[data-chat-main-bar] [data-chat-menu-trigger]').click();
  await page.getByRole('menuitem', { name: 'Delete chat', exact: true }).click();
  const dialog = page
    .locator('[role="dialog"]')
    .filter({ has: page.locator('[data-confirm-dialog-confirm]') });
  await expect(dialog).toBeVisible();
  return dialog;
}
