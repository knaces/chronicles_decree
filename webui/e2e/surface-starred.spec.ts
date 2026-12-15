// ui-cutover.md sec. 6.4 starred + ui-remaining-surfaces.md 9.9 (P5.4b):
// insert into the composer draft, up/down reorder with the full-order POST,
// remove behind confirm, the missing-favorite badge, the 24-item cap lock, the
// new-entry dialog, the state kit, and the composer Starred control.
import type { Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  apiJson,
  gotoChat,
} from "./lib/harness";
import {
  addFavorite,
  createChatEntry,
  deleteChatEntry,
  deleteFavoritesNamed,
  exactApiPath,
  expectWindowReady,
  listFavorites,
  requestUrl,
  restoreFavorites,
  seedWindows,
  starredKey,
  trackRequests,
} from "./lib/readers";
import type { ApiFavorite } from "./lib/readers";

const STARRED_SCOPE = (key: string) =>
  `[data-ui-surface="window:${key}"] [data-ui-surface="starred"]`;

async function mountStarredInApp(
  page: Page,
  server: E2EServer,
  chatId: string,
): Promise<{ key: string; restore: () => Promise<void> }> {
  const key = starredKey(chatId);
  const restore = await seedWindows(server, { [key]: "window" });
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    await expect(page.locator(STARRED_SCOPE(key))).toHaveCount(1);
    return { key, restore };
  } catch (error) {
    await restore();
    throw error;
  }
}

async function waitStarredReady(page: Page, key: string, timeout = 10_000): Promise<void> {
  await expect(
    page.locator(`${STARRED_SCOPE(key)} [data-ui-ready="surface"]`),
  ).toHaveCount(1, { timeout });
}

function syntheticFavorites(count: number): ApiFavorite[] {
  return Array.from({ length: count }, (_, index) => {
    const position = (index + 1) * 10;
    return {
      id: index + 1,
      scope: "chat",
      book: "1",
      name: `note ${index + 1}`,
      position,
      spec: {
        description: `Note body ${index + 1}`,
        enabled: true,
        transient: false,
        ignore_budget: true,
        on_turn_count: 1,
        priority: 10000,
      },
    };
  });
}

test.describe("starred surface states", () => {
  test("empty renders No starred entries. with a 0 / 24 count", async ({
    page,
    server,
    chatId,
  }) => {
    await page.route(exactApiPath(`/chats/${chatId}/favorites`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({ json: { favorites: [] } });
    });
    const { key, restore } = await mountStarredInApp(page, server, chatId);
    try {
      await waitStarredReady(page, key);
      const scope = page.locator(STARRED_SCOPE(key));
      await expect(scope.locator('[data-ui-starred-count="true"]')).toHaveText("0 / 24");
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText("No starred entries.");
      await expect(scope.locator('[data-ui-starred-new="true"]')).toBeEnabled();
    } finally {
      await restore();
    }
  });

  test("loading renders the Loading starred entries skeleton before the list", async ({
    page,
    server,
    chatId,
  }) => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    await page.route(exactApiPath(`/chats/${chatId}/favorites`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await gate;
      await route.fulfill({ json: { favorites: [] } }).catch(() => {});
    });
    const { key, restore } = await mountStarredInApp(page, server, chatId);
    try {
      const scope = page.locator(STARRED_SCOPE(key));
      await expect(scope.locator('[data-ui-state="loading"]')).toHaveAttribute(
        "aria-label",
        "Loading starred entries",
      );
      release();
      await waitStarredReady(page, key);
      await expect(scope.locator('[data-ui-state="empty"]')).toContainText("No starred entries.");
    } finally {
      release();
      await restore();
    }
  });

  test("error shows Starred could not be loaded and Retry recovers", async ({
    page,
    server,
    chatId,
  }) => {
    let failing = true;
    await page.route(exactApiPath(`/chats/${chatId}/favorites`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      if (failing) {
        await route.fulfill({
          status: 500,
          json: { error: "favorites unavailable", code: "boom" },
        });
        return;
      }
      await route.continue();
    });
    const { key, restore } = await mountStarredInApp(page, server, chatId);
    try {
      const scope = page.locator(STARRED_SCOPE(key));
      await expect(scope.locator('[data-ui-state="error"]')).toContainText(
        "Starred could not be loaded",
        { timeout: 12_000 },
      );
      failing = false;
      await scope.getByRole("button", { name: "Retry", exact: true }).click();
      await waitStarredReady(page, key);
    } finally {
      await restore();
    }
  });

  test("stale shows The starred list is out of date over the last known list", async ({
    page,
    server,
    chatId,
  }) => {
    let failRefresh = false;
    await page.route(exactApiPath(`/chats/${chatId}/favorites`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      if (failRefresh) {
        await route.fulfill({
          status: 500,
          json: { error: "favorites unavailable", code: "boom" },
        });
        return;
      }
      await route.continue();
    });
    const { key, restore } = await mountStarredInApp(page, server, chatId);
    try {
      await waitStarredReady(page, key);
      const scope = page.locator(STARRED_SCOPE(key));
      failRefresh = true;
      await scope.locator("[data-ui-starred-refresh]").click();
      await expect(scope.locator('[data-ui-state="error"]')).toContainText(
        "The starred list is out of date",
        { timeout: 12_000 },
      );
      if ((await scope.locator("[data-ui-starred-row]").count()) === 0) {
        await expect(scope.locator('[data-ui-state="empty"]')).toBeVisible();
      } else {
        await expect(scope.locator("[data-ui-starred-list]")).toHaveCount(1);
      }
      failRefresh = false;
      await scope.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(scope.locator('[data-ui-state="error"]')).toHaveCount(0, {
        timeout: 10_000,
      });
    } finally {
      await restore();
    }
  });

  test("the 24 cap locks New entry with the cap notice", async ({ page, server, chatId }) => {
    const favorites = syntheticFavorites(24);
    await page.route(exactApiPath(`/chats/${chatId}/favorites`), async (route) => {
      if (route.request().method() !== "GET") {
        await route.continue();
        return;
      }
      await route.fulfill({ json: { favorites } });
    });
    const { key, restore } = await mountStarredInApp(page, server, chatId);
    try {
      await waitStarredReady(page, key);
      const scope = page.locator(STARRED_SCOPE(key));
      await expect(scope.locator('[data-ui-starred-count="true"]')).toHaveText("24 / 24");
      await expect(scope.locator("[data-ui-starred-row]")).toHaveCount(24);
      await expect(scope.locator('[data-ui-starred-new="true"]')).toBeDisabled();
      await expect(scope.locator('[data-ui-starred-cap="true"]')).toContainText(
        "At most 24 starred entries",
      );
    } finally {
      await restore();
    }
  });
});

