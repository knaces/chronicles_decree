// surface-lore.spec.ts -- P6 Phase 2 parity spec for the `lore` surface
// (ui-cutover.md 6.3; ui-remaining-surfaces.md 9.2, 12 state matrix).
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { apiJson, skipUnlessFixture } from "./lib/harness";
import { openRailSession, openWindowSession, railKey } from "./lib/panels";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const BOOK_NAME = "E2E Surface Lore";

interface LorebookBookBody {
  entries: Record<string, { description: string }>;
}

async function deleteBook(server: E2EServer, name: string): Promise<void> {
  await apiJson(
    server,
    "DELETE",
    `/lorebook?scope=user&lorebook=${encodeURIComponent(name)}`,
  ).catch(() => {});
}

async function createBook(
  server: E2EServer,
  entries: Record<string, { description: string }>,
): Promise<string> {
  const body: LorebookBookBody = { entries };
  // The server allocates the canonical user-book identity; callers must use
  // the returned `name` for refs, selectors and cleanup.
  const created = await apiJson<{ name: string }>(
    server,
    "POST",
    `/lorebook?scope=user&lorebook=${encodeURIComponent(BOOK_NAME)}`,
    body,
  );
  expect(created.name).toBeTruthy();
  return created.name;
}

async function originalRefs(server: E2EServer, chatId = "1"): Promise<string[]> {
  const chat = await apiJson<{ lorebook_refs?: unknown }>(server, "GET", `/chats/${chatId}`);
  return Array.isArray(chat.lorebook_refs)
    ? chat.lorebook_refs.filter((value): value is string => typeof value === "string")
    : [];
}

async function patchRefs(server: E2EServer, refs: readonly string[], chatId = "1"): Promise<void> {
  await apiJson(server, "PATCH", `/chats/${chatId}`, { lorebook_refs: [...refs] });
}

/** The display label strips the canonical code prefix (identity.DisplayName). */
function displayLabel(canonicalName: string): string {
  const index = canonicalName.indexOf("_");
  return index >= 0 ? canonicalName.slice(index + 1) : canonicalName;
}

const TWO_ENTRIES = {
  "Entry One": { description: "First fixture entry." },
  "Entry Two": { description: "Second fixture entry." },
};

test("renders attached books with entry counts, no enable flag and no notes section", async ({
  page,
  server,
}) => {
  const refs = await originalRefs(server);
  const bookName = await createBook(server, TWO_ENTRIES);
  try {
    await patchRefs(server, [bookName]);
    const session = await openRailSession(page, server, "1", "left", { activeLeft: "lore" });
    try {
      await expect(page.locator('[data-ui-surface="lore"][data-ui-ready="surface"]')).toHaveCount(1);
      const surface = page.locator('[data-ui-surface="lore"]');
      const row = surface.locator(`[data-ui-lore-row="${bookName}"]`);
      await expect(row).toBeVisible();
      await expect(row.locator("[data-ui-lore-count]")).toHaveText("2 entries");
      await expect(page.locator('[data-ui-badge="lore"]')).toHaveText("1");

      // (3) The ref array carries no enable flag: no toggle/checkbox in the row.
      await expect(
        row.locator('input, select, [role="switch"], [role="checkbox"], [role="menuitemcheckbox"]'),
      ).toHaveCount(0);
      await expect(row.getByRole("button", { name: /enable|disable/i })).toHaveCount(0);

      // (4) No notes section (D-7): no Notes text or note editor.
      await expect(surface.getByText("Notes", { exact: true })).toHaveCount(0);
      await expect(surface.locator("textarea, [contenteditable='true']")).toHaveCount(0);

      // Preview is read-only and bounded.
      await row.click();
      const preview = surface.locator(`[data-ui-lore-preview="${bookName}"]`);
      await expect(preview).toBeVisible();
      await expect(preview.locator("[data-ui-lore-entry]")).toHaveCount(2);
      await expect(preview.locator("input, textarea, select")).toHaveCount(0);
    } finally {
      await patchRefs(server, refs);
      await session.restore();
    }
  } finally {
    await patchRefs(server, refs).catch(() => {});
    await deleteBook(server, bookName);
  }
});

