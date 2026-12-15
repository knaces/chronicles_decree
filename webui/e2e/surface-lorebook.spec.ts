// surface-lorebook.spec.ts -- P6 Phase 2 parity spec for the `lorebook`
// window/popout host over P4B's three-pane book workspace (ui-cutover.md 6.5:
// (1) 1100x760 host over the P4B book workspace; (2) three panes visible above
// 760; (3) the `chat` book type is included; (4) one footer).
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { gotoReady, readUIState, skipUnlessFixture } from "./lib/harness";
import { openRailSession, openWindowSession } from "./lib/panels";
import { createChatEntry, deleteChatEntry, seedWindows } from "./lib/readers";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

const KEY = "lorebook@chat:1";
const CHAT_ENTRY = "E2E Chat Lore Entry";
const DIRTY_ENTRY = "E2E Dirty Lore Entry";

function fieldControl(root: Locator, selector: string): Locator {
  return root.locator(`${selector}:is(input,textarea), ${selector} :is(input,textarea)`).first();
}

async function openBookEntry(
  frame: Locator,
  bookKey: string,
  entryName: string,
): Promise<void> {
  await expect(
    frame.locator(`[data-ui-lorebook-book-row][data-ui-row-key="${bookKey}"]`),
  ).toBeVisible({ timeout: 15_000 });
  await frame.locator(`[data-ui-lorebook-book-row][data-ui-row-key="${bookKey}"]`).click();
  const entry = frame.locator(`[data-ui-lorebook-entry-row="${entryName}"]`);
  await expect(entry).toBeVisible({ timeout: 15_000 });
  await entry.click();
  await expect(frame.locator("[data-ui-lorebook-entry-editor]")).toBeVisible();
  await expect(frame.locator("[data-ui-lorebook-entry-description]")).toBeVisible();
}

async function openLorebookViaLorePanel(
  page: Page,
  server: E2EServer,
): Promise<{
  frame: Locator;
  session: Awaited<ReturnType<typeof openRailSession>>;
}> {
  // 1600x1000 keeps the 1100x760 default inside the 92vw/88dvh clamp.
  await page.setViewportSize({ width: 1600, height: 1000 });
  const session = await openRailSession(page, server, "1", "left", { activeLeft: "lore" });
  await expect(
    page.locator('[data-ui-surface="lore"][data-ui-ready="surface"]'),
  ).toBeVisible({ timeout: 10_000 });
  await page.locator("[data-ui-lore-open]").click();

  const frame = page.locator(`[data-ui-surface="window:${KEY}"]`);
  await expect(frame).toBeVisible({ timeout: 10_000 });
  await expect(frame).toHaveAttribute("data-ui-ready", "surface");

  // In the wide shell the rail is a split pane, not a drawer; only the overlay
  // drawer needs dismissing before the window is interactive.
  const overlay = page.locator('[data-ui-surface="split-workspace"][data-shell-overlay="true"]');
  if ((await overlay.count()) > 0) {
    await page.mouse.click(1560, 960);
    await expect(page.locator('[data-ui-surface="rail-left"]')).toHaveCount(0, {
      timeout: 5000,
    });
  }
  return { frame, session };
}

