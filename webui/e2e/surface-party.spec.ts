// surface-party.spec.ts -- P6 Phase 2 parity spec for the `party` surface
// (ui-cutover.md 6.3; ui-remaining-surfaces.md 9.1, 12 state matrix).
//
// Mounting: the shell currently collapses its centre/rails under the known
// shell-sizing defect (visual-shell.spec.ts), so panels are mounted through the
// real window host (`windows/registry` preseeded) or the real rail drawer
// opened from the shell toolbar; every UI interaction is a real control.
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import { apiJson, gotoChat, skipUnlessFixture, writeUIState } from "./lib/harness";
import {
  listParty,
  openPopoutWindow,
  openRailSession,
  openWindowSession,
  railKey,
  recordRequests,
  restoreRow,
  saveRow,
  showRail,
} from "./lib/panels";

test.describe.configure({ mode: "serial" });

test.beforeEach(() => {
  skipUnlessFixture("base");
});

interface PartyRow {
  id: number;
  persona: number;
  config?: unknown;
}

async function listCharacters(server: E2EServer): Promise<Array<{ id: number; name: string }>> {
  const body = await apiJson<{ characters: Array<{ id: number; name: string }> }>(
    server,
    "GET",
    "/characters",
  );
  return body.characters ?? [];
}

async function putPartyRow(server: E2EServer, chatId: string, row: PartyRow): Promise<void> {
  const body: Record<string, unknown> = { persona: row.persona };
  if (row.config !== undefined) body.config = row.config;
  await apiJson(server, "PUT", `/chats/${chatId}/party/${row.id}`, body);
}

async function deleteNewPartyRows(
  server: E2EServer,
  chatId: string,
  originalIds: Set<number>,
): Promise<void> {
  const rows = await listParty(server, chatId);
  for (const row of rows) {
    if (row.id > 0 && !originalIds.has(row.id)) {
      await apiJson(server, "DELETE", `/chats/${chatId}/party/${row.id}`).catch(() => {});
    }
  }
}

test("party panel shows the pinned user row, roster, header count and member-only badge", async ({
  page,
  server,
}) => {
  const chatId = "1";
  const rows = await listParty(server, chatId);
  const members = rows.filter((row) => row.id > 0);
  expect(members.length).toBeGreaterThan(0);
  const session = await openRailSession(page, server, chatId, "left", { activeLeft: "party" });
  try {
    await expect(page.locator('[data-ui-surface="party"][data-ui-ready="surface"]')).toHaveCount(1);
    const userRow = page.locator('[data-ui-party-row="user"]');
    await expect(userRow).toBeVisible();
    // Locked state: the user placeholder has no kebab and no remove control.
    await expect(userRow.locator("[data-ui-party-kebab]")).toHaveCount(0);
    await expect(userRow.getByRole("button", { name: /remove|delete/i })).toHaveCount(0);
    await expect(page.locator('[data-ui-party-kebab="0"]')).toHaveCount(0);

    const memberRow = page.locator(`[data-ui-party-row="${members[0].id}"]`);
    await expect(memberRow).toBeVisible();
    await expect(memberRow.locator(`[data-ui-party-kebab="${members[0].id}"]`)).toBeVisible();
    await expect(memberRow.locator('[data-ui-party-badge="party"]')).toHaveText("Party");

    // Badge = roster length, members only (the user row is not counted).
    await expect(page.locator('[data-ui-badge="party"]')).toHaveText(String(members.length));
    await expect(
      page.locator('[data-ui-party-header] [data-rail-header-count]'),
    ).toHaveText(String(members.length));
  } finally {
    await session.restore();
  }
});

