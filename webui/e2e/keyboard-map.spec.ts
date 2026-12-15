// ui-cutover.md 7.3 row 22 -- keyboard map.
// Pass criterion: spec 4.8 combos fire in scope; help sheet matches the registry.
//
// The help sheet renders `helpEntries()` (shell/key-scope.ts) verbatim: the
// expected rows below mirror the registered bindings of the chat route and the
// dirty settings editor, and the sheet is re-read on each open.
import type { Locator, Page } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { apiJson, gotoChat, gotoReady, readUIState, skipUnlessFixture } from "./lib/harness";
import {
  expectWindowReady,
  historyKey,
  seedWindows,
  windowFrame,
} from "./lib/readers";
import { focusNonEditable } from "./lib/app-flows";
import {
  createScratchChat,
  deleteScratchChat,
  openChat,
  trackRequests,
} from "./lib/chat-flows";
import {
  cleanupCreatedWork,
  restoreRow,
  saveRow,
  sendComposerCommand,
  type SavedRow,
} from "./lib/panels";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

interface RowSpec {
  id: string;
  group: string;
  label: string;
  chord: string;
}

const SHELL_ROWS: RowSpec[] = [
  { id: "shell.toggleLeftRail", group: "Layout", label: "Toggle left rail", chord: "Ctrl/Cmd+B" },
  {
    id: "shell.toggleRightRail",
    group: "Layout",
    label: "Toggle right rail",
    chord: "Ctrl/Cmd+Shift+B",
  },
  { id: "shell.spotlight", group: "Navigation", label: "Open spotlight", chord: "Ctrl/Cmd+K" },
  {
    id: "shell.shortcutHelp",
    group: "Navigation",
    label: "Keyboard shortcuts",
    chord: "Shift+?",
  },
  { id: "shell.closeActiveTab", group: "Tabs", label: "Close active tab", chord: "Alt+W" },
];

const CHAT_ROWS: RowSpec[] = [
  ...SHELL_ROWS,
  {
    id: "chat.stream.previousTurn",
    group: "Chat",
    label: "Previous turn",
    chord: "Alt+ArrowUp",
  },
  { id: "chat.stream.nextTurn", group: "Chat", label: "Next turn", chord: "Alt+ArrowDown" },
  { id: "chat.stream.latest", group: "Chat", label: "Jump to latest", chord: "Alt+End" },
  {
    id: "chat.stream.previousVariant",
    group: "Chat",
    label: "Previous variant",
    chord: "Alt+ArrowLeft",
  },
  {
    id: "chat.stream.nextVariant",
    group: "Chat",
    label: "Next variant",
    chord: "Alt+ArrowRight",
  },
  { id: "composer.commit", group: "Composer", label: "Send message", chord: "Ctrl/Cmd+Enter" },
  { id: "jobs.toggleDock", group: "Jobs", label: "Toggle job dock", chord: "Ctrl/Cmd+J" },
];

const EDITOR_SAVE_ROW: RowSpec = {
  id: "editor.save",
  group: "Editor",
  label: "Save draft",
  chord: "Ctrl/Cmd+S",
};

async function openHelp(page: Page): Promise<Locator> {
  await focusNonEditable(page);
  await page.keyboard.press("Shift+?");
  const help = page.locator("[data-ui-shortcut-help]");
  await expect(help).toBeVisible();
  return help;
}

async function closeHelp(page: Page): Promise<void> {
  await page.keyboard.press("Escape");
  await expect(page.locator("[data-ui-shortcut-help]")).toHaveCount(0);
}

/** Closes the sheet through its header close button (not a keyboard layer test). */
async function closeHelpByButton(page: Page): Promise<void> {
  const dialog = page.getByRole("dialog", { name: "Keyboard shortcuts" });
  await dialog.getByRole("button").first().click();
  await expect(page.locator("[data-ui-shortcut-help]")).toHaveCount(0);
}

async function rowIds(help: Locator): Promise<string[]> {
  return help
    .locator("[data-ui-shortcut-row]")
    .evaluateAll((nodes) =>
      nodes.map((node) => node.getAttribute("data-ui-shortcut-row") ?? ""),
    );
}