test.describe("starred mutations", () => {
  test.describe.configure({ mode: "serial" });

  let originalFavorites: ApiFavorite[] = [];

  test.beforeEach(async ({ server, chatId }) => {
    originalFavorites = await listFavorites(server, chatId);
  });

  test.afterEach(async ({ server, chatId }) => {
    await restoreFavorites(server, chatId, originalFavorites);
  });

  test("insert appends the note to the composer draft behind a blank line and never focuses the composer", async ({
    page,
    server,
    chatId,
  }) => {
    const name = "e2e-starred-insert";
    const note = "Inserted note body from starred.";
    await deleteFavoritesNamed(server, chatId, name);
    await deleteChatEntry(server, chatId, name);
    await createChatEntry(server, chatId, name, note);
    const favorite = await addFavorite(server, chatId, name);
    try {
      await gotoChat(page, server, chatId);
      const input = page.locator("[data-composer-input]");
      await input.fill("Existing draft line");
      await expect(input).toHaveValue("Existing draft line");
      await page.waitForFunction(() =>
        (window.localStorage.getItem("chronicles.draft.default") ?? "").includes(
          "Existing draft line",
        ),
      );

      const key = starredKey(chatId);
      const restore = await seedWindows(server, { [key]: "window" });
      try {
        await gotoChat(page, server, chatId);
        await expectWindowReady(page, key);
        await waitStarredReady(page, key);
        await expect(input).toHaveValue("Existing draft line");
        const scope = page.locator(STARRED_SCOPE(key));
        const row = scope.locator(`[data-ui-starred-row="${favorite.id}"]`);
        await expect(row).toHaveCount(1);
        await row.locator('[data-ui-starred-action="insert"]').click();
        await expect(input).toHaveValue(`Existing draft line\n\n${note}`);
        const focusedComposer = await page.evaluate(
          () => document.activeElement?.hasAttribute("data-composer-input") ?? false,
        );
        expect(focusedComposer).toBe(false);
      } finally {
        await restore();
      }
    } finally {
      await deleteFavoritesNamed(server, chatId, name);
      await deleteChatEntry(server, chatId, name);
    }
  });

  test("reorder moves up/down only with one full-order POST and bounded disabled states", async ({
    page,
    server,
    chatId,
  }) => {
    const names = ["e2e-starred-r1", "e2e-starred-r2", "e2e-starred-r3"];
    for (const name of names) {
      await deleteFavoritesNamed(server, chatId, name);
      await deleteChatEntry(server, chatId, name);
      await createChatEntry(server, chatId, name, `Body for ${name}`);
    }
    try {
      const added: ApiFavorite[] = [];
      for (const name of names) {
        added.push(await addFavorite(server, chatId, name));
      }
      const ids = added.map((favorite) => favorite.id);
      const reorderBodies: unknown[] = [];
      page.on("request", (request: Request) => {
        const url = requestUrl(request);
        if (
          request.method() === "POST" &&
          url.pathname === `/chats/${chatId}/favorites/reorder`
        ) {
          reorderBodies.push(request.postDataJSON());
        }
      });
      const key = starredKey(chatId);
      const restore = await seedWindows(server, { [key]: "window" });
      try {
        await gotoChat(page, server, chatId);
        await expectWindowReady(page, key);
        await waitStarredReady(page, key);
        const scope = page.locator(STARRED_SCOPE(key));
        await expect(scope.locator("[data-ui-starred-row]")).toHaveCount(3);
        const domIds = () =>
          scope
            .locator("[data-ui-starred-row]")
            .evaluateAll((nodes) => nodes.map((node) => node.getAttribute("data-ui-starred-row")));
        expect(await domIds()).toEqual(ids.map(String));

        await expect(
          scope.locator(`[data-ui-starred-row="${ids[0]}"] [data-ui-starred-action="up"]`),
        ).toBeDisabled();
        await expect(
          scope.locator(`[data-ui-starred-row="${ids[2]}"] [data-ui-starred-action="down"]`),
        ).toBeDisabled();
        await expect(scope.locator('[draggable="true"]')).toHaveCount(0);

        await scope
          .locator(`[data-ui-starred-row="${ids[0]}"] [data-ui-starred-action="down"]`)
          .click();
        const firstOrder = [ids[1], ids[0], ids[2]];
        await expect.poll(async () => (await domIds())?.join(",")).toBe(
          firstOrder.map(String).join(","),
        );
        await expect.poll(() => reorderBodies.length).toBe(1);
        expect(reorderBodies[0]).toEqual({ ids: firstOrder });
        await expect(
          scope.locator(`[data-ui-starred-row="${ids[0]}"] [data-ui-starred-action="down"]`),
        ).toBeEnabled();

        await scope
          .locator(`[data-ui-starred-row="${ids[2]}"] [data-ui-starred-action="up"]`)
          .click();
        const secondOrder = [ids[1], ids[2], ids[0]];
        await expect.poll(async () => (await domIds())?.join(",")).toBe(
          secondOrder.map(String).join(","),
        );
        await expect.poll(() => reorderBodies.length).toBe(2);
        expect(reorderBodies[1]).toEqual({ ids: secondOrder });
        await expect(
          scope.locator(`[data-ui-starred-row="${ids[1]}"] [data-ui-starred-action="up"]`),
        ).toBeDisabled();
        await expect(
          scope.locator(`[data-ui-starred-row="${ids[0]}"] [data-ui-starred-action="down"]`),
        ).toBeDisabled();
      } finally {
        await restore();
      }
    } finally {
      for (const name of names) {
        await deleteFavoritesNamed(server, chatId, name);
        await deleteChatEntry(server, chatId, name);
      }
    }
  });

  test("remove asks for confirmation naming the entry, then DELETEs the favorite", async ({
    page,
    server,
    chatId,
  }) => {
    const name = "e2e-starred-remove";
    await deleteFavoritesNamed(server, chatId, name);
    await deleteChatEntry(server, chatId, name);
    await createChatEntry(server, chatId, name, "Remove me note.");
    const favorite = await addFavorite(server, chatId, name);
    const deletes = trackRequests(page, (request) => {
      const url = requestUrl(request);
      return (
        request.method() === "DELETE" &&
        url.pathname === `/chats/${chatId}/favorites/${favorite.id}`
      );
    });
    try {
      const { key, restore } = await mountStarredInApp(page, server, chatId);
      try {
        await waitStarredReady(page, key);
        const scope = page.locator(STARRED_SCOPE(key));
        const row = scope.locator(`[data-ui-starred-row="${favorite.id}"]`);
        await expect(row).toHaveCount(1);
        await row.locator('[data-ui-starred-action="remove"]').click();
        const dialog = page.getByRole("dialog", { name: "Remove starred entry" });
        await expect(dialog).toBeVisible();
        await expect(dialog).toContainText(name);
        expect(deletes).toHaveLength(0);
        await dialog.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(row).toHaveCount(0);
        await expect.poll(() => deletes.length).toBe(1);
      } finally {
        await restore();
      }
    } finally {
      await deleteFavoritesNamed(server, chatId, name);
      await deleteChatEntry(server, chatId, name);
    }
  });

  test("a favorite whose entry was deleted carries the missing badge with only Remove", async ({
    page,
    server,
    chatId,
  }) => {
    const name = "e2e-starred-missing";
    await deleteFavoritesNamed(server, chatId, name);
    await deleteChatEntry(server, chatId, name);
    await createChatEntry(server, chatId, name, "Soon missing note.");
    const favorite = await addFavorite(server, chatId, name);
    await deleteChatEntry(server, chatId, name);
    const listed = await listFavorites(server, chatId);
    expect(listed.find((row) => row.id === favorite.id)?.missing).toBe(true);
    try {
      const { key, restore } = await mountStarredInApp(page, server, chatId);
      try {
        await waitStarredReady(page, key);
        const scope = page.locator(STARRED_SCOPE(key));
        const row = scope.locator(`[data-ui-starred-row="${favorite.id}"]`);
        await expect(row).toHaveCount(1);
        await expect(row.locator('[data-ui-starred-badge="missing"]')).toHaveText("missing");
        await expect(row).toContainText("The entry no longer exists in its book.");
        await expect(row.locator('[data-ui-starred-action="insert"]')).toHaveCount(0);
        await expect(row.locator('[data-ui-starred-action="up"]')).toHaveCount(0);
        await expect(row.locator('[data-ui-starred-action="down"]')).toHaveCount(0);
        await expect(row.locator('[data-ui-starred-action="remove"]')).toHaveCount(1);
        await row.locator('[data-ui-starred-action="remove"]').click();
        const dialog = page.getByRole("dialog", { name: "Remove starred entry" });
        await expect(dialog).toBeVisible();
        await dialog.getByRole("button", { name: "Remove", exact: true }).click();
        await expect(dialog).toHaveCount(0);
        await expect(row).toHaveCount(0);
      } finally {
        await restore();
      }
    } finally {
      await deleteFavoritesNamed(server, chatId, name);
      await deleteChatEntry(server, chatId, name);
    }
  });

  test("new-entry dialog creates the chat entry then stars it", async ({
    page,
    server,
    chatId,
  }) => {
    const name = "e2e-starred-dialog";
    const note = "Dialog note body.";
    await deleteFavoritesNamed(server, chatId, name);
    await deleteChatEntry(server, chatId, name);
    try {
      const { key, restore } = await mountStarredInApp(page, server, chatId);
      try {
        await waitStarredReady(page, key);
        const scope = page.locator(STARRED_SCOPE(key));
        await scope.locator('[data-ui-starred-new="true"]').click();
        const dialog = page.locator('[data-ui-starred-dialog="new"]');
        await expect(dialog).toBeVisible();
        const nameInput = page.locator("input[data-ui-starred-name]");
        await expect(nameInput).toHaveValue(/^note \d+$/);
        await nameInput.fill(name);
        await page.locator("textarea[data-ui-starred-note]").fill(note);
        await page.locator('[data-ui-starred-dialog-submit="true"]').click();
        await expect(page.locator('[data-ui-starred-dialog="new"]')).toHaveCount(0, {
          timeout: 10_000,
        });
        const row = scope.locator("[data-ui-starred-row]").filter({ hasText: name });
        await expect(row).toHaveCount(1);
        await expect(row).toContainText(note);
        const favorites = await listFavorites(server, chatId);
        expect(favorites.some((favorite) => favorite.name === name)).toBe(true);
        const entry = await apiJson<{ name?: string; description?: string }>(
          server,
          "GET",
          `/lorebook/entry?scope=chat&chat=${chatId}&entry=${encodeURIComponent(name)}`,
        );
        expect(entry.name).toBe(name);
        expect(entry.description).toBe(note);
      } finally {
        await restore();
      }
    } finally {
      await deleteFavoritesNamed(server, chatId, name);
      await deleteChatEntry(server, chatId, name);
    }
  });
});

test("composer Starred control is enabled and opens the starred window", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  const control = page.locator('[data-composer-control="starred"]');
  await expect(control).toBeEnabled();
  await control.click();
  await expectWindowReady(page, starredKey(chatId));
});