test("pinned user row exposes a persona selector control", async ({ page, server }) => {
  const session = await openRailSession(page, server, "1", "left", { activeLeft: "party" });
  try {
    await expect(page.locator('[data-ui-surface="party"][data-ui-ready="surface"]')).toHaveCount(1);
    const userRow = page.locator('[data-ui-party-row="user"]');
    await expect(userRow).toBeVisible();
    await expect(
      userRow.locator(
        'button, input, select, [role="button"], [role="combobox"], [data-ui-party-kebab]',
      ),
    ).not.toHaveCount(0);
  } finally {
    await session.restore();
  }
});

test("roster reads GET /chats/{id}/party through one Query load", async ({ page, server }) => {
  const requests = recordRequests(page);
  // The popout document has no chat page/session query, isolating the surface.
  const session = await openPopoutWindow(page, server, "party", "1", [railKey("party", "1")]);
  try {
    await expect(page.locator('[data-ui-surface="party"][data-ui-ready="surface"]')).toHaveCount(1);
    await expect(page.locator('[data-ui-party-row="user"]')).toBeVisible();
    const partyReads = requests.filter(
      (entry) => entry.method === "GET" && entry.pathname === "/chats/1/party",
    );
    expect(partyReads).toHaveLength(1);
  } finally {
    await session.restore();
  }
});

test("adds a member through the Combobox and POSTs only the persona, then badge updates", async ({
  page,
  server,
}) => {
  const chatId = "1";
  const original = await listParty(server, chatId);
  const originalIds = new Set(original.map((row) => row.id));
  const characters = await listCharacters(server);
  const member = original.find((row) => row.id > 0);
  expect(member).toBeDefined();
  const existingPersonas = new Set(original.map((row) => row.persona));
  const candidate = characters.find((character) => !existingPersonas.has(character.id));
  expect(candidate).toBeDefined();

  let createdId: number | undefined;
  const session = await openRailSession(page, server, chatId, "left", { activeLeft: "party" });
  try {
    await expect(page.locator('[data-ui-surface="party"][data-ui-ready="surface"]')).toHaveCount(1);
    await page.locator("[data-ui-party-add]").click();
    const dialog = page.locator('[data-ui-party-dialog="add"]');
    await expect(dialog).toBeVisible();

    const field = dialog.locator(
      '[data-ui-party-field="persona"] input, input[data-ui-party-field="persona"]',
    );
    await expect(field).toHaveCount(1);
    await field.click();
    // A character already on the roster is not offered again.
    await expect(page.locator(`[data-ui-party-option="${member!.persona}"]`)).toHaveCount(0);
    const option = page.locator(`[data-ui-party-option="${candidate!.id}"]`);
    await expect(option).toBeVisible();

    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "POST" &&
        new URL(response.url()).pathname === `/chats/${chatId}/party`,
    );
    // The collapsed shell's modal header can overlap the inline combobox
    // dropdown (visual-shell DEFECT); invoke the real option control's click.
    await option.evaluate((element) => (element as HTMLElement).click());
    const response = await responsePromise;
    expect(response.status()).toBe(201);
    const postBody = response.request().postDataJSON() as Record<string, unknown>;
    expect(postBody).toEqual({ persona: candidate!.id });
    const created = (await response.json()) as { id: number; persona: number };
    createdId = created.id;

    await expect(dialog).toHaveCount(0);
    await expect(page.locator(`[data-ui-party-row="${createdId}"]`)).toBeVisible();
    const memberCount = original.filter((row) => row.id > 0).length + 1;
    await expect(page.locator('[data-ui-badge="party"]')).toHaveText(String(memberCount));
  } finally {
    if (createdId !== undefined) {
      await apiJson(server, "DELETE", `/chats/${chatId}/party/${createdId}`).catch(() => {});
    }
    await deleteNewPartyRows(server, chatId, originalIds);
    await session.restore();
  }
});

