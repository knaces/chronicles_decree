// ui-cutover.md sec. 6.4 turn-detail + ui-remaining-surfaces.md 9.7 (P5.4a):
// read-only row inspector, the landed section set (D-4a-8 moved payload rows
// to the Context inspector), per-turn instance keys coexisting, "Open in
// stream", the stale badge, and the state kit.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  gotoChat,
  readUIState,
  skipUnlessFixture,
} from "./lib/harness";
import {
  exactApiPath,
  expectWindowReady,
  fetchTurnRow,
  historyKey,
  isBoundaryRow,
  listOpeners,
  listTurnRows,
  requestUrl,
  sampleStreamTurn,
  seedWindows,
  trackRequests,
  turnDetailKey,
  waitForStreamTurnRevealed,
  waitStreamStable,
} from "./lib/readers";
import type { ApiTurn } from "./lib/readers";

const DETAIL_SCOPE = (key: string) =>
  `[data-ui-surface="window:${key}"] [data-ui-surface="turn-detail"]`;

async function mountTurnDetailInApp(
  page: Page,
  server: E2EServer,
  chatId: string,
  key: string,
): Promise<() => Promise<void>> {
  const restore = await seedWindows(server, { [key]: "window" });
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    await expect(page.locator(DETAIL_SCOPE(key))).toHaveCount(1);
    return restore;
  } catch (error) {
    await restore();
    throw error;
  }
}

async function waitDetailContent(page: Page, key: string, timeout = 10_000): Promise<void> {
  await expect(page.locator(`${DETAIL_SCOPE(key)} [data-ui-turn-content]`)).toHaveCount(1, {
    timeout,
  });
}

