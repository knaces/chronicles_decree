// Shared helpers for the job-state visual baselines (ui-cutover.md 8.1, 8.2,
// 18 Phase 2; design spec 3.7). No app-react source is imported here.
//
// Determinism notes:
// - Card elapsed time is derived from server unix seconds. Live cards that are
//   re-rendered by the active-job poll fix the browser Date clock at the job's
//   server timestamp (page.clock.setFixedTime, timers stay real). Cards that
//   render before any poll/terminal write are captured only when they read
//   "0s"; the caller retries a fresh job otherwise.
// - The mock provider supports `?chunks=`/`?delay=` on the chat-completions
//   path. Patching connection `params.chat.path` holds a real text job open
//   long enough to capture running/streaming/paused/queued without touching
//   image paths: native images use `params.image.path` or the protocol's
//   default `rc.ChatPath`, never `params.chat.path`. Restored in `finally`.
// - The server's adaptive pool NetworkIssue flag is process-wide. A successful
//   image job clears it; tests that need a clean pool warm up one via REST and
//   cleanups that dirty it (`clearPoolOnDispose`) clear it before deleting the
//   scratch chat. Extra scratch chats let queue blockers stay out of the
//   captured chat's dock.
import type { Locator, Page } from "@playwright/test";
import { expect } from "../fixtures";
import type { E2EServer, FixtureMeta } from "../fixtures";
import { apiJson } from "./harness";
import {
  cloneJson,
  createScratchChat,
  deleteScratchChat,
  fixtureConnectionId,
  getConnectionConfig,
  patchConnectionConfig,
} from "./chat-flows";
import { cancelJobQuiet, waitJobState } from "./panels";
import { applyScheme, gotoChat } from "./visual";

export const JOB_VIEWPORT = { width: 1600, height: 1000 } as const;

/** Mock-provider chat path: two chunks, 8 s apart (the first delta is late). */
export const SLOW_CHAT_PATH = "/chat/completions?chunks=2&delay=8000";

export interface JobViewData {
  id: string;
  chat_id: number;
  kind: string;
  state: string;
  phase: string;
  created_at: number;
  started_at?: number;
  finished_at?: number;
  queue_position?: number;
  network_issue?: boolean;
  retry_after?: number;
  error?: string;
  prompt_text?: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function dockCard(page: Page, jobId: string): Locator {
  return page.locator(
    `[data-ui-surface="job-dock"] [data-ui-surface="job-card"][data-job-id="${jobId}"]`,
  );
}

export async function expectDockCard(page: Page, jobId: string): Promise<Locator> {
  const dock = page.locator('[data-ui-surface="job-dock"]');
  await expect(dock).toHaveAttribute("data-ui-ready", "surface");
  const card = dockCard(page, jobId);
  await expect(card).toHaveCount(1);
  return card;
}

export async function elapsedText(card: Locator): Promise<string> {
  const label = card.locator("[data-job-elapsed]");
  if ((await label.count()) === 0) return "";
  return ((await label.first().textContent()) ?? "").trim();
}

export async function dismissCard(card: Locator): Promise<void> {
  const dismiss = card.locator('[data-job-action="dismiss"]');
  await expect(dismiss).toHaveCount(1);
  await dismiss.evaluate((element) => (element as HTMLElement).click());
  await expect(card).toHaveCount(0);
}

export async function getJobView(
  server: E2EServer,
  chatId: number,
  jobId: string,
): Promise<JobViewData> {
  const body = await apiJson<{ job?: JobViewData }>(
    server,
    "GET",
    `/chats/${chatId}/jobs/${encodeURIComponent(jobId)}`,
  );
  if (!body.job) throw new Error(`visual-jobs: job ${jobId} not found`);
  return body.job;
}

export async function waitForJobView(
  server: E2EServer,
  chatId: number,
  jobId: string,
  predicate: (job: JobViewData) => boolean,
  timeoutMs = 10_000,
): Promise<JobViewData> {
  const deadline = Date.now() + timeoutMs;
  let last: JobViewData | null = null;
  while (Date.now() < deadline) {
    last = await getJobView(server, chatId, jobId);
    if (predicate(last)) return last;
    await sleep(15);
  }
  throw new Error(`visual-jobs: job ${jobId} did not match: ${JSON.stringify(last)}`);
}

/** Poller trigger: focus makes `startJobPolling` fetch the active list once. */
export async function refreshActiveJobs(page: Page, chatId: number): Promise<void> {
  const responsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "GET" &&
      url.pathname === `/chats/${chatId}/jobs` &&
      url.searchParams.get("state") === "active"
    );
  });
  await page.evaluate(() => {
    window.dispatchEvent(new Event("focus"));
  });
  await responsePromise;
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
}

export async function fixClockAt(page: Page, unixSeconds: number): Promise<void> {
  await page.clock.setFixedTime(unixSeconds * 1000);
}

/**
 * Merges a live job through the active-list poll, lets the per-job SSE stream
 * open and replay its history frames, then polls once more so the server
 * `JobView` (state/phaseLabel/queue_position/started_at) wins over the stale
 * `queued`/`start` history frames the reducer applies on subscribe.
 */
export async function mergeActiveJob(
  page: Page,
  chatId: number,
  jobId: string,
): Promise<void> {
  const eventsRequest = page
    .waitForRequest(
      (request) => {
        const url = new URL(request.url());
        return (
          request.method() === "GET" &&
          url.pathname === `/chats/${chatId}/jobs/${encodeURIComponent(jobId)}/events`
        );
      },
      { timeout: 2_000 },
    )
    .catch(() => null);
  await refreshActiveJobs(page, chatId);
  await eventsRequest;
  await page.waitForTimeout(80);
  await refreshActiveJobs(page, chatId);
}