test("Open lorebook mounts the 1100x760 window host: three panes and one footer", async ({
  page,
  server,
}) => {
  const { frame, session } = await openLorebookViaLorePanel(page, server);
  try {
    // (1) The default 1100x760 size fits this viewport and equals the frame box.
    await expect
      .poll(async () => Math.round((await frame.boundingBox())?.width ?? 0))
      .toBe(1100);
    await expect
      .poll(async () => Math.round((await frame.boundingBox())?.height ?? 0))
      .toBe(760);
    const frameBox = await frame.boundingBox();
    expect(frameBox).not.toBeNull();
    expect(frameBox!.width).toBeLessThanOrEqual(0.92 * 1600 + 1);
    expect(frameBox!.height).toBeLessThanOrEqual(0.88 * 1000 + 1);

    // Window body: the P4B workspace mounted in the window host.
    const body = frame.locator('[data-ui-surface="lorebook"][data-ui-ready="surface"]');
    await expect(body).toHaveCount(1);
    await expect(
      frame.locator('[data-ui-editor-root][data-ui-editor-host="window"]'),
    ).toHaveCount(1);
    await expect(frame.locator("[data-ui-window-title]")).toHaveText("Lorebook");
    await expect(frame.locator("[data-ui-lorebook]")).toHaveCount(1);
    await expect(frame.locator("[data-ui-lorebook][data-ui-lorebook-compact]")).toHaveCount(0);

    // (2) Three panes side by side above the 760 container breakpoint.
    const regions = frame.locator("[data-ui-lorebook-region]");
    await expect(regions).toHaveCount(3);
    const books = frame.locator('[data-ui-lorebook-region="books"]');
    const entries = frame.locator('[data-ui-lorebook-region="entries"]');
    const editor = frame.locator('[data-ui-lorebook-region="editor"]');
    for (const region of [books, entries, editor]) {
      await expect(region).toBeVisible();
    }
    const booksBox = await books.boundingBox();
    const entriesBox = await entries.boundingBox();
    const editorBox = await editor.boundingBox();
    expect(booksBox).not.toBeNull();
    expect(entriesBox).not.toBeNull();
    expect(editorBox).not.toBeNull();
    expect(booksBox!.width).toBeGreaterThan(100);
    expect(entriesBox!.width).toBeGreaterThan(100);
    expect(editorBox!.width).toBeGreaterThan(100);
    expect(booksBox!.x + booksBox!.width).toBeLessThanOrEqual(entriesBox!.x + 1);
    expect(entriesBox!.x + entriesBox!.width).toBeLessThanOrEqual(editorBox!.x + 1);

    // (4) One action region; the window host has no transfer Close (the P2
    // title bar owns Close, P5.7 D-7-1).
    await expect(frame.locator("[data-ui-action-region]")).toHaveCount(1);
    await expect(frame.locator("[data-ui-transfer]")).toHaveCount(0);
    await expect(frame.locator('[data-ui-transfer="close"]')).toHaveCount(0);
    await expect(frame.getByRole("button", { name: "Close window" })).toHaveCount(1);
  } finally {
    await session.restore();
  }
});

test("the 1100x760 default clamps to 88dvh on the default 1280x720 viewport", async ({
  page,
  server,
}) => {
  // Desktop Chrome default viewport: 1280x720. maxHeight = 88dvh = 633.6px, so
  // the 760px default height clamps to 633px; width stays 1100px.
  const session = await openWindowSession(page, server, "1", [KEY]);
  try {
    const frame = page.locator(`[data-ui-surface="window:${KEY}"]`);
    await expect(frame).toBeVisible({ timeout: 10_000 });
    await expect(frame).toHaveAttribute("data-ui-ready", "surface");
    await expect
      .poll(async () => Math.round((await frame.boundingBox())?.width ?? 0))
      .toBe(1100);
    await expect
      .poll(async () => Math.round((await frame.boundingBox())?.height ?? 0))
      .toBe(Math.floor(0.88 * 720));
    const box = await frame.boundingBox();
    expect(box!.width).toBeLessThanOrEqual(0.92 * 1280 + 1);
    expect(box!.height).toBeLessThanOrEqual(0.88 * 720 + 1);
  } finally {
    await session.restore();
  }
});

test("chat book type is included and loads chat-scoped entries", async ({ page, server }) => {
  await deleteChatEntry(server, "1", CHAT_ENTRY);
  await createChatEntry(server, "1", CHAT_ENTRY, "Chat-scoped lorebook entry.");
  const session = await openWindowSession(page, server, "1", [KEY]);
  try {
    const frame = page.locator(`[data-ui-surface="window:${KEY}"]`);
    await expect(frame).toBeVisible({ timeout: 10_000 });
    await expect(frame).toHaveAttribute("data-ui-ready", "surface");
    await expect(frame.locator("[data-ui-lorebook]")).toBeVisible({ timeout: 15_000 });

    // The chat type chip and the chat 1 book row are part of the one book list.
    // Mantine Chip attaches the data hook to its hidden input; the label is the
    // visible text "chat (N)".
    const booksPane = frame.locator('[data-ui-lorebook-region="books"]');
    await expect(
      booksPane.locator('[data-ui-lorebook-chip="chat"]'),
      "chat book-type chip",
    ).toHaveCount(1, { timeout: 15_000 });
    await expect(booksPane.getByText(/chat \(\d+\)/)).toBeVisible();
    const chatBook = frame.locator(
      '[data-ui-lorebook-book-row][data-ui-row-key="book:chat:1"]',
    );
    await expect(chatBook).toBeVisible({ timeout: 15_000 });
    await expect(chatBook).toContainText("Chat 1");
    await expect(
      chatBook.locator("[data-ui-lorebook-book-badge]").filter({ hasText: "chat" }),
    ).toHaveCount(1);

    await openBookEntry(frame, "book:chat:1", CHAT_ENTRY);
    const description = fieldControl(frame, "[data-ui-lorebook-entry-description]");
    await expect(description).toHaveValue("Chat-scoped lorebook entry.");
  } finally {
    await session.restore();
    await deleteChatEntry(server, "1", CHAT_ENTRY);
  }
});