test.describe("turn-detail surface", () => {
  test("is read-only and renders the landed overview, sections, and raw JSON", async ({
    page,
    server,
    chatId,
  }) => {
    const opener = (await listOpeners(server, chatId))[0];
    expect(opener).toBeDefined();
    const key = turnDetailKey(chatId, opener.id);
    const row = await fetchTurnRow(server, chatId, opener.id);
    const patchOrDelete = trackRequests(
      page,
      (request) =>
        ["PATCH", "DELETE"].includes(request.method()) &&
        requestUrl(request).pathname.startsWith(`/chats/${chatId}`),
    );
    const nonGetChat = trackRequests(
      page,
      (request) =>
        !["GET", "HEAD", "OPTIONS"].includes(request.method()) &&
        requestUrl(request).pathname.startsWith(`/chats/${chatId}`),
    );
    const restore = await mountTurnDetailInApp(page, server, chatId, key);
    try {
      await waitDetailContent(page, key);
      const scope = page.locator(DETAIL_SCOPE(key));

      // Header identity and the overview stat grid.
      await expect(scope.locator("[data-ui-turn-meta]")).toContainText(row.role);
      const overview = scope.locator('[data-ui-turn-section="overview"]');
      await expect(overview).toHaveCount(1);
      await expect(overview.locator('[data-ui-turn-stat="id"]')).toContainText(String(row.id));
      await expect(overview.locator('[data-ui-turn-stat="role"]')).toContainText(row.role);
      await expect(overview.locator('[data-ui-turn-stat="position"]')).toContainText(
        String(row.position),
      );

      // The landed section set: Original is open on mount; the rest mount on
      // first expand. "System" is intentionally absent (D-4a-8 moved payload
      // System rows and lore/context counts to the Context inspector).
      const toggles = scope.locator("[data-ui-turn-section-toggle]");
      const toggleIds = await toggles.evaluateAll((nodes) =>
        nodes.map((node) => node.getAttribute("data-ui-turn-section-toggle")),
      );
      for (const expected of ["original", "compressed", "summary", "thinking", "prompt", "raw"]) {
        expect(toggleIds, `section toggle ${expected}`).toContain(expected);
      }
      expect(toggleIds).not.toContain("system");
      expect(scope.locator('[data-ui-turn-section="overview"]')).toHaveCount(1);
      await expect(scope.locator('[data-ui-turn-text="original"]')).toHaveText(row.text);
      await expect(scope.locator('[data-ui-turn-section-body="compressed"]')).toHaveCount(0);

      await scope.locator('[data-ui-turn-section-toggle="compressed"]').click();
      await expect(scope.locator('[data-ui-turn-section-body="compressed"]')).toHaveCount(1);
      if (row.compressed && row.compressed_text) {
        await expect(scope.locator('[data-ui-turn-text="compressed"]')).toHaveText(
          row.compressed_text,
        );
      } else {
        await expect(scope.locator('[data-ui-turn-hint="compressed"]')).toContainText(
          "No compressed version for this turn.",
        );
      }

      await scope.locator('[data-ui-turn-section-toggle="summary"]').click();
      if (row.summary) {
        await expect(scope.locator('[data-ui-turn-text="summary"]')).toHaveText(row.summary);
      } else {
        await expect(scope.locator('[data-ui-turn-hint="summary"]')).toContainText(
          "No summary.",
        );
      }

      await scope.locator('[data-ui-turn-section-toggle="thinking"]').click();
      const reasoning =
        typeof row.meta?.extra?.reasoning === "string"
          ? row.meta.extra.reasoning.trim()
          : "";
      if (reasoning === "") {
        await expect(scope.locator('[data-ui-turn-hint="thinking"]')).toContainText(
          "No thinking recorded for this turn.",
        );
      } else {
        await expect(scope.locator('[data-ui-turn-text="thinking"]')).toHaveText(reasoning);
      }

      await scope.locator('[data-ui-turn-section-toggle="prompt"]').click();
      if (row.meta?.prompt === undefined) {
        await expect(scope.locator('[data-ui-turn-hint="prompt"]')).toContainText(
          "No prompt metadata recorded for this turn.",
        );
      } else {
        await expect(scope.locator("[data-ui-turn-prompt-rows]")).toHaveCount(1);
        await expect(scope.locator("[data-ui-turn-prompt-status]")).toHaveCount(1);
      }

      await scope.locator('[data-ui-turn-section-toggle="raw"]').click();
      await expect(scope.locator('[data-ui-turn-section-body="raw"]')).toHaveCount(1);
      const rawJson = scope.locator('[data-ui-turn-json="row"]');
      await expect(rawJson).toHaveCount(1, { timeout: 10_000 });
      await expect(rawJson).toContainText(String(row.id));

      // Only the four read-only actions and section toggles exist; no writer control.
      const actions = await scope
        .locator("[data-ui-turn-action]")
        .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-ui-turn-action")));
      expect([...actions].sort()).toEqual(["copy-id", "copy-raw", "open-stream", "refresh"]);
      const controls = await scope.evaluate((root) => {
        const buttons = Array.from(root.querySelectorAll("button"));
        const allowed = buttons.filter(
          (button) =>
            button.hasAttribute("data-ui-turn-action") ||
            button.hasAttribute("data-ui-turn-section-toggle"),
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
      expect(await page.locator('[data-ui-surface="turn-detail"] [data-ui-action-region]').count()).toBe(0);

      expect(patchOrDelete).toHaveLength(0);
      expect(nonGetChat).toHaveLength(0);
    } finally {
      await restore();
    }
  });

  test("refetches the single row through Refresh only", async ({ page, server, chatId }) => {
    const opener = (await listOpeners(server, chatId))[0];
    expect(opener).toBeDefined();
    const key = turnDetailKey(chatId, opener.id);
    const turnReads = trackRequests(page, (request) => {
      const url = requestUrl(request);
      return (
        request.method() === "GET" &&
        url.pathname === `/chats/${chatId}/turns/${opener.id}`
      );
    });
    const restore = await mountTurnDetailInApp(page, server, chatId, key);
    try {
      await waitDetailContent(page, key);
      await expect.poll(() => turnReads.length).toBe(1);
      const scope = page.locator(DETAIL_SCOPE(key));
      await scope.locator('[data-ui-turn-action="refresh"]').click();
      await expect.poll(() => turnReads.length).toBe(2);
      await expect(scope.locator("[data-ui-turn-content]")).toHaveCount(1);
    } finally {
      await restore();
    }
  });

  test("per-turn instance keys coexist and re-opening the same turn focuses the existing window", async ({
    page,
    server,
    chatId,
  }) => {
    const rows = await listTurnRows(server, chatId);
    expect(rows.length).toBeGreaterThanOrEqual(2);
    const openers = rows.filter(isBoundaryRow);
    const first = openers[0] ?? rows[0];
    const second = rows.find((row) => row.id !== first.id);
    expect(second).toBeDefined();
    const rowB = second as ApiTurn;
    const keyA = turnDetailKey(chatId, first.id);
    const keyB = turnDetailKey(chatId, rowB.id);
    const history = historyKey(chatId);
    const restore = await seedWindows(server, {
      [history]: "window",
      [keyA]: "window",
      [keyB]: "window",
    });
    try {
      await gotoChat(page, server, chatId);
      await expectWindowReady(page, history);
      await expectWindowReady(page, keyA);
      await expectWindowReady(page, keyB);
      await waitDetailContent(page, keyA);
      await waitDetailContent(page, keyB);
      await expect(page.locator(`${DETAIL_SCOPE(keyA)} [data-ui-turn-text="original"]`)).toHaveText(
        first.text,
      );
      await expect(page.locator(`${DETAIL_SCOPE(keyB)} [data-ui-turn-text="original"]`)).toHaveText(
        rowB.text,
      );

      // The turn-detail window cascades above the history window, so trigger the
      // history detail action through the element's own click handler.
      await expect(page.locator(`${HISTORY_SCOPE_SELECTOR(history)} [data-ui-history-detail="${first.id}"]`)).toHaveCount(1);
      await page
        .locator(`${HISTORY_SCOPE_SELECTOR(history)} [data-ui-history-detail="${first.id}"]`)
        .evaluate((node) => (node as HTMLElement).click());
      await page.waitForTimeout(250);
      await expect(page.locator(`[data-ui-surface="window:${keyA}"]`)).toHaveCount(1);
      await expect(
        page.locator(`[data-ui-surface^="window:turn-detail@chat:${chatId}#turn:"]`),
      ).toHaveCount(2);
      const registry = await readUIState(server, "windows", "registry", "ui");
      const open = ((registry?.value as { open?: unknown } | undefined)?.open ?? []) as unknown[];
      expect(Array.isArray(open)).toBe(true);
      const turnKeys = (open as string[]).filter((entry) =>
        entry.startsWith(`turn-detail@chat:${chatId}#turn:`),
      );
      expect(turnKeys.sort()).toEqual([keyA, keyB].sort());
      expect(new Set(open as string[]).size).toBe((open as string[]).length);
    } finally {
      await restore();
    }
  });

  test("Open in stream scrolls the master stream to the owning opener", async ({
    page,
    server,
    chatId,
  }) => {
    const opener = (await listOpeners(server, chatId))[0];
    expect(opener).toBeDefined();
    const key = turnDetailKey(chatId, opener.id);
    const restore = await mountTurnDetailInApp(page, server, chatId, key);
    try {
      await waitDetailContent(page, key);
      await waitStreamStable(page);
      const before = await sampleStreamTurn(page, opener.id);
      await page.locator(`${DETAIL_SCOPE(key)} [data-ui-turn-action="open-stream"]`).click();
      await waitForStreamTurnRevealed(page, opener.id, before);
    } finally {
      await restore();
    }
  });

  test("No turn selected. for a key without a turn and no turn read is issued", async ({
    page,
    server,
    chatId,
  }) => {
    const key = `turn-detail@chat:${chatId}`;
    const turnReads = trackRequests(
      page,
      (request) => /\/chats\/[^/]+\/turns\/\d+$/.test(requestUrl(request).pathname),
    );
    const restore = await mountTurnDetailInApp(page, server, chatId, key);
    try {
      const scope = page.locator(DETAIL_SCOPE(key));
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText(
        "No turn selected.",
      );
      await expect(scope.locator("[data-ui-turn-content]")).toHaveCount(0);
      expect(turnReads).toHaveLength(0);
    } finally {
      await restore();
    }
  });

  test("Turn not found. maps a 404 row to the empty state, not an error block", async ({
    page,
    server,
    chatId,
  }) => {
    const missingId = 999_999;
    const key = turnDetailKey(chatId, missingId);
    const restore = await mountTurnDetailInApp(page, server, chatId, key);
    try {
      const scope = page.locator(DETAIL_SCOPE(key));
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText("Turn not found.", {
        timeout: 12_000,
      });
      await expect(scope.locator('[data-ui-state="error"]')).toHaveCount(0);
    } finally {
      await restore();
    }
  });

  test("loading renders the Loading turn skeleton before the row", async ({
    page,
    server,
    chatId,
  }) => {
    const opener = (await listOpeners(server, chatId))[0];
    expect(opener).toBeDefined();
    const key = turnDetailKey(chatId, opener.id);
    const restore = await seedWindows(server, { [key]: "window" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(
      exactApiPath(`/chats/${chatId}/turns/${opener.id}`),
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        await gate;
        await route.continue().catch(() => {});
      },
    );
    try {
      await gotoChat(page, server, chatId);
      await expectWindowReady(page, key);
      const scope = page.locator(DETAIL_SCOPE(key));
      await expect(scope.locator('[data-ui-state="loading"]')).toHaveAttribute(
        "aria-label",
        "Loading turn",
      );
      release();
      await waitDetailContent(page, key);
    } finally {
      release();
      await restore();
    }
  });

  test("error shows Turn could not be loaded and Retry recovers", async ({
    page,
    server,
    chatId,
  }) => {
    const opener = (await listOpeners(server, chatId))[0];
    expect(opener).toBeDefined();
    const key = turnDetailKey(chatId, opener.id);
    const restore = await seedWindows(server, { [key]: "window" });
    let failing = true;
    await page.route(
      exactApiPath(`/chats/${chatId}/turns/${opener.id}`),
      async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        if (failing) {
          await route.fulfill({
            status: 500,
            json: { error: "row store unavailable", code: "boom" },
          });
          return;
        }
        await route.continue();
      },
    );
    try {
      await gotoChat(page, server, chatId);
      await expectWindowReady(page, key);
      const scope = page.locator(DETAIL_SCOPE(key));
      await expect(scope.locator('[data-ui-state="error"]')).toContainText(
        "Turn could not be loaded",
        { timeout: 12_000 },
      );
      failing = false;
      await scope.getByRole("button", { name: "Retry", exact: true }).click();
      await waitDetailContent(page, key);
    } finally {
      await restore();
    }
  });
});

test.describe("turn-detail on the states fixture", () => {
  test.beforeEach(() => {
    skipUnlessFixture("states");
  });

  test("turn detail marks a stale prompt on the states fixture", async ({
    page,
    server,
  }) => {
    const key = turnDetailKey(3, 2);
    const restore = await seedWindows(server, { [key]: "window" });
    try {
      await gotoChat(page, server, "3");
      await expectWindowReady(page, key);
      await waitDetailContent(page, key);
      const scope = page.locator(DETAIL_SCOPE(key));
      await expect(scope.locator('[data-ui-turn-stale="true"]')).toHaveText("prompt stale");
      await expect(scope.locator('[data-ui-turn-stat="stale"]')).toContainText(
        "stale after edit",
      );
      await scope.locator('[data-ui-turn-section-toggle="prompt"]').click();
      await expect(scope.locator('[data-ui-turn-prompt-status="stale"]')).toContainText(
        "stale after edit",
      );
      await expect(scope.locator('[data-ui-turn-section-toggle="request"]')).toHaveCount(1);
      await scope.locator('[data-ui-turn-section-toggle="request"]').click();
      await expect(scope.locator('[data-ui-turn-notice="request-storage-off"]')).toContainText(
        "Exact request storage is off",
      );
    } finally {
      await restore();
    }
  });
});

function HISTORY_SCOPE_SELECTOR(history: string): string {
  return `[data-ui-surface="window:${history}"] [data-ui-surface="history"]`;
}