async function assertHelpRows(help: Locator, expected: readonly RowSpec[]): Promise<void> {
  await expect(pageDialogFor(help)).toHaveCount(1);
  for (const spec of expected) {
    const row = help.locator(
      `[data-ui-shortcut-group="${spec.group}"] [data-ui-shortcut-row="${spec.id}"]`,
    );
    await expect(row, `help row ${spec.id}`).toHaveCount(1);
    await expect(row).toContainText(spec.label);
    await expect(row.locator("kbd")).toHaveText(spec.chord);
  }
  const ids = await rowIds(help);
  expect([...ids].sort()).toEqual(expected.map((spec) => spec.id).sort());
}

function pageDialogFor(help: Locator): Locator {
  return help.page().getByRole("dialog", { name: "Keyboard shortcuts" });
}

async function readTabsRailsRow(server: E2EServer): Promise<{
  orderLeft: string[];
  activeLeft: string | null;
} | null> {
  const row = await readUIState(server, "tabs", "rails", "ui");
  const value = row?.value;
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  const rails = (value as { rails?: unknown }).rails;
  if (typeof rails !== "object" || rails === null) return null;
  const left = (rails as { left?: unknown }).left;
  if (typeof left !== "object" || left === null) return null;
  const order = Array.isArray((left as { order?: unknown }).order)
    ? ((left as { order: unknown[] }).order.filter(
        (item): item is string => typeof item === "string",
      ) as string[])
    : [];
  const activeRaw = (left as { active?: unknown }).active;
  return {
    orderLeft: order,
    activeLeft: typeof activeRaw === "string" ? activeRaw : null,
  };
}

async function streamPosition(page: Page): Promise<{ top: number; max: number }> {
  return page.evaluate(() => {
    const element = document.getElementById("chat-stream");
    if (!element) return { top: -1, max: -1 };
    return {
      top: element.scrollTop,
      max: Math.max(0, element.scrollHeight - element.clientHeight),
    };
  });
}

test("the help sheet renders the registered bindings grouped with formatted chords", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  const help = await openHelp(page);
  await assertHelpRows(help, CHAT_ROWS);
  // Distinctive registry rows and chord formatting.
  const latest = help.locator('[data-ui-shortcut-row="chat.stream.latest"]');
  await expect(latest).toContainText("Jump to latest");
  await expect(latest.locator("kbd")).toHaveText("Alt+End");
  const jobDock = help.locator('[data-ui-shortcut-row="jobs.toggleDock"]');
  await expect(jobDock).toContainText("Toggle job dock");
  await expect(jobDock.locator("kbd")).toHaveText("Ctrl/Cmd+J");
  await closeHelp(page);
});

test("the help sheet follows the registry: dirty editor adds editor.save, clean removes it", async ({
  page,
  server,
}) => {
  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-page="profile"]')).toBeVisible();
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(name).toBeVisible();

  // Clean editor: no Save draft binding registered.
  let help = await openHelp(page);
  await assertHelpRows(help, SHELL_ROWS);
  await expect(help.locator('[data-ui-shortcut-row="editor.save"]')).toHaveCount(0);
  await closeHelpByButton(page);

  await name.fill("E2E help dirty name");
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);

  help = await openHelp(page);
  await assertHelpRows(help, [...SHELL_ROWS, EDITOR_SAVE_ROW]);
  const saveRowLocator = help.locator('[data-ui-shortcut-row="editor.save"]');
  await expect(saveRowLocator).toContainText("Save draft");
  await expect(saveRowLocator.locator("kbd")).toHaveText("Ctrl/Cmd+S");
  await closeHelpByButton(page);
  // The sheet closed only itself; the dirty draft remains.
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);
});

test("Esc closes only the shortcut help sheet over a settings editor", async ({
  page,
  server,
}) => {
  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-page="profile"]')).toBeVisible();
  const help = await openHelp(page);
  await expect(page.locator('[data-ui-shortcut-help]')).toHaveCount(1);
  await closeHelp(page);
  expect(new URL(page.url()).pathname).toBe(new URL(server.uiUrl("settings/profile")).pathname);
  await expect(page.locator('[data-ui-page="profile"]')).toHaveCount(1);
});

