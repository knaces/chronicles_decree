// ui-cutover.md sec. 6.4 context + ui-remaining-surfaces.md 9.8 (P5.4b):
// read-only payload inspector, budget meter and lore activations, explicit
// Refresh only (no focus refetch), no compression writer, the compression
// footer link to chat-settings, and the state kit.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  apiJson,
  gotoChat,
  readUIState,
} from "./lib/harness";
import {
  chatSettingsKey,
  contextKey,
  exactApiPath,
  expectWindowReady,
  requestUrl,
  seedWindows,
  trackRequests,
} from "./lib/readers";

interface ContextBlockLike {
  section: string;
  source: string;
  name?: string;
  role?: string;
  tokens: number;
  text: string;
}

interface ContextPayloadLike {
  kind?: string;
  blocks: ContextBlockLike[];
  main?: ContextBlockLike[];
  prefix_hash?: string;
  main_key?: string;
  total_tokens: number;
  max_window: number;
  budget?: {
    mode: string;
    at: number;
    [key: string]: unknown;
  };
  lore_baked_tokens?: number;
  lore_budget?: number;
  lore_dropped?: string[];
  lore_warning?: string;
  rebuild_turns: number;
  turns_since_rebuild: number;
}

const CONTEXT_SCOPE = (key: string) =>
  `[data-ui-surface="window:${key}"] [data-ui-surface="context"]`;

async function mountContextInApp(
  page: Page,
  server: E2EServer,
  chatId: string,
): Promise<{ key: string; restore: () => Promise<void> }> {
  const key = contextKey(chatId);
  const restore = await seedWindows(server, { [key]: "window" });
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    await expect(page.locator(CONTEXT_SCOPE(key))).toHaveCount(1);
    return { key, restore };
  } catch (error) {
    await restore();
    throw error;
  }
}

async function waitContextReady(page: Page, key: string, timeout = 10_000): Promise<void> {
  await expect(
    page.locator(`${CONTEXT_SCOPE(key)} [data-ui-ready="surface"]`),
  ).toHaveCount(1, { timeout });
}

async function fieldValue(scope: Locator, name: string): Promise<string> {
  const text = await scope
    .locator(`[data-ui-context-field="${name}"] > span`)
    .nth(1)
    .textContent();
  return (text ?? "").trim();
}

function digitsOnly(value: string): string {
  return value.replace(/[,\s]/g, "");
}

