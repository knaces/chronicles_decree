// ui-cutover.md sec. 6.4 history + ui-remaining-surfaces.md 9.6 (P5.4a):
// search-first index, the shared ordinal rule, the Live badge, jump via the P3A
// target (master) and APP_INTENT (popout), bulk virtualization and Load older,
// no stream scroll from the window, the state kit, and the detail opener.
import type { Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  apiJson,
  gotoChat,
  readUIState,
  skipUnlessFixture,
} from "./lib/harness";
import {
  exactApiPath,
  expectWindowReady,
  historyKey,
  isBoundaryRow,
  listOpeners,
  openPopout,
  requestUrl,
  sampleStreamTurn,
  searchTermFor,
  seedWindows,
  sortTurns,
  streamScrollTop,
  trackRequests,
  turnDetailKey,
  waitForStreamTurnRevealed,
  waitStreamStable,
} from "./lib/readers";
import type { ApiSearchResponse, ApiTurn, TurnWindow } from "./lib/readers";

const HISTORY_SCOPE = (key: string) => `[data-ui-surface="window:${key}"] [data-ui-surface="history"]`;

async function mountHistoryInApp(
  page: Page,
  server: E2EServer,
  chatId: string,
): Promise<() => Promise<void>> {
  const key = historyKey(chatId);
  const restore = await seedWindows(server, { [key]: "window" });
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    await expect(page.locator(HISTORY_SCOPE(key))).toHaveCount(1);
    return restore;
  } catch (error) {
    await restore();
    throw error;
  }
}

async function mountHistoryPopout(
  page: Page,
  server: E2EServer,
  chatId: string,
  key: string,
): Promise<void> {
  await openPopout(page, server, "history", key, `chat=${chatId}`);
  await expect(page.locator(HISTORY_SCOPE(key))).toHaveCount(1);
}

async function waitHistoryReady(page: Page, key: string): Promise<void> {
  await expect(page.locator(`${HISTORY_SCOPE(key)} [data-ui-ready="surface"]`)).toHaveCount(1);
}