test("Ctrl+K opens Spotlight and Esc closes it", async ({ page, server, chatId }) => {
  await gotoChat(page, server, chatId);
  await focusNonEditable(page);
  await page.keyboard.press("Control+k");
  const spotlight = page.getByRole("dialog").filter({ has: page.locator("input") });
  await expect(spotlight).toHaveCount(1);
  const input = spotlight.locator("input").first();
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(spotlight).toHaveCount(0);
});

test("Ctrl+K opens Spotlight while the composer textarea is focused (editable allowlist)", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  const input = page.locator('[data-ui-surface="composer"] [data-composer-input]');
  await input.focus();
  await expect(input).toBeFocused();
  await page.keyboard.press("Control+k");
  const spotlight = page.getByRole("dialog").filter({ has: page.locator("input") });
  await expect(spotlight).toHaveCount(1);
  await page.keyboard.press("Escape");
  await expect(spotlight).toHaveCount(0);
});

test("Ctrl+B and Ctrl+Shift+B toggle the left and right rails", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  await focusNonEditable(page);

  // The main-bar toggles own the shortcut state; each expanded rail header
  // also has a collapse chevron that references the same rail nav id. On the
  // wide fixture the rails start expanded (the shell fills the viewport).
  const leftToggle = page.locator('header button[aria-controls="rail-left"]');
  const rightToggle = page.locator('header button[aria-controls="rail-right"]');
  const leftRail = page.locator('[data-ui-surface="rail-left"]');
  const rightRail = page.locator('[data-ui-surface="rail-right"]');
  await expect(leftToggle).toHaveCount(1);
  await expect(rightToggle).toHaveCount(1);
  await expect(leftToggle).toHaveAttribute("aria-expanded", "true");
  await expect(rightToggle).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Control+b");
  await expect(leftToggle).toHaveAttribute("aria-expanded", "false");
  await expect(leftRail).toHaveAttribute("data-rail-collapsed", "true");
  await expect(rightToggle).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Control+b");
  await expect(leftToggle).toHaveAttribute("aria-expanded", "true");
  await expect(leftRail).not.toHaveAttribute("data-rail-collapsed", "true");
  await expect(rightToggle).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Control+Shift+b");
  await expect(rightToggle).toHaveAttribute("aria-expanded", "false");
  await expect(rightRail).toHaveAttribute("data-rail-collapsed", "true");
  await expect(leftToggle).toHaveAttribute("aria-expanded", "true");

  await page.keyboard.press("Control+Shift+b");
  await expect(rightToggle).toHaveAttribute("aria-expanded", "true");
  await expect(rightRail).not.toHaveAttribute("data-rail-collapsed", "true");
});

test("chat scope Alt+End, Alt+Up/Down, and Alt+Left/Right fire on the stream", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  await expect(page.locator('[data-ui-surface="chat-stream"]')).toBeVisible();
  await expect(page.locator("[data-stream-turn]").first()).toBeVisible();

  // Probe the document keydown event's consumed state. Scroll movement is
  // asserted when the stream can scroll, while every scoped chord must still be
  // consumed.
  await page.evaluate(() => {
    const probe = window as unknown as {
      __e2eAltKeys?: Array<{ key: string; prevented: boolean }>;
    };
    probe.__e2eAltKeys = [];
    document.addEventListener("keydown", (event) => {
      if (!event.altKey || event.key === "Alt") return;
      probe.__e2eAltKeys?.push({ key: event.key, prevented: event.defaultPrevented });
    });
  });
  const scrollable = (await streamPosition(page)).max > 10;
  const stream = page.locator("#chat-stream");
  if (scrollable) {
    await page.evaluate(() => {
      const element = document.getElementById("chat-stream");
      if (element) element.scrollTop = 0;
    });
    await expect.poll(async () => (await streamPosition(page)).top).toBe(0);
  }
  await stream.focus();
  await page.keyboard.press("Alt+End");
  if (scrollable) {
    await expect
      .poll(async () => {
        const position = await streamPosition(page);
        return Math.abs(position.max - position.top) <= 2;
      })
      .toBe(true);
  }
  const beforeUp = (await streamPosition(page)).top;
  await page.keyboard.press("Alt+ArrowUp");
  if (scrollable) {
    await expect
      .poll(async () => (await streamPosition(page)).top)
      .toBeLessThan(beforeUp - 5);
  }
  const afterUp = (await streamPosition(page)).top;
  await page.keyboard.press("Alt+ArrowDown");
  if (scrollable) {
    await expect
      .poll(async () => (await streamPosition(page)).top)
      .toBeGreaterThan(afterUp + 5);
  }
  const urlBefore = page.url();
  await page.keyboard.press("Alt+ArrowLeft");
  await page.keyboard.press("Alt+ArrowRight");
  const altKeys = await page.evaluate(() => {
    const probe = window as unknown as {
      __e2eAltKeys?: Array<{ key: string; prevented: boolean }>;
    };
    return probe.__e2eAltKeys ?? [];
  });
  expect(altKeys.map((entry) => entry.key)).toEqual([
    "End",
    "ArrowUp",
    "ArrowDown",
    "ArrowLeft",
    "ArrowRight",
  ]);
  expect(altKeys.every((entry) => entry.prevented)).toBe(true);
  expect(page.url()).toBe(urlBefore);
  await expect(page.locator('[data-ui-surface="chat-stream"]')).toBeVisible();
});

