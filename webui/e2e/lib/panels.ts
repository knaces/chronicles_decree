// Shared helpers for the P6 Phase 2 surface parity specs (ui-cutover.md 6.3):
// rail/window row setup, request logging, and REST cleanup for state isolation.
import type { Page, Request } from "@playwright/test";
import { expect } from "../fixtures";
import type { E2EServer } from "../fixtures";
import { apiJson, deleteUIState, gotoChat, gotoReady, readUIState, writeUIState } from "./harness";

export interface SavedRow {
  present: boolean;
  value: unknown;
}

/** Snapshot one UI-state row for restore after a test. */
export async function saveRow(
  server: E2EServer,
  namespace: string,
  key: string,
  scope = "ui",
): Promise<SavedRow> {
  const row = await readUIState(server, namespace, key, scope);
  return row === null ? { present: false, value: null } : { present: true, value: row.value };
}

/** Restore one row: rewrite the prior value, or delete the row when absent. */
export async function restoreRow(
  server: E2EServer,
  namespace: string,
  key: string,
  saved: SavedRow,
  scope = "ui",
): Promise<void> {
  if (!saved.present) {
    try {
      await deleteUIState(server, namespace, key, scope);
    } catch {
      // The row was never created; a delete of an absent row is a no-op.
    }
    return;
  }
  await writeUIState(server, namespace, key, saved.value, scope);
}

export function railKey(kind: string, chatId: string | number): string {
  return `${kind}@chat:${chatId}`;
}

export interface RailSetup {
  left?: readonly string[];
  right?: readonly string[];
  activeLeft?: string;
  activeRight?: string;
}

function railOrder(chatId: string | number, kinds: readonly string[]): string[] {
  return kinds.map((kind) => (kind.includes("@") ? kind : railKey(kind, chatId)));
}

function activeId(order: readonly string[], active: string | undefined, fallback: string): string {
  if (active === undefined) return order.includes(fallback) ? fallback : (order[0] ?? "");
  if (order.includes(active)) return active;
  const keyed = order.find((entry) => entry.startsWith(`${active}@`));
  return keyed ?? (order.includes(fallback) ? fallback : (order[0] ?? ""));
}

/** The default rail placement (ui-remaining-surfaces.md 6): left party/lore/queue, right notifications/media. */
export function railRowValue(chatId: string | number, setup: RailSetup = {}): Record<string, unknown> {
  const leftKinds = setup.left ?? ["party", "lore", "queue"];
  const rightKinds = setup.right ?? ["notifications", "media"];
  const leftOrder = railOrder(chatId, leftKinds);
  const rightOrder = railOrder(chatId, rightKinds);
  return {
    rails: {
      left: {
        order: leftOrder,
        active: activeId(leftOrder, setup.activeLeft, railKey("party", chatId)),
        pinned: [],
      },
      right: {
        order: rightOrder,
        active: activeId(rightOrder, setup.activeRight, railKey("notifications", chatId)),
        pinned: [],
      },
    },
    seeded: true,
  };
}

export interface PanelSession {
  restore(): Promise<void>;
}

export interface OpenPanelOptions extends RailSetup {
  /** "chat" waits for stream + composer; "ready" waits only for host + shell. */
  wait?: "chat" | "ready";
  /** Open the chat with the seeded rail row; default true. */
  navigate?: boolean;
  /** Optional surface window keys seeded open in `windows/registry`. */
  windows?: readonly string[];
}

/**
 * Seeds `tabs/rails` (and snapshots `windows/registry` so window openers can
 * restore) and opens the fixture chat. Always call `session.restore()` in a
 * finally block.
 */
export async function openPanelSession(
  page: Page,
  server: E2EServer,
  chatId: string | number,
  options: OpenPanelOptions = {},
): Promise<PanelSession> {
  const savedRails = await saveRow(server, "tabs", "rails");
  const savedWindows = await saveRow(server, "windows", "registry");
  await writeUIState(server, "tabs", "rails", railRowValue(chatId, options));

  const restore = async (): Promise<void> => {
    await restoreRow(server, "windows", "registry", savedWindows);
    await restoreRow(server, "tabs", "rails", savedRails);
  };

  try {
    if (options.navigate !== false) {
      if (options.wait === "chat") await gotoChat(page, server, String(chatId));
      else await gotoReady(page, server.uiUrl(`chat/${encodeURIComponent(String(chatId))}`));
    }
  } catch (error) {
    await restore();
    throw error;
  }
  return { restore };
}