test.describe("history surface", () => {
  test("search-first: the search input takes focus and the index renders below it", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    try {
      await waitHistoryReady(page, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      const search = scope.locator("[data-ui-history-search]");
      await expect(search).toBeVisible();
      await expect(search).toBeFocused();
      await expect(scope.locator('[data-ui-history-list="plain"]')).toHaveCount(1);
      await expect(scope.locator("[data-ui-history-turn]")).toHaveCount(openers.length);
      await expect(scope.locator("[data-ui-surface-meta]")).toHaveText(
        `${openers.length} of ${openers.length} turns`,
      );
      for (const opener of openers) {
        await expect(scope.locator(`[data-ui-history-turn="${opener.id}"]`)).toHaveCount(1);
      }
    } finally {
      await restore();
    }
  });

  test("history ordinals follow the stream's one ordinal rule for every opener", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    try {
      await waitHistoryReady(page, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      for (let index = 0; index < openers.length; index += 1) {
        const opener = openers[index];
        await expect(
          scope.locator(`[data-ui-history-turn="${opener.id}"] [data-ui-history-ordinal]`),
        ).toHaveText(`Turn ${index}`);
        const streamTurn = page.locator(`[data-stream-turn="turn:${opener.id}"]`);
        await expect(streamTurn).toHaveCount(1);
        await expect(streamTurn).toContainText(`Turn ${index}`);
      }
      const ordinals = await scope
        .locator("[data-ui-history-ordinal]")
        .allTextContents();
      expect(ordinals).toEqual(openers.map((_, index) => `Turn ${index}`));
    } finally {
      await restore();
    }
  });

  test("marks the live current turn with a Live badge on its persisted boundary row", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const live = openers[openers.length - 1];
    // The fixture cannot hold a transient current_turn (it is in-memory server
    // state); the live marker reads the sync snapshot's current_turn.anchor_id,
    // so this route mock adds the anchor to the real snapshot response.
    await page.route(exactApiPath(`/chats/${chatId}/sync`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      const response = await route.fetch();
      const body = (await response.json()) as {
        current_turn?: Record<string, unknown>;
      };
      body.current_turn = {
        ...(body.current_turn ?? { slots: [] }),
        anchor_id: live.id,
      };
      await route.fulfill({ response, json: body });
    });
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    try {
      await waitHistoryReady(page, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      const liveRow = scope.locator(`[data-ui-history-turn="${live.id}"]`);
      await expect(liveRow.locator('[data-ui-history-live="true"]')).toHaveText("Live");
      await expect(scope.locator("[data-ui-history-live]")).toHaveCount(1);
      // The live turn's opener is a persisted boundary row, not a placeholder.
      const persisted = await apiJson<ApiTurn>(
        server,
        "GET",
        `/chats/${chatId}/turns/${live.id}`,
      );
      expect(persisted.id).toBe(live.id);
      expect(isBoundaryRow(persisted)).toBe(true);
    } finally {
      await restore();
    }
  });

  test("jump requests the master stream target and reveals the turn", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const target = openers[0];
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    try {
      await waitHistoryReady(page, key);
      await waitStreamStable(page);
      const before = await sampleStreamTurn(page, target.id);
      await page
        .locator(`${HISTORY_SCOPE(key)} [data-ui-history-turn="${target.id}"] [data-ui-history-jump]`)
        .click();
      await waitForStreamTurnRevealed(page, target.id, before);
    } finally {
      await restore();
    }
  });

  test("popout jump publishes APP_INTENT and scrolls the master stream", async ({
    page,
    context,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const target = openers[0];
    await gotoChat(page, server, chatId);
    await waitStreamStable(page);
    const key = historyKey(chatId);
    let restore = async (): Promise<void> => {};
    const popout = await context.newPage();
    try {
      restore = await seedWindows(server, { [key]: "popout" });
      await mountHistoryPopout(popout, server, chatId, key);
      await waitHistoryReady(popout, key);
      await expect(popout.locator("#chat-stream")).toHaveCount(0);
      const before = await sampleStreamTurn(page, target.id);
      await popout
        .locator(`${HISTORY_SCOPE(key)} [data-ui-history-turn="${target.id}"] [data-ui-history-jump]`)
        .click();
      await waitForStreamTurnRevealed(page, target.id, before);
    } finally {
      await popout.close();
      await restore();
    }
  });

  test("opening, focusing, and scrolling the history window never scrolls the master stream", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    try {
      await waitHistoryReady(page, key);
      await waitStreamStable(page);
      const held = await page.evaluate(() => {
        const viewport = document.getElementById("chat-stream");
        if (!viewport) return null;
        const max = Math.max(0, viewport.scrollHeight - viewport.clientHeight);
        viewport.scrollTop = Math.min(120, Math.round(max / 2));
        return viewport.scrollTop;
      });
      expect(held).not.toBeNull();
      const heldTop = held ?? 0;

      const scope = page.locator(HISTORY_SCOPE(key));
      const search = scope.locator("[data-ui-history-search]");
      await search.click();
      await search.fill("zzzz-no-match");
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText(
        'No matches for "zzzz-no-match".',
      );
      const body = page.locator(
        `[data-ui-surface="window:${key}"] [data-ui-surface-body]`,
      );
      await body.evaluate((element) => {
        element.scrollTop = 10;
        element.dispatchEvent(new Event("scroll"));
      });
      await search.fill("");
      await expect(scope.locator("[data-ui-history-turn]").first()).toBeVisible();
      await page.waitForTimeout(250);
      expect(await streamScrollTop(page)).toBe(heldTop);
    } finally {
      await restore();
    }
  });

  test("search replaces the index from one chat-scoped GET and clearing restores it", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const term = searchTermFor(openers[0]);
    const expected = await apiJson<ApiSearchResponse>(
      server,
      "GET",
      `/search?scope=chat&chat=${chatId}&q=${encodeURIComponent(term)}`,
    );
    expect(expected.hits.length).toBeGreaterThan(0);
    const searchRequests = trackRequests(
      page,
      (request) => requestUrl(request).pathname === "/search",
    );
    const turnRequests = trackRequests(
      page,
      (request) => requestUrl(request).pathname === `/chats/${chatId}/turns`,
    );
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    try {
      await waitHistoryReady(page, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      await expect(scope.locator("[data-ui-history-filters]")).toHaveCount(0);
      await scope.locator("[data-ui-history-search]").fill(term);
      await expect(scope.locator("[data-ui-history-hit]")).toHaveCount(
        expected.hits.length,
        { timeout: 10_000 },
      );
      await expect(scope.locator("[data-ui-history-filters]")).toHaveCount(1);
      await expect(scope.locator("[data-ui-history-turn]")).toHaveCount(0);
      await expect(scope.locator("[data-ui-surface-meta]")).toHaveText(
        `${expected.hits.length} of ${openers.length} turns`,
      );
      const hitIds = await scope
        .locator("[data-ui-history-hit]")
        .evaluateAll((nodes) => nodes.map((node) => Number(node.getAttribute("data-ui-history-hit"))));
      expect([...hitIds].sort((a, b) => a - b)).toEqual(
        expected.hits.map((hit) => hit.turn_id).sort((a, b) => a - b),
      );

      await expect.poll(() => searchRequests.length).toBe(1);
      const searchUrl = requestUrl(searchRequests[0]);
      expect(searchUrl.pathname).toBe("/search");
      expect(searchUrl.searchParams.get("scope")).toBe("chat");
      expect(searchUrl.searchParams.get("chat")).toBe(chatId);
      expect(searchUrl.searchParams.get("q")).toBe(term);
      for (const request of turnRequests) {
        const url = requestUrl(request);
        expect(url.searchParams.get("role")).toBeNull();
        expect(url.searchParams.get("origin")).toBeNull();
        expect(url.searchParams.get("member")).toBeNull();
      }

      await scope.locator("[data-ui-history-search-clear]").click();
      await expect(scope.locator("[data-ui-history-turn]")).toHaveCount(openers.length);
      await expect(scope.locator("[data-ui-history-hit]")).toHaveCount(0);
      await expect(scope.locator("[data-ui-history-filters]")).toHaveCount(0);
    } finally {
      await restore();
    }
  });

  test("filters exist only in search mode and an empty filtered search recovers via Clear filters", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const term = searchTermFor(openers[0]);
    const expected = await apiJson<ApiSearchResponse>(
      server,
      "GET",
      `/search?scope=chat&chat=${chatId}&q=${encodeURIComponent(term)}`,
    );
    expect(expected.hits.length).toBeGreaterThan(0);
    let emptyRole: string | null = null;
    for (const role of ["assistant", "user", "system"]) {
      const filtered = await apiJson<ApiSearchResponse>(
        server,
        "GET",
        `/search?scope=chat&chat=${chatId}&q=${encodeURIComponent(term)}&role=${role}`,
      );
      if (filtered.hits.length === 0) {
        emptyRole = role;
        break;
      }
    }
    expect(emptyRole).not.toBeNull();
    const searchRequests = trackRequests(
      page,
      (request) => requestUrl(request).pathname === "/search",
    );
    const turnRequests = trackRequests(
      page,
      (request) => requestUrl(request).pathname === `/chats/${chatId}/turns`,
    );
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    try {
      await waitHistoryReady(page, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      await expect(scope.locator("[data-ui-history-filters]")).toHaveCount(0);
      const search = scope.locator("[data-ui-history-search]");
      await search.fill(term);
      await expect(scope.locator("[data-ui-history-hit]")).toHaveCount(
        expected.hits.length,
        { timeout: 10_000 },
      );
      await scope.locator("[data-ui-history-filters]").click();
      const roleItem = page.locator(`[data-ui-history-filter-role="${emptyRole ?? ""}"]`);
      await expect(roleItem).toBeVisible();
      await roleItem.click();
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText(
        `No matches for "${term}".`,
      );
      await expect(scope.locator("[data-ui-history-hit]")).toHaveCount(0);
      await expect.poll(() => searchRequests.length).toBeGreaterThanOrEqual(2);
      const lastSearch = requestUrl(searchRequests[searchRequests.length - 1]);
      expect(lastSearch.searchParams.get("role")).toBe(emptyRole);
      expect(lastSearch.searchParams.get("scope")).toBe("chat");

      const beforeClear = searchRequests.length;
      await scope.locator("[data-ui-history-clear]").click();
      await expect(scope.locator("[data-ui-history-hit]")).toHaveCount(expected.hits.length);
      await expect(search).toHaveValue(term);
      await page.waitForTimeout(350);
      // The unfiltered term may be served from the search cache; when a fresh
      // request is made it must carry no filter parameter.
      for (const request of searchRequests.slice(beforeClear)) {
        expect(requestUrl(request).searchParams.get("role")).toBeNull();
      }
      for (const request of turnRequests) {
        const url = requestUrl(request);
        expect(url.searchParams.get("role")).toBeNull();
        expect(url.searchParams.get("origin")).toBeNull();
        expect(url.searchParams.get("member")).toBeNull();
      }
    } finally {
      await restore();
    }
  });

  test("the detail action opens the turn-detail window for the same opener id", async ({
    page,
    server,
    chatId,
  }) => {
    const openers = await listOpeners(server, chatId);
    expect(openers.length).toBeGreaterThan(0);
    const opener = openers[0];
    const restore = await mountHistoryInApp(page, server, chatId);
    const key = historyKey(chatId);
    const detailKey = turnDetailKey(chatId, opener.id);
    try {
      await waitHistoryReady(page, key);
      await page
        .locator(`${HISTORY_SCOPE(key)} [data-ui-history-detail="${opener.id}"]`)
        .click();
      await expectWindowReady(page, detailKey);
      await expect(
        page.locator(`[data-ui-surface="window:${detailKey}"] [data-ui-surface="turn-detail"]`),
      ).toHaveCount(1);
      await expect
        .poll(async () => {
          const row = await readUIState(server, "windows", "registry", "ui");
          const value = row?.value as { open?: unknown } | undefined;
          return Array.isArray(value?.open) && value.open.includes(detailKey);
        })
        .toBe(true);
    } finally {
      await restore();
    }
  });

  test("loading renders the loading history skeleton before the index", async ({
    page,
    server,
    chatId,
  }) => {
    const key = historyKey(chatId);
    const restore = await seedWindows(server, { [key]: "popout" });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(exactApiPath(`/chats/${chatId}/turns`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await gate;
      await route.continue().catch(() => {});
    });
    try {
      await page.goto(server.uiUrl(`window/history?chat=${chatId}`));
      await expect(page.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
      await expectWindowReady(page, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      await expect(scope.locator('[data-ui-state="loading"]')).toHaveAttribute(
        "aria-label",
        "Loading history",
      );
      release();
      await expect(scope.locator("[data-ui-history-turn]").first()).toBeVisible({
        timeout: 10_000,
      });
    } finally {
      release();
      await restore();
    }
  });

  test("empty renders No turns yet. with a 0 of 0 meta", async ({ page, server, chatId }) => {
    const key = historyKey(chatId);
    const restore = await seedWindows(server, { [key]: "popout" });
    await page.route(exactApiPath(`/chats/${chatId}/turns`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({ json: { turns: [], has_more: false, next_before: 0 } });
    });
    try {
      await mountHistoryPopout(page, server, chatId, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText("No turns yet.");
      await expect(scope.locator("[data-ui-surface-meta]")).toHaveText("0 of 0 turns");
      await expect(scope.locator("[data-ui-history-turn]")).toHaveCount(0);
    } finally {
      await restore();
    }
  });

  test("error shows History could not be loaded and Retry recovers", async ({
    page,
    server,
    chatId,
  }) => {
    const key = historyKey(chatId);
    const restore = await seedWindows(server, { [key]: "popout" });
    let failing = true;
    await page.route(exactApiPath(`/chats/${chatId}/turns`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      if (failing) {
        await route.fulfill({
          status: 500,
          json: { error: "turns unavailable", code: "boom" },
        });
        return;
      }
      await route.continue();
    });
    try {
      await mountHistoryPopout(page, server, chatId, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      await expect(scope.locator('[data-ui-state="error"]')).toContainText(
        "History could not be loaded",
        { timeout: 12_000 },
      );
      failing = false;
      await scope.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(scope.locator("[data-ui-history-turn]").first()).toBeVisible({
        timeout: 10_000,
      });
    } finally {
      await restore();
    }
  });

  test("stale shows The history is out of date over the last known rows", async ({
    page,
    server,
    chatId,
  }) => {
    const key = historyKey(chatId);
    const restore = await seedWindows(server, { [key]: "popout" });
    let failRefresh = false;
    await page.route(exactApiPath(`/chats/${chatId}/turns`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      if (failRefresh) {
        await route.fulfill({
          status: 500,
          json: { error: "turns unavailable", code: "boom" },
        });
        return;
      }
      await route.continue();
    });
    try {
      await mountHistoryPopout(page, server, chatId, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      await expect(scope.locator("[data-ui-history-turn]").first()).toBeVisible({
        timeout: 10_000,
      });
      failRefresh = true;
      await scope.locator("[data-ui-history-refresh]").click();
      await expect(scope.locator('[data-ui-state="error"]')).toContainText(
        "The history is out of date",
        { timeout: 12_000 },
      );
      await expect(scope.locator("[data-ui-history-turn]").first()).toBeVisible();
    } finally {
      await restore();
    }
  });
});

test.describe("history on the bulk fixture", () => {
  test.beforeEach(() => {
    skipUnlessFixture("bulk");
  });

  test("history virtualizes >50 rows and Load older pages the index at bulk scale", async ({
    page,
    server,
    chatId,
  }) => {
    const firstPage = await apiJson<TurnWindow>(
      server,
      "GET",
      `/chats/${chatId}/turns`,
    );
    const firstPageOpeners = sortTurns(firstPage.turns).filter(isBoundaryRow);
    expect(firstPageOpeners.length).toBeGreaterThan(50);
    const secondPage = await apiJson<TurnWindow>(
      server,
      "GET",
      `/chats/${chatId}/turns?before=${firstPage.next_before}`,
    );
    const secondPageOpeners = sortTurns(secondPage.turns).filter(isBoundaryRow);
    const stagedTotal = firstPageOpeners.length + secondPageOpeners.length;
    const turnRequests = trackRequests(
      page,
      (request) => requestUrl(request).pathname === `/chats/${chatId}/turns`,
    );
    const key = historyKey(chatId);
    const restore = await seedWindows(server, { [key]: "window" });
    try {
      await gotoChat(page, server, chatId);
      await expectWindowReady(page, key);
      const scope = page.locator(HISTORY_SCOPE(key));
      const list = scope.locator('[data-ui-history-list="virtual"]');
      await expect(list).toHaveCount(1, { timeout: 20_000 });
      const items = list.locator('[role="listitem"][aria-setsize]');
      await expect(items.first()).toBeVisible();
      await expect(items.first()).toHaveAttribute(
        "aria-setsize",
        String(firstPageOpeners.length),
      );
      const posinsets = await items.evaluateAll((nodes) =>
        nodes.map((node) => Number(node.getAttribute("aria-posinset"))),
      );
      expect(posinsets.length).toBeGreaterThan(0);
      expect(posinsets.length).toBeLessThan(firstPageOpeners.length);
      expect(posinsets).toEqual(posinsets.map((_, index) => index + 1));
      const renderedRows = await scope.locator("[data-ui-history-turn]").count();
      expect(renderedRows).toBeGreaterThan(0);
      expect(renderedRows).toBeLessThan(firstPageOpeners.length);

      const older = scope.locator("[data-ui-history-older]");
      await expect(older).toBeVisible();
      await older.click();
      await expect
        .poll(
          async () =>
            await list
              .locator('[role="listitem"][aria-setsize]')
              .first()
              .getAttribute("aria-setsize"),
          { timeout: 20_000 },
        )
        .toBe(String(stagedTotal));
      await expect
        .poll(() =>
          turnRequests.some(
            (request) =>
              requestUrl(request).searchParams.get("before") ===
              String(firstPage.next_before),
          ),
        )
        .toBe(true);
      await expect(older).toBeVisible();
      await expect(list).toHaveCount(1);
    } finally {
      await restore();
    }
  });
});

test.describe("history on the states fixture", () => {
  test.beforeEach(() => {
    skipUnlessFixture("states");
  });

  test("history shows No turns yet. for the states empty chat", async ({ page, server }) => {
    const key = historyKey(5);
    const restore = await seedWindows(server, { [key]: "popout" });
    try {
      await mountHistoryPopout(page, server, "5", key);
      const scope = page.locator(HISTORY_SCOPE(key));
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText("No turns yet.");
      await expect(scope.locator("[data-ui-history-turn]")).toHaveCount(0);
      await expect(scope.locator("[data-ui-surface-meta]")).toHaveText("0 of 0 turns");
    } finally {
      await restore();
    }
  });
});

test("context bar exposes a History opener", async ({ page, server, chatId }) => {
  await gotoChat(page, server, chatId);
  await expect(page.locator('[data-ui-surface="context-bar"]')).toBeVisible();
  await expect(
    page.locator('[data-ui-surface="context-bar"]').getByRole("button", {
      name: /history/i,
    }),
  ).toHaveCount(1, { timeout: 3000 });
});