test("composer slash menu opens on /, keeps focus, inserts on Enter, and Esc closes/blurs", async ({
  page,
  server,
  chatId,
}) => {
  await gotoChat(page, server, chatId);
  const input = page.locator('[data-ui-surface="composer"] [data-composer-input]');
  const slashMenu = page.locator('[data-ui-surface="slash-menu"]');
  await input.focus();
  await expect(input).toBeFocused();

  await input.press("/");
  await expect(slashMenu).toBeVisible();
  await expect(input).toBeFocused();
  await expect(slashMenu.locator('[role="option"]').first()).toBeVisible();
  await expect(slashMenu).toContainText("/image");

  await page.keyboard.press("Escape");
  await expect(slashMenu).toHaveCount(0);
  await expect(input).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(input).not.toBeFocused();

  // Enter on a filtered slash option inserts without sending.
  const requests = trackRequests(page);
  try {
    await input.focus();
    await input.fill("");
    await input.pressSequentially("/ima");
    await expect(slashMenu).toBeVisible();
    await expect(slashMenu).toContainText("/image");
    await input.press("Enter");
    await expect(slashMenu).toHaveCount(0);
    await expect(input).toHaveValue("/image ");
    expect(requests.count(`/chats/${chatId}/reply`, "POST")).toBe(0);
    expect(requests.count(`/chats/${chatId}/images`, "POST")).toBe(0);
  } finally {
    requests.dispose();
    await input.fill("");
  }

  // Shift+Enter inserts a newline instead of sending.
  await input.focus();
  await input.fill("line one");
  await input.press("Shift+Enter");
  await input.pressSequentially("line two");
  await expect(input).toHaveValue("line one\nline two");
  await input.fill("");
});

test("composer Ctrl+Enter sends through the registered commit binding", async ({
  page,
  server,
  fixtureMeta,
}) => {
  const chatId = await createScratchChat(server, fixtureMeta, "E2E keyboard ctrl enter");
  try {
    await openChat(page, server, chatId);
    const input = page.locator('[data-ui-surface="composer"] [data-composer-input]');
    await input.focus();
    await input.fill("Keyboard ctrl enter prompt");
    const replyRequest = page.waitForRequest((request) => {
      if (request.method() !== "POST") return false;
      return new URL(request.url()).pathname === `/chats/${chatId}/reply`;
    });
    await input.press("Control+Enter");
    await replyRequest;
  } finally {
    await deleteScratchChat(server, chatId);
  }
});

test("Ctrl+S on a dirty profile page saves through the editor.save binding", async ({
  page,
  server,
}) => {
  const profile = await apiJson<Record<string, unknown>>(server, "GET", "/user");
  const patches: Array<Record<string, unknown>> = [];
  await page.route(
    (url) => url.pathname === "/user",
    async (route) => {
      if (route.request().method() !== "PATCH") {
        await route.continue();
        return;
      }
      const body = route.request().postDataJSON() as Record<string, unknown>;
      patches.push(body);
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          ...profile,
          ...body,
          updated_at: "2099-01-01T00:00:00.000000001Z",
        }),
      });
    },
  );

  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator('[data-ui-page="profile"]')).toBeVisible();
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(name).toBeVisible();
  await name.fill("E2E keyboard save name");
  await expect(page.locator('[data-ui-action-region][data-ui-dirty="true"]')).toHaveCount(1);

  await page.keyboard.press("Control+s");
  await expect.poll(() => patches.length).toBe(1);
  expect(patches[0]).toMatchObject({ name: "E2E keyboard save name" });
  await expect(page.locator("[data-ui-action-region]").first()).toHaveAttribute(
    "data-ui-dirty",
    "false",
  );
});