/** Waits for a surface root, and optionally its ready boundary. */
export async function expectSurface(
  page: Page,
  kind: string,
  options: { ready?: boolean; timeout?: number } = {},
): Promise<void> {
  await expect(page.locator(`[data-ui-surface="${kind}"]`).first()).toBeVisible({
    timeout: options.timeout ?? 10_000,
  });
  if (options.ready !== false) {
    await expect(page.locator(`[data-ui-surface="${kind}"][data-ui-ready="surface"]`).first()).toHaveCount(1, {
      timeout: options.timeout ?? 10_000,
    });
  }
}

export interface LoggedRequest {
  method: string;
  pathname: string;
  search: string;
  url: string;
  body?: unknown;
}

function parseBody(request: Request): unknown {
  if (request.method() === "GET" || request.method() === "HEAD") return undefined;
  const raw = request.postData();
  if (raw === null || raw.trim() === "") return undefined;
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    return raw;
  }
}

/** Records every request the page issues (method, pathname, query, JSON body). */
export function recordRequests(page: Page): LoggedRequest[] {
  const entries: LoggedRequest[] = [];
  page.on("request", (request) => {
    const url = new URL(request.url());
    entries.push({
      method: request.method(),
      pathname: url.pathname,
      search: url.search,
      url: request.url(),
      body: parseBody(request),
    });
  });
  return entries;
}

export async function listParty(
  server: E2EServer,
  chatId: string | number,
): Promise<Array<{ id: number; persona: number; config?: unknown }>> {
  const body = await apiJson<{ party: Array<{ id: number; persona: number; config?: unknown }> }>(
    server,
    "GET",
    `/chats/${chatId}/party`,
  );
  return body.party ?? [];
}

export async function waitJobState(
  server: E2EServer,
  chatId: string | number,
  jobId: string,
  states: readonly string[],
  timeoutMs = 15_000,
): Promise<{ state: string; [key: string]: unknown }> {
  const deadline = Date.now() + timeoutMs;
  let last: { state?: string } | null = null;
  while (Date.now() < deadline) {
    try {
      const body = await apiJson<{ job?: { state?: string } }>(
        server,
        "GET",
        `/chats/${chatId}/jobs/${encodeURIComponent(jobId)}`,
      );
      last = body.job ?? null;
      if (last && typeof last.state === "string" && states.includes(last.state)) {
        return last as { state: string; [key: string]: unknown };
      }
    } catch {
      // 404 means the job left the live set; treat as terminal for cleanup.
      if (states.includes("gone")) return { state: "gone" };
    }
    await new Promise((resolve) => setTimeout(resolve, 60));
  }
  throw new Error(
    `job ${jobId} on chat ${chatId} did not reach ${states.join("|")}: ${JSON.stringify(last)}`,
  );
}

export async function cancelJobQuiet(
  server: E2EServer,
  chatId: string | number,
  jobId: string,
): Promise<void> {
  try {
    await apiJson(server, "POST", `/chats/${chatId}/jobs/${encodeURIComponent(jobId)}/cancel`);
  } catch {
    // Already terminal (404) or raced with completion.
  }
}

export async function deleteImageQuiet(
  server: E2EServer,
  chatId: string | number,
  imageId: number,
): Promise<void> {
  try {
    await apiJson(server, "DELETE", `/chats/${chatId}/images/${imageId}`);
  } catch {
    // Already gone.
  }
}

/** Cancels live jobs, waits for terminal state, then removes created images. */
export async function cleanupCreatedWork(
  server: E2EServer,
  chatId: string | number,
  jobIds: readonly string[],
  imageIds: readonly number[],
): Promise<void> {
  for (const jobId of jobIds) await cancelJobQuiet(server, chatId, jobId);
  for (const jobId of jobIds) {
    try {
      await waitJobState(server, chatId, jobId, ["done", "error", "cancelled"], 10_000);
    } catch {
      // Best-effort cleanup; do not mask the test failure.
    }
  }
  for (const imageId of imageIds) await deleteImageQuiet(server, chatId, imageId);
}

export async function sendComposerCommand(
  page: Page,
  text: string,
): Promise<{ status: number; body: { job?: { id?: string }; image?: { id?: number } } }> {
  const input = page.locator("[data-composer-input]");
  await expect(input).toHaveCount(1);
  const responsePromise = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      response.request().method() === "POST" &&
      /^\/chats\/\d+\/images$/.test(url.pathname)
    );
  });
  // The shell currently collapses its centre to a narrow column
  // (visual-shell.spec DEFECT), so the composer can sit outside the clipped
  // viewport. Drive the real textarea handlers directly instead of relying on
  // Playwright's visible-action scroll and click.
  await input.evaluate((element, value) => {
    const textarea = element as HTMLTextAreaElement;
    const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")?.set;
    setter?.call(textarea, value);
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
  }, text);
  await expect(page.locator('[data-composer-control="mode"]')).toHaveAttribute(
    "data-composer-mode",
    "command",
  );
  await input.evaluate((element) => {
    element.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        code: "Enter",
        bubbles: true,
        cancelable: true,
      }),
    );
  });
  const response = await responsePromise;
  const body = (await response.json().catch(() => ({}))) as {
    job?: { id?: string };
    image?: { id?: number };
  };
  return { status: response.status(), body };
}