test("member config edits write immediately with PUT and expose no draft Save", async ({
  page,
  server,
}) => {
  const chatId = "1";
  const original = await listParty(server, chatId);
  const member = original.find((row) => row.id > 0);
  expect(member).toBeDefined();
  const memberId = member!.id;
  const session = await openRailSession(page, server, chatId, "left", { activeLeft: "party" });
  try {
    await expect(page.locator('[data-ui-surface="party"][data-ui-ready="surface"]')).toHaveCount(1);
    await page.locator(`[data-ui-party-kebab="${memberId}"]`).click();
    await page.getByRole("menuitem", { name: "Edit config" }).click();
    const dialog = page.locator('[data-ui-party-dialog="member"]');
    await expect(dialog).toBeVisible();

    // No draft model in the rail: there is Done, never Save.
    await expect(dialog.getByRole("button", { name: "Save" })).toHaveCount(0);
    await expect(dialog.locator("[data-ui-save]")).toHaveCount(0);
    await expect(dialog.locator('[data-ui-party-dialog-close]')).toBeVisible();

    const enabled = dialog.locator(
      '[data-ui-party-field="enabled"] input, input[data-ui-party-field="enabled"]',
    );
    await expect(enabled).toHaveCount(1);
    const beforeChecked = await enabled.isChecked();

    const requestPromise = page.waitForRequest(
      (request) =>
        request.method() === "PUT" &&
        new URL(request.url()).pathname === `/chats/${chatId}/party/${memberId}`,
    );
    const responsePromise = page.waitForResponse(
      (response) =>
        response.request().method() === "PUT" &&
        new URL(response.url()).pathname === `/chats/${chatId}/party/${memberId}`,
    );
    await enabled.click({ force: true });
    const request = await requestPromise;
    const response = await responsePromise;
    expect(response.status()).toBe(204);
    const body = request.postDataJSON() as { persona?: number; config?: Record<string, unknown> };
    expect(body.persona).toBe(member!.persona);
    expect(body.config?.enabled).toBe(!beforeChecked);
  } finally {
    await putPartyRow(server, chatId, member!);
    await session.restore();
  }
});

test("Party settings opens the chat-settings window at the party tab", async ({ page, server }) => {
  const session = await openWindowSession(page, server, "1", [railKey("party", "1")]);
  try {
    await expect(page.locator('[data-ui-surface="party"][data-ui-ready="surface"]')).toHaveCount(1);
    await page.locator("[data-ui-party-settings]").click();
    await expect(
      page.locator('[data-ui-surface="window:chat-settings@chat:1"]'),
    ).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-ui-surface="chat-settings"]')).toBeVisible({ timeout: 10_000 });
    await expect(page.locator('[data-ui-chat-tab="party"]')).toBeVisible({ timeout: 10_000 });
    await expect(
      page.locator('[data-ui-editor-tabs] [role="tab"][aria-selected="true"]'),
    ).toHaveText("Party");
  } finally {
    await session.restore();
  }
});

test("empty state on a chat with no members shows empty copy, Add member and no badge", async ({
  page,
  server,
}) => {
  const session = await openRailSession(page, server, "2", "left", { activeLeft: "party" });
  try {
    const surface = page.locator('[data-ui-surface="party"]');
    await expect(surface).toBeVisible({ timeout: 10_000 });
    const empty = surface.locator('[data-ui-state="empty"]');
    await expect(empty).toBeVisible({ timeout: 10_000 });
    await expect(empty).toContainText("No party members yet.");
    await expect(surface.locator("[data-ui-party-add]")).toBeVisible();
    await expect(page.locator('[data-ui-badge="party"]')).toHaveCount(0);
  } finally {
    await session.restore();
  }
});