test("attach and detach each send a full-array PATCH { lorebook_refs }", async ({
  page,
  server,
}) => {
  const refs = await originalRefs(server);
  const bookName = await createBook(server, TWO_ENTRIES);
  try {
    const session = await openRailSession(page, server, "1", "left", { activeLeft: "lore" });
    try {
      await expect(page.locator('[data-ui-surface="lore"][data-ui-ready="surface"]')).toHaveCount(1);
      const surface = page.locator('[data-ui-surface="lore"]');
      await expect(surface.locator('[data-ui-state="empty"]')).toContainText(
        "No lore attached to this chat.",
      );

      const field = surface.locator(
        '[data-ui-lore-attach-input] input, input[data-ui-lore-attach-input]',
      );
      await expect(field).toHaveCount(1);
      await field.click();
      const option = page.locator(`[data-ui-lore-option="${bookName}"]`);
      await expect(option).toBeVisible();

      const attachRequestPromise = page.waitForRequest(
        (request) =>
          request.method() === "PATCH" && new URL(request.url()).pathname === "/chats/1",
      );
      const attachResponsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname === "/chats/1",
      );
      await option.click();
      const attachRequest = await attachRequestPromise;
      const attachResponse = await attachResponsePromise;
      expect(attachResponse.ok()).toBe(true);
      expect(attachRequest.postDataJSON()).toEqual({ lorebook_refs: [bookName] });

      const row = surface.locator(`[data-ui-lore-row="${bookName}"]`);
      await expect(row).toBeVisible();
      await expect(page.locator('[data-ui-badge="lore"]')).toHaveText("1");

      // Detach with entries asks for confirmation, then sends the full array.
      await surface.locator(`[data-ui-lore-detach="${bookName}"]`).click();
      const confirmDialog = page
        .locator('[role="dialog"]')
        .filter({ hasText: "Detach lorebook" })
        .last();
      await expect(confirmDialog).toBeVisible();
      await expect(confirmDialog).toContainText(displayLabel(bookName));
      const detachRequestPromise = page.waitForRequest(
        (request) =>
          request.method() === "PATCH" && new URL(request.url()).pathname === "/chats/1",
      );
      const detachResponsePromise = page.waitForResponse(
        (response) =>
          response.request().method() === "PATCH" &&
          new URL(response.url()).pathname === "/chats/1",
      );
      await confirmDialog.getByRole("button", { name: "Detach", exact: true }).click();
      const detachRequest = await detachRequestPromise;
      const detachResponse = await detachResponsePromise;
      expect(detachResponse.ok()).toBe(true);
      expect(detachRequest.postDataJSON()).toEqual({ lorebook_refs: [] });
      await expect(row).toHaveCount(0);
      await expect(surface.locator('[data-ui-state="empty"]')).toBeVisible();
    } finally {
      await patchRefs(server, refs);
      await session.restore();
    }
  } finally {
    await patchRefs(server, refs).catch(() => {});
    await deleteBook(server, bookName);
  }
});

test("Open lorebook opens the lorebook window", async ({ page, server }) => {
  const session = await openWindowSession(page, server, "1", [railKey("lore", "1")]);
  try {
    await expect(page.locator('[data-ui-surface="lore"][data-ui-ready="surface"]')).toHaveCount(1);
    await page.locator("[data-ui-lore-open]").click();
    await expect(page.locator('[data-ui-surface="window:lorebook@chat:1"]')).toBeVisible({
      timeout: 10_000,
    });
    await expect(page.locator('[data-ui-surface="lorebook"]')).toBeVisible({ timeout: 10_000 });
  } finally {
    await session.restore();
  }
});