test("dirty window close via Escape opens the guard sheet; Stay keeps it; Discard closes", async ({
  page,
  server,
}) => {
  await deleteChatEntry(server, "1", DIRTY_ENTRY);
  await createChatEntry(server, "1", DIRTY_ENTRY, "Seed description for the guard test.");
  const { frame, session } = await openLorebookViaLorePanel(page, server);
  try {
    await openBookEntry(frame, "book:chat:1", DIRTY_ENTRY);

    const description = fieldControl(frame, "[data-ui-lorebook-entry-description]");
    await description.fill("Dirty unsaved lorebook description.");
    await expect(
      frame.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);

    // Escape on the focused window frame (the overlay stack ignores editable
    // targets, so target the frame itself).
    await frame.press("Escape");
    await expect(page.locator("[data-ui-dialog-stay]")).toBeVisible();
    await expect(page.locator("[data-ui-dialog-save]")).toBeVisible();
    await expect(page.locator("[data-ui-dialog-discard]")).toBeVisible();
    await page.locator("[data-ui-dialog-stay]").click();
    await expect(page.locator("[data-ui-dialog-stay]")).toHaveCount(0);
    await expect(frame).toBeVisible();
    await expect(
      frame.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);

    await frame.press("Escape");
    await expect(page.locator("[data-ui-dialog-discard]")).toBeVisible();
    await page.locator("[data-ui-dialog-discard]").click();
    await expect(frame).toHaveCount(0, { timeout: 10_000 });
    await expect
      .poll(async () => {
        const row = await readUIState(server, "windows", "registry");
        const value = row?.value as { open?: unknown } | undefined;
        return Array.isArray(value?.open) ? value.open.includes(KEY) : false;
      })
      .toBe(false);
  } finally {
    await session.restore();
    await deleteChatEntry(server, "1", DIRTY_ENTRY);
  }
});

test("a restored lorebook window guards its dirty draft on Escape close", async ({
  page,
  server,
}) => {
  await deleteChatEntry(server, "1", DIRTY_ENTRY);
  await createChatEntry(server, "1", DIRTY_ENTRY, "Seed description for the restored guard test.");
  const session = await openWindowSession(page, server, "1", [KEY]);
  try {
    const frame = page.locator(`[data-ui-surface="window:${KEY}"]`);
    await expect(frame).toBeVisible({ timeout: 10_000 });
    await expect(frame).toHaveAttribute("data-ui-ready", "surface");
    await openBookEntry(frame, "book:chat:1", DIRTY_ENTRY);
    const description = fieldControl(frame, "[data-ui-lorebook-entry-description]");
    await description.fill("Dirty restored window description.");
    await expect(
      frame.locator('[data-ui-action-region][data-ui-dirty="true"]'),
    ).toHaveCount(1);
    await frame.press("Escape");
    await expect(page.locator("[data-ui-dialog-stay]")).toBeVisible({ timeout: 3000 });
  } finally {
    await session.restore();
    await deleteChatEntry(server, "1", DIRTY_ENTRY);
  }
});

test("a lorebook key with no numeric chat renders the in-place empty state", async ({
  page,
  server,
}) => {
  const restore = await seedWindows(server, { "lorebook@chat:abc": "popout" });
  try {
    await gotoReady(page, server.uiUrl("window/lorebook?chat=abc"));
    const frame = page.locator('[data-ui-surface="window:lorebook@chat:abc"]');
    await expect(frame).toHaveCount(1, { timeout: 10_000 });
    await expect(frame).toHaveAttribute("data-ui-ready", "surface");
    const surface = frame.locator('[data-ui-surface="lorebook"]');
    await expect(surface).toBeVisible();
    await expect(surface.locator('[data-ui-state="empty"]')).toContainText(
      "No chat selected.",
    );
    await expect(frame.locator("[data-ui-lorebook-region]")).toHaveCount(0);
    await expect(frame.locator("[data-ui-editor-root]")).toHaveCount(0);
  } finally {
    await restore();
  }
});