test("loading state paints the state kit skeleton with the Loading party label", async ({
  page,
  server,
}) => {
  let release: () => void = () => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route(/\/chats\/1\/party$/, async (route) => {
    await gate;
    await route.continue();
  });
  let session: Awaited<ReturnType<typeof openRailSession>> | undefined;
  try {
    session = await openRailSession(page, server, "1", "left", { activeLeft: "party" });
    const surface = page.locator('[data-ui-surface="party"]');
    await expect(surface).toBeVisible({ timeout: 10_000 });
    const loading = surface.locator('[data-ui-state="loading"]');
    await expect(loading).toBeVisible();
    await expect(loading).toHaveAttribute("aria-label", "Loading party");
    release();
    await expect(surface.locator('[data-ui-party-row="user"]')).toBeVisible({ timeout: 10_000 });
    await expect(loading).toHaveCount(0);
  } finally {
    release();
    await page.unroute(/\/chats\/1\/party$/).catch(() => {});
    if (session) await session.restore();
  }
});

test("error state shows the retryable ErrorBlock and Retry recovers", async ({ page, server }) => {
  let failing = true;
  await page.route(/\/chats\/1\/party$/, async (route) => {
    if (failing) {
      await route.fulfill({
        status: 500,
        contentType: "application/json",
        body: JSON.stringify({ error: "party unavailable", code: "boom" }),
      });
      return;
    }
    await route.continue();
  });
  const session = await openRailSession(page, server, "1", "left", { activeLeft: "party" });
  try {
    const surface = page.locator('[data-ui-surface="party"]');
    const error = surface.locator('[data-ui-state="error"]');
    await expect(error).toBeVisible({ timeout: 10_000 });
    await expect(error).toContainText("The party could not be loaded");
    failing = false;
    await error.getByRole("button", { name: "Retry" }).click();
    await expect(surface.locator('[data-ui-party-row="user"]')).toBeVisible({ timeout: 10_000 });
    await expect(error).toHaveCount(0);
  } finally {
    await page.unroute(/\/chats\/1\/party$/).catch(() => {});
    await session.restore();
  }
});

test("stale state keeps the last known roster and shows The party is out of date", async ({
  page,
  server,
}) => {
  const session = await openRailSession(page, server, "1", "left", { activeLeft: "party" });
  try {
    const surface = page.locator('[data-ui-surface="party"]');
    await expect(page.locator('[data-ui-surface="party"][data-ui-ready="surface"]')).toHaveCount(1);
    const userRow = surface.locator('[data-ui-party-row="user"]');
    await expect(userRow).toBeVisible();

    let failing = true;
    await page.route(/\/chats\/1\/party$/, async (route) => {
      if (failing) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "party unavailable", code: "boom" }),
        });
        return;
      }
      await route.continue();
    });
    await surface.getByRole("button", { name: "Refresh Party" }).click();
    const stale = surface.locator('[data-ui-state="error"]');
    await expect(stale).toBeVisible({ timeout: 10_000 });
    await expect(stale).toContainText("The party is out of date");
    // The roster keeps the last known rows while the stale notice shows.
    await expect(userRow).toBeVisible();

    failing = false;
    await stale.getByRole("button", { name: "Retry" }).click();
    await expect(stale).toHaveCount(0, { timeout: 10_000 });
    await expect(userRow).toBeVisible();
  } finally {
    await page.unroute(/\/chats\/1\/party$/).catch(() => {});
    await session.restore();
  }
});

test("hard-loading a chat reconciles persisted rail keys from another chat", async ({
  page,
  server,
}) => {
  const savedRails = await saveRow(server, "tabs", "rails");
  try {
    await writeUIState(server, "tabs", "rails", {
      rails: {
        left: {
          order: ["party@chat:2", "lore@chat:2", "queue@chat:2"],
          active: "party@chat:2",
          pinned: [],
        },
        right: {
          order: [],
          active: null,
          pinned: [],
        },
      },
      seeded: true,
    });
    await gotoChat(page, server, "1");
    await showRail(page, "left");
    await expect(page.locator('[data-rail-tab="party@chat:1"]')).toHaveCount(1);
    await expect(page.locator('[data-rail-tab="party@chat:2"]')).toHaveCount(0);
  } finally {
    await restoreRow(server, "tabs", "rails", savedRails).catch(() => {});
  }
});