test.describe("context surface", () => {
  test("renders the read-only identity, budget, lore, and block payload from one read", async ({
    page,
    server,
    chatId,
  }) => {
    const payload = await apiJson<ContextPayloadLike>(
      server,
      "GET",
      `/chats/${chatId}/context`,
    );
    const contextReads = trackRequests(
      page,
      (request) =>
        request.method() === "GET" &&
        requestUrl(request).pathname === `/chats/${chatId}/context`,
    );
    const nonGetChat = trackRequests(
      page,
      (request) =>
        !["GET", "HEAD", "OPTIONS"].includes(request.method()) &&
        requestUrl(request).pathname.startsWith(`/chats/${chatId}`),
    );
    const { key, restore } = await mountContextInApp(page, server, chatId);
    try {
      await waitContextReady(page, key);
      const scope = page.locator(CONTEXT_SCOPE(key));

      // Identity / scope summary fields mirror the payload.
      const identity = scope.locator('[data-ui-context-section="identity"]');
      await expect(identity).toHaveCount(1);
      expect(await fieldValue(scope, "kind")).toBe(payload.kind ?? "-");
      expect(await fieldValue(scope, "prefix_hash")).toBe(payload.prefix_hash ?? "-");
      expect(await fieldValue(scope, "main_key")).toBe(payload.main_key ?? "-");
      expect(await fieldValue(scope, "rebuild_turns")).toBe(String(payload.rebuild_turns));
      expect(await fieldValue(scope, "turns_since_rebuild")).toBe(
        String(payload.turns_since_rebuild),
      );

      // Budget meter: report or absent, always with the envelope token total.
      const budgetSection = scope.locator('[data-ui-context-section="budget"]');
      await expect(budgetSection).toHaveCount(1);
      const meter = budgetSection.locator("[data-ui-context-budget]");
      await expect(meter).toHaveAttribute(
        "data-ui-context-budget",
        payload.budget === undefined ? "absent" : "report",
      );
      await expect(meter.locator("[data-ui-context-budget-total]")).toHaveAttribute(
        "data-ui-context-budget-total",
        String(payload.total_tokens),
      );
      if (payload.budget === undefined) {
        await expect(meter).toContainText("No budget report");
      } else {
        for (const group of ["used", "targets", "hard"]) {
          await expect(meter.locator(`[data-ui-context-budget-group="${group}"]`)).toHaveCount(1);
        }
        await expect(
          meter.locator('[data-ui-context-budget-row="targets:at"] [data-ui-context-budget-value]'),
        ).toHaveAttribute("data-ui-context-budget-value", String(payload.budget.at));
        await expect(meter.locator("[data-ui-context-budget-mode]")).toContainText(
          `mode ${payload.budget.mode}`,
        );
      }

      // Lore activations and warnings.
      const lore = scope.locator('[data-ui-context-section="lore"]');
      await expect(lore).toHaveCount(1);
      expect(digitsOnly(await fieldValue(scope, "lore_baked_tokens"))).toBe(
        String(payload.lore_baked_tokens ?? 0),
      );
      expect(digitsOnly(await fieldValue(scope, "lore_budget"))).toBe(
        String(payload.lore_budget ?? 0),
      );
      const dropped = payload.lore_dropped ?? [];
      expect(await fieldValue(scope, "lore_dropped")).toBe(
        dropped.length === 0 ? "-" : dropped.join(", "),
      );
      expect(await fieldValue(scope, "lore_warning")).toBe(payload.lore_warning ?? "-");

      // Block list: prompt order, also carrying the Main group.
      const totalBlocks = payload.blocks.length + (payload.main?.length ?? 0);
      const list = scope.locator("[data-ui-context-list]");
      await expect(list).toHaveAttribute(
        "data-ui-context-list",
        totalBlocks > 50 ? "virtual" : "plain",
      );
      if (totalBlocks <= 50) {
        await expect(scope.locator("[data-ui-context-block]")).toHaveCount(totalBlocks);
      }
      await expect(scope.locator('[data-ui-context-section="blocks"]')).toContainText(
        `Blocks (${payload.blocks.length})`,
      );
      if ((payload.main?.length ?? 0) > 0) {
        await expect(scope.locator('[data-ui-context-section="main"]')).toContainText(
          `Main (${payload.main?.length ?? 0})`,
        );
      }
      if (payload.blocks.length > 0) {
        await expect(
          scope.locator("[data-ui-context-block]").first().locator(
            '[data-ui-context-block-chip="section"]',
          ),
        ).toHaveText(payload.blocks[0].section);
      }

      // Read-only: only refresh, block expand, and the compression settings link
      // are controls; no form fields and no write requests.
      const controls = await scope.evaluate((root) => {
        const buttons = Array.from(root.querySelectorAll("button"));
        const allowed = buttons.filter(
          (button) =>
            button.hasAttribute("data-ui-context-refresh") ||
            button.hasAttribute("data-ui-context-compression") ||
            button.hasAttribute("data-ui-context-block-expand"),
        );
        return {
          total: buttons.length,
          allowed: allowed.length,
          inputs: root.querySelectorAll("input, textarea, select, [contenteditable='true']")
            .length,
        };
      });
      expect(controls.total).toBe(controls.allowed);
      expect(controls.inputs).toBe(0);
      await expect.poll(() => contextReads.length).toBe(1);
      expect(nonGetChat).toHaveLength(0);
    } finally {
      await restore();
    }
  });

  test("expands a long payload block in place without any write", async ({
    page,
    server,
    chatId,
  }) => {
    const longText = `${"x".repeat(180)}TAIL-MARKER`;
    const payload: ContextPayloadLike = {
      kind: "scene",
      blocks: [
        {
          section: "instruct",
          source: "instruction",
          name: "style",
          role: "system",
          tokens: 120,
          text: longText,
        },
      ],
      main: [
        {
          section: "volatile",
          source: "chat-turn",
          role: "assistant",
          tokens: 10,
          text: "newest reply",
        },
      ],
      prefix_hash: "hash-expand",
      main_key: "main-expand",
      total_tokens: 130,
      max_window: 4096,
      rebuild_turns: 2,
      turns_since_rebuild: 1,
    };
    await page.route(exactApiPath(`/chats/${chatId}/context`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({ json: payload });
    });
    const nonGetChat = trackRequests(
      page,
      (request) =>
        !["GET", "HEAD", "OPTIONS"].includes(request.method()) &&
        requestUrl(request).pathname.startsWith(`/chats/${chatId}`),
    );
    const { key, restore } = await mountContextInApp(page, server, chatId);
    try {
      await waitContextReady(page, key);
      const scope = page.locator(CONTEXT_SCOPE(key));
      const block = scope.locator('[data-ui-context-block-key^="instruct:style:"]');
      await expect(block).toHaveCount(1);
      const text = block.locator("[data-ui-context-block-text]");
      await expect(text).toHaveAttribute("data-ui-context-block-text", "preview");
      await expect(text).not.toContainText("TAIL-MARKER");
      await block.locator("[data-ui-context-block-expand]").click();
      await expect(text).toHaveAttribute("data-ui-context-block-text", "full");
      await expect(text).toContainText("TAIL-MARKER");
      await block.locator("[data-ui-context-block-expand]").click();
      await expect(text).toHaveAttribute("data-ui-context-block-text", "preview");
      expect(nonGetChat).toHaveLength(0);
    } finally {
      await restore();
    }
  });

  test("refresh is explicit: focus/blur never refetches and Refresh adds exactly one GET", async ({
    page,
    server,
    chatId,
  }) => {
    const contextReads = trackRequests(
      page,
      (request) =>
        request.method() === "GET" &&
        requestUrl(request).pathname === `/chats/${chatId}/context`,
    );
    const { key, restore } = await mountContextInApp(page, server, chatId);
    try {
      await waitContextReady(page, key);
      const scope = page.locator(CONTEXT_SCOPE(key));
      await expect(scope.locator("[data-ui-context-asof]")).toContainText("as of");
      await expect.poll(() => contextReads.length).toBe(1);

      await page.evaluate(() => {
        window.dispatchEvent(new Event("blur"));
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
        document.dispatchEvent(new Event("visibilitychange"));
        window.dispatchEvent(new Event("focus"));
      });
      await scope.locator('[data-ui-context-section="identity"]').click();
      await page.waitForTimeout(800);
      expect(contextReads.length).toBe(1);

      await scope.locator("[data-ui-context-refresh]").click();
      await expect.poll(() => contextReads.length).toBe(2);
      await page.waitForTimeout(400);
      expect(contextReads.length).toBe(2);
      await expect(scope.locator("[data-ui-context-asof]")).toContainText("as of");
    } finally {
      await restore();
    }
  });

  test("the footer Compression link opens chat-settings at the compression tab, not a writer", async ({
    page,
    server,
    chatId,
  }) => {
    const settingsKey = chatSettingsKey(chatId);
    const nonGetChat = trackRequests(
      page,
      (request) =>
        !["GET", "HEAD", "OPTIONS"].includes(request.method()) &&
        requestUrl(request).pathname.startsWith(`/chats/${chatId}`),
    );
    const { key, restore } = await mountContextInApp(page, server, chatId);
    try {
      await waitContextReady(page, key);
      const scope = page.locator(CONTEXT_SCOPE(key));
      await expect(scope.locator("[data-ui-context-compression]")).toHaveText("Compression");
      await scope.locator("[data-ui-context-compression]").click();
      await expectWindowReady(page, settingsKey);
      await expect(
        page.locator(`[data-ui-surface="window:${settingsKey}"] [data-ui-surface="chat-settings"]`),
      ).toHaveCount(1, { timeout: 10_000 });
      await expect(
        page.locator(
          `[data-ui-surface="window:${settingsKey}"] [data-ui-chat-tab="compression"]`,
        ),
      ).toBeVisible({ timeout: 15_000 });
      await expect
        .poll(async () => {
          const row = await readUIState(server, "windows", "registry", "ui");
          const value = row?.value as { open?: unknown } | undefined;
          return Array.isArray(value?.open) && value.open.includes(settingsKey);
        })
        .toBe(true);
      expect(nonGetChat).toHaveLength(0);
    } finally {
      await restore();
    }
  });

  test("empty renders the no-payload copy", async ({ page, server, chatId }) => {
    const empty: ContextPayloadLike = {
      kind: "scene",
      blocks: [],
      main: [],
      total_tokens: 0,
      max_window: 4096,
      rebuild_turns: 0,
      turns_since_rebuild: 0,
    };
    await page.route(exactApiPath(`/chats/${chatId}/context`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({ json: empty });
    });
    const { key, restore } = await mountContextInApp(page, server, chatId);
    try {
      await waitContextReady(page, key);
      const scope = page.locator(CONTEXT_SCOPE(key));
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText(
        "No payload yet. Send a message or generate a reply.",
      );
      await expect(scope.locator("[data-ui-context-block]")).toHaveCount(0);
      await expect(scope.locator('[data-ui-context-section="identity"]')).toHaveCount(1);
    } finally {
      await restore();
    }
  });

  test("loading renders the Loading context skeleton before the payload", async ({
    page,
    server,
    chatId,
  }) => {
    const { key, restore } = await seedAndMountDeferred(page, server, chatId);
    try {
      const scope = page.locator(CONTEXT_SCOPE(key));
      await expect(scope.locator('[data-ui-state="loading"]')).toHaveAttribute(
        "aria-label",
        "Loading context",
      );
      await releaseContextGate();
      await waitContextReady(page, key);
      await expect(scope.locator("[data-ui-context-list]")).toHaveCount(1);
    } finally {
      await releaseContextGate();
      await restore();
    }
  });

  test("error shows Context could not be loaded and Retry recovers", async ({
    page,
    server,
    chatId,
  }) => {
    const contextReads = trackRequests(
      page,
      (request) =>
        request.method() === "GET" &&
        requestUrl(request).pathname === `/chats/${chatId}/context`,
    );
    let failing = true;
    await page.route(exactApiPath(`/chats/${chatId}/context`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      if (failing) {
        await route.fulfill({
          status: 500,
          json: { error: "context unavailable", code: "boom" },
        });
        return;
      }
      await route.continue();
    });
    const { key, restore } = await mountContextInApp(page, server, chatId);
    try {
      const scope = page.locator(CONTEXT_SCOPE(key));
      await expect(scope.locator('[data-ui-state="error"]')).toContainText(
        "Context could not be loaded",
        { timeout: 12_000 },
      );
      failing = false;
      await scope.getByRole("button", { name: "Retry", exact: true }).click();
      await waitContextReady(page, key);
      await expect(scope.locator("[data-ui-context-list]")).toHaveCount(1);
      expect(contextReads.length).toBeGreaterThanOrEqual(2);
    } finally {
      await restore();
    }
  });

  test("stale shows The context is out of date over the last known payload", async ({
    page,
    server,
    chatId,
  }) => {
    let failRefresh = false;
    await page.route(exactApiPath(`/chats/${chatId}/context`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      if (failRefresh) {
        await route.fulfill({
          status: 500,
          json: { error: "context unavailable", code: "boom" },
        });
        return;
      }
      await route.continue();
    });
    const { key, restore } = await mountContextInApp(page, server, chatId);
    try {
      await waitContextReady(page, key);
      const scope = page.locator(CONTEXT_SCOPE(key));
      failRefresh = true;
      await scope.locator("[data-ui-context-refresh]").click();
      await expect(scope.locator('[data-ui-state="error"]')).toContainText(
        "The context is out of date",
        { timeout: 12_000 },
      );
      await expect(scope.locator("[data-ui-context-list]")).toHaveCount(1);
      failRefresh = false;
      await scope.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(scope.locator('[data-ui-state="error"]')).toHaveCount(0, {
        timeout: 10_000,
      });
    } finally {
      await restore();
    }
  });
});

// Loading needs the route gate installed before navigation; these helpers keep
// that state local to the loading test without sharing a module-level gate.
let pendingRelease: (() => void) | null = null;

async function releaseContextGate(): Promise<void> {
  const release = pendingRelease;
  pendingRelease = null;
  release?.();
}

async function seedAndMountDeferred(
  page: Page,
  server: E2EServer,
  chatId: string,
): Promise<{ key: string; restore: () => Promise<void> }> {
  const key = contextKey(chatId);
  const restore = await seedWindows(server, { [key]: "window" });
  const gate = new Promise<void>((resolve) => {
    pendingRelease = resolve;
  });
  await page.route(exactApiPath(`/chats/${chatId}/context`), async (route) => {
    if (route.request().method() !== "GET") {
      await route.continue();
      return;
    }
    await gate;
    await route.continue().catch(() => {});
  });
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    await expect(page.locator(CONTEXT_SCOPE(key))).toHaveCount(1);
    return { key, restore };
  } catch (error) {
    await restore();
    throw error;
  }
}