test("Esc closes the topmost layer only: help sheet first, then the window", async ({
  page,
  server,
  chatId,
}) => {
  const key = historyKey(chatId);
  const restoreRegistry = await seedWindows(server, { [key]: "window" });
  try {
    await gotoChat(page, server, chatId);
    await expectWindowReady(page, key);
    const frame = windowFrame(page, key);
    await frame.focus();
    await page.keyboard.press("Shift+?");
    const help = page.locator("[data-ui-shortcut-help]");
    await expect(help).toBeVisible();

    await page.keyboard.press("Escape");
    await expect(help).toHaveCount(0);
    await expect(frame).toHaveCount(1);
    await expect(page.locator('[data-ui-surface="shell"]')).toHaveCount(1);

    await frame.focus();
    await page.keyboard.press("Escape");
    await expect(frame).toHaveCount(0);
    await expect
      .poll(async () => {
        const row = await readUIState(server, "windows", "registry", "ui");
        const open = (row?.value as { open?: unknown } | undefined)?.open;
        return Array.isArray(open) && open.includes(key);
      })
      .toBe(false);
  } finally {
    await restoreRegistry();
  }
});

test("Alt+W closes the active rail tab after opening the left rail", async ({
  page,
  server,
  chatId,
}) => {
  const partyKey = `party@chat:${chatId}`;
  const loreKey = `lore@chat:${chatId}`;
  let savedRails: SavedRow | null = null;
  try {
    await gotoChat(page, server, chatId);
    savedRails = await saveRow(server, "tabs", "rails");
    await focusNonEditable(page);
    await page.keyboard.press("Control+b");
    await expect(page.locator('[data-ui-surface="rail-left"]')).toBeVisible();
    const loreTab = page.locator(
      `[data-ui-surface="rail-left"] [data-rail-tab="${loreKey}"]`,
    );
    const partyTab = page.locator(
      `[data-ui-surface="rail-left"] [data-rail-tab="${partyKey}"]`,
    );
    await expect(partyTab).toHaveCount(1);
    await expect(loreTab).toHaveCount(1);
    await loreTab.click();
    await expect(loreTab).toHaveAttribute("aria-selected", "true");

    await page.keyboard.press("Alt+w");
    await expect(loreTab).toHaveCount(0);
    await expect(partyTab).toHaveCount(1);
    await expect
      .poll(async () => (await readTabsRailsRow(server))?.orderLeft ?? [])
      .not.toContain(loreKey);
  } finally {
    if (savedRails !== null) {
      await restoreRow(server, "tabs", "rails", savedRails).catch(() => {});
    }
  }
});

test("Ctrl+J toggles the job dock", async ({ page, server, fixtureMeta }) => {
  const chatId = await createScratchChat(server, fixtureMeta, "E2E keyboard dock");
  const jobIds: string[] = [];
  const imageIds: number[] = [];
  try {
    await openChat(page, server, chatId);
    const result = await sendComposerCommand(page, "/image [slow] keyboard dock probe");
    expect(result.status).toBe(202);
    if (typeof result.body.job?.id === "string") jobIds.push(result.body.job.id);
    if (typeof result.body.image?.id === "number") imageIds.push(result.body.image.id);

    const dock = page.locator('[data-ui-surface="job-dock"]');
    await expect(dock).toBeVisible({ timeout: 10_000 });
    await expect(dock).toHaveAttribute("data-job-dock", "expanded");
    await focusNonEditable(page);
    await page.keyboard.press("Control+j");
    await expect(dock).toHaveAttribute("data-job-dock", "collapsed");
    await page.keyboard.press("Control+j");
    await expect(dock).toHaveAttribute("data-job-dock", "expanded");
  } finally {
    await cleanupCreatedWork(server, chatId, jobIds, imageIds).catch(() => {});
    await deleteScratchChat(server, chatId);
  }
});