/** REST POST /chats/{id}/images raw submit (no composer UI). */
export async function startRawImageJob(
  server: E2EServer,
  chatId: number,
  prompt: string,
): Promise<JobViewData> {
  const body = await apiJson<{ job?: JobViewData }>(
    server,
    "POST",
    `/chats/${chatId}/images`,
    { prompt, mode: "raw" },
  );
  if (!body.job || typeof body.job.id !== "string") {
    throw new Error(`visual-jobs: raw image submit returned ${JSON.stringify(body)}`);
  }
  return body.job;
}

/** REST POST /chats/{id}/reply (no composer UI). */
export async function startTextJob(
  server: E2EServer,
  chatId: number,
  text: string,
): Promise<JobViewData> {
  const body = await apiJson<{ job?: JobViewData }>(
    server,
    "POST",
    `/chats/${chatId}/reply`,
    { text },
  );
  if (!body.job || typeof body.job.id !== "string") {
    throw new Error(`visual-jobs: text submit returned ${JSON.stringify(body)}`);
  }
  return body.job;
}

/** One successful image job clears the process-wide pool NetworkIssue flag. */
export async function ensureCleanPool(server: E2EServer, chatId: number): Promise<void> {
  const job = await startRawImageJob(server, chatId, "visual pool warmup");
  await waitJobState(server, chatId, job.id, ["done"], 15_000);
}

/** One failing image job sets the shared pool NetworkIssue flag. */
export async function seedNetworkIssue(server: E2EServer, chatId: number): Promise<void> {
  const job = await startRawImageJob(server, chatId, "[fail] visual pool seed");
  await waitJobState(server, chatId, job.id, ["error"], 15_000);
}

export async function patchSlowChatPath(
  server: E2EServer,
  meta: FixtureMeta,
): Promise<() => Promise<void>> {
  const connectionId = fixtureConnectionId(meta);
  const original = await getConnectionConfig(server, connectionId);
  const next = cloneJson(original);
  const params = isRecord(next.params) ? (next.params as Record<string, unknown>) : {};
  const chat = isRecord(params.chat) ? cloneJson(params.chat as Record<string, unknown>) : {};
  chat.path = SLOW_CHAT_PATH;
  params.chat = chat;
  next.params = params;
  await patchConnectionConfig(server, connectionId, next);
  let restored = false;
  return async () => {
    if (restored) return;
    restored = true;
    await patchConnectionConfig(server, connectionId, original);
  };
}

export interface JobVisualHarness {
  readonly page: Page;
  readonly server: E2EServer;
  readonly chatId: number;
  readonly jobIds: string[];
  createExtraChat(name: string): Promise<number>;
  trackJob(chatId: number, jobId: string): void;
  dispose(): Promise<void>;
}

export interface JobVisualOptions {
  name: string;
  scheme: "dark" | "light" | "contrast";
  slowChat?: boolean;
  cleanPool?: boolean;
  seedNetworkIssue?: boolean;
  clearPoolOnDispose?: boolean;
}

export async function openJobHarness(
  page: Page,
  server: E2EServer,
  meta: FixtureMeta,
  options: JobVisualOptions,
): Promise<JobVisualHarness> {
  const restoreTheme = await applyScheme(server, options.scheme);
  let restoreConnection: (() => Promise<void>) | undefined;
  let chatId: number | null = null;
  const jobIds: string[] = [];
  const extraChats: number[] = [];
  const extraJobs: Array<{ chatId: number; jobId: string }> = [];
  const cleanup = async (): Promise<void> => {
    if (chatId !== null) {
      for (const jobId of jobIds) await cancelJobQuiet(server, chatId, jobId);
      for (const ref of extraJobs) await cancelJobQuiet(server, ref.chatId, ref.jobId);
      for (const jobId of jobIds) {
        await waitJobState(server, chatId, jobId, ["done", "error", "cancelled"], 15_000).catch(
          () => {},
        );
      }
      for (const ref of extraJobs) {
        await waitJobState(
          server,
          ref.chatId,
          ref.jobId,
          ["done", "error", "cancelled"],
          15_000,
        ).catch(() => {});
      }
      if (options.clearPoolOnDispose) {
        await ensureCleanPool(server, chatId).catch(() => {});
      }
      await deleteScratchChat(server, chatId);
    }
    for (const extra of extraChats) await deleteScratchChat(server, extra);
    if (restoreConnection) await restoreConnection().catch(() => {});
    await restoreTheme();
  };
  try {
    await page.setViewportSize(JOB_VIEWPORT);
    chatId = await createScratchChat(server, meta, options.name);
    if (options.cleanPool) await ensureCleanPool(server, chatId);
    if (options.seedNetworkIssue) await seedNetworkIssue(server, chatId);
    if (options.slowChat) restoreConnection = await patchSlowChatPath(server, meta);
    await gotoChat(page, server, String(chatId));
  } catch (error) {
    await cleanup().catch(() => {});
    throw error;
  }
  let disposed = false;
  return {
    page,
    server,
    chatId,
    jobIds,
    async createExtraChat(name: string): Promise<number> {
      const id = await createScratchChat(server, meta, name);
      extraChats.push(id);
      return id;
    },
    trackJob(ownerChatId: number, jobId: string): void {
      extraJobs.push({ chatId: ownerChatId, jobId });
    },
    async dispose() {
      if (disposed) return;
      disposed = true;
      await cleanup();
    },
  };
}