test("empty state copy and Attach lorebook action", async ({ page, server }) => {
  const refs = await originalRefs(server);
  const session = await openWindowSession(page, server, "1", [railKey("lore", "1")]);
  try {
    await expect(page.locator('[data-ui-surface="lore"][data-ui-ready="surface"]')).toHaveCount(1);
    const surface = page.locator('[data-ui-surface="lore"]');
    const empty = surface.locator('[data-ui-state="empty"]');
    await expect(empty).toContainText("No lore attached to this chat.");
    await expect(surface.locator("[data-ui-lore-attach-empty]")).toBeVisible();
    // The base fixture has no attached refs.
    expect(refs).toEqual([]);
  } finally {
    await session.restore();
  }
});

test("loading state paints the state kit skeleton with the Loading lore label", async ({
  page,
  server,
}) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const pattern = /\/lorebooks(\?|$)/;
  await page.route(pattern, async (route) => {
    await gate;
    await route.continue();
  });
  let session: Awaited<ReturnType<typeof openWindowSession>> | undefined;
  try {
    session = await openWindowSession(page, server, "1", [railKey("lore", "1")]);
    const surface = page.locator('[data-ui-surface="lore"]');
    await expect(surface).toBeVisible({ timeout: 10_000 });
    const loading = surface.locator('[data-ui-state="loading"]');
    await expect(loading).toBeVisible();
    await expect(loading).toHaveAttribute("aria-label", "Loading lore");
    release();
    await expect(surface.locator('[data-ui-state="empty"]')).toBeVisible({ timeout: 10_000 });
    await expect(loading).toHaveCount(0);
  } finally {
    release();
    await page.unroute(pattern).catch(() => {});
    if (session) await session.restore();
  }
});

test("error state shows ErrorBlock with retry and Retry recovers", async ({ page, server }) => {
  let failing = true;
  const pattern = /\/lorebooks(\?|$)/;
  await page.route(pattern, async (route) => {
    if (failing) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "lore unavailable", code: "boom" }),
      });
      return;
    }
    await route.continue();
  });
  const session = await openWindowSession(page, server, "1", [railKey("lore", "1")]);
  try {
    const surface = page.locator('[data-ui-surface="lore"]');
    const error = surface.locator('[data-ui-state="error"]');
    await expect(error).toBeVisible({ timeout: 10_000 });
    await expect(error).toContainText("The lore list could not be loaded");
    failing = false;
    await error.getByRole("button", { name: "Retry" }).click();
    await expect(surface.locator('[data-ui-state="empty"]')).toBeVisible({ timeout: 10_000 });
    await expect(error).toHaveCount(0);
  } finally {
    await page.unroute(pattern).catch(() => {});
    await session.restore();
  }
});

test("stale refresh keeps attached rows with a stale marker", async ({ page, server }) => {
  const refs = await originalRefs(server);
  const bookName = await createBook(server, TWO_ENTRIES);
  await patchRefs(server, [bookName]);
  let failing = false;
  const pattern = /\/lorebooks(\?|$)/;
  await page.route(pattern, async (route) => {
    if (failing) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "lore unavailable", code: "boom" }),
      });
      return;
    }
    await route.continue();
  });
  const session = await openWindowSession(page, server, "1", [railKey("lore", "1")]);
  try {
    const surface = page.locator('[data-ui-surface="lore"]');
    await expect(surface.locator(`[data-ui-lore-row="${bookName}"]`)).toBeVisible({
      timeout: 10_000,
    });
    failing = true;
    await surface.getByRole("button", { name: "Refresh Lore" }).click();
    await expect(surface.locator('[data-ui-state="error"]')).toBeVisible({ timeout: 10_000 });
    // Contract: the last known attached row stays visible with the stale notice.
    await expect(surface.locator(`[data-ui-lore-row="${bookName}"]`)).toBeVisible({
      timeout: 1_500,
    });
  } finally {
    failing = false;
    await page.unroute(pattern).catch(() => {});
    await patchRefs(server, refs).catch(() => {});
    await session.restore();
    await deleteBook(server, bookName);
  }
});