export interface WindowSession {
  restore(): Promise<void>;
}

export async function openWindowSession(
  page: Page,
  server: E2EServer,
  chatId: string | number,
  keys: readonly string[],
  options: { wait?: "chat" | "ready"; setup?: RailSetup } = {},
): Promise<WindowSession> {
  const savedRails = await saveRow(server, "tabs", "rails");
  const savedWindows = await saveRow(server, "windows", "registry");
  const open = [...new Set(keys)];
  const host: Record<string, "window"> = {};
  for (const key of open) host[key] = "window";
  await writeUIState(server, "tabs", "rails", railRowValue(chatId, options.setup ?? {}));
  await writeUIState(server, "windows", "registry", { open, host });

  const restore = async (): Promise<void> => {
    await restoreRow(server, "windows", "registry", savedWindows);
    await restoreRow(server, "tabs", "rails", savedRails);
  };
  try {
    if (options.wait === "chat") await gotoChat(page, server, String(chatId));
    else await gotoReady(page, server.uiUrl(`chat/${encodeURIComponent(String(chatId))}`));
  } catch (error) {
    await restore();
    throw error;
  }
  return { restore };
}

export interface RailSession {
  restore(): Promise<void>;
}

/**
 * Opens the app's real popout window route `/window/<kind>?chat=<id>` with the
 * given keys seeded in `windows/registry`. The popout document mounts no shell
 * or chat page, so a surface's own reads are the only requests issued.
 */
export async function openPopoutWindow(
  page: Page,
  server: E2EServer,
  kind: string,
  chatId: string | number,
  keys: readonly string[],
  setup: RailSetup = {},
): Promise<WindowSession> {
  const savedRails = await saveRow(server, "tabs", "rails");
  const savedWindows = await saveRow(server, "windows", "registry");
  const open = [...new Set(keys)];
  const host: Record<string, "window"> = {};
  for (const key of open) host[key] = "window";
  await writeUIState(server, "tabs", "rails", railRowValue(chatId, setup));
  await writeUIState(server, "windows", "registry", { open, host });
  const restore = async (): Promise<void> => {
    await restoreRow(server, "windows", "registry", savedWindows);
    await restoreRow(server, "tabs", "rails", savedRails);
  };
  try {
    await gotoReady(
      page,
      server.uiUrl(`window/${encodeURIComponent(kind)}?chat=${encodeURIComponent(String(chatId))}`),
    );
  } catch (error) {
    await restore();
    throw error;
  }
  return { restore };
}

/** Ensures one rail is visible: directly in the wide shell, or via its drawer toggle in overlay. */
export async function showRail(page: Page, side: "left" | "right"): Promise<void> {
  const rail = page.locator(`[data-ui-surface="rail-${side}"]`);
  if ((await rail.count()) > 0 && (await rail.first().isVisible())) return;
  const toggle = page.getByRole("button", {
    name: new RegExp(`^(Open|Expand) ${side} rail$`),
  });
  await expect(toggle.first()).toBeVisible();
  await toggle.first().click();
  await expect(rail.first()).toBeVisible();
}

export async function openRailSession(
  page: Page,
  server: E2EServer,
  chatId: string | number,
  side: "left" | "right",
  setup: RailSetup,
  options: { wait?: "chat" | "ready"; windows?: readonly string[] } = {},
): Promise<RailSession> {
  const savedRails = await saveRow(server, "tabs", "rails");
  const savedWindows = await saveRow(server, "windows", "registry");
  await writeUIState(server, "tabs", "rails", railRowValue(chatId, setup));
  if (options.windows !== undefined && options.windows.length > 0) {
    const open = [...new Set(options.windows)];
    const host: Record<string, "window"> = {};
    for (const key of open) host[key] = "window";
    await writeUIState(server, "windows", "registry", { open, host });
  }
  const restore = async (): Promise<void> => {
    await restoreRow(server, "windows", "registry", savedWindows);
    await restoreRow(server, "tabs", "rails", savedRails);
  };
  try {
    if (options.wait === "chat") await gotoChat(page, server, String(chatId));
    else await gotoReady(page, server.uiUrl(`chat/${encodeURIComponent(String(chatId))}`));
    await showRail(page, side);
  } catch (error) {
    await restore();
    throw error;
  }
  return { restore };
}
