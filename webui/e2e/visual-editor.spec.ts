// Visual gate, editor family (ui-cutover.md 8.1, 8.2; design spec 3.8;
// sec. 18 Phase 2).
//
// 24 editor baselines (12 states x dark/light) plus the canonical contrast
// baseline (dirty, `contrast/editor/dirty.png`, sec. 8.2 contrast family), names
// `<scheme>/editor/<state>.png` stored under `e2e/__screenshots__/` by
// `snapshotPathTemplate` in playwright.config.ts.
//
// Fixed visual context (8.1): 1280x900 viewport, DPR 1, en-US, UTC, reduced
// motion. Capture platform: locally recorded on the host's installed Playwright
// 1.66 Chromium (Windows, Segoe UI) because Docker is unavailable; the pinned
// e2e/IMAGE digest remains the CI reference.
//
// Fixture: `states` (the `States Quick Reply` row). The profile form states and
// the users admin gate do not depend on the states-only rows, but the suite is
// gated on `states` as the editor fixture and the quick-reply states use it.
//
// Canonical pages and capture targets:
// - clean/dirty/saving/saved/save-error/validation/conflict: `/settings/profile`,
//   target `[data-ui-editor-root][data-ui-surface="editor"]`, Name textbox via
//   role `textbox` name `Name`.
// - delete-confirm: `/settings/quick-replies`, `States Quick Reply` selected.
//   The confirm comes from `shell/dialogs.tsx` (a portalled Mantine modal with
//   no data-ui root except `[data-ui-confirm-input]` for typed confirms; a
//   single quick-reply delete is not typed). Target is the visible `role="dialog"`
//   modal containing the name, not the viewport.
// - deleting: same quick-reply selection. No dedicated `deleting` editor state
//   hook exists; the actual visible state while the mocked DELETE is pending is
//   the footer Delete action disabled (`[data-ui-action-destructive]`). Target
//   is the editor root.
// - empty-new: New row (`data-ui-row-key="new"`, selection `qr:new`), target is
//   the editor root showing `[data-ui-qr-editor]` with empty fields.
// - locked: route-mock `GET /auth/status` as a non-admin (`role: "user"`) and
//   request `/settings/users`. The settings collection host keeps the URL and
//   renders the admin-scoped collection's locked surface in place
//   (`[data-ui-users-absent]`, "Admin required") inside the page EditorShell,
//   with no admin data read. The baseline captures that locked editor root.
// - loading: `GET /auth/status` held pending; target is
//   `[data-ui-surface="settings-skeleton"][aria-busy="true"]` (the settings
//   pages carry no data-ui-ready hook).
//
// Isolation: every test gets a fresh page; the theme row is restored via the
// applyScheme restore; profile PATCH writes are always fulfilled by a route so
// the fixture profile never changes; quick-reply DELETE is blocked or fulfilled
// by a route so the fixture row is never deleted; the confirm dialog is closed
// without confirming in delete-confirm.
import type { Locator, Page, Request } from "@playwright/test";
import { expect, test } from "./fixtures";
import type { E2EServer } from "./fixtures";
import {
  apiJson,
  applyScheme,
  gotoReady,
  shot,
  skipUnlessFixture,
  waitForVisualReady,
} from "./lib/visual";
import type { ColorScheme } from "./lib/visual";

test.use({
  viewport: { width: 1280, height: 900 },
  deviceScaleFactor: 1,
  locale: "en-US",
  timezoneId: "UTC",
  reducedMotion: "reduce",
});

test.beforeEach(() => {
  skipUnlessFixture("states");
});

const EDITOR_ROOT = '[data-ui-editor-root][data-ui-surface="editor"]';
const ACTION_REGION = "[data-ui-action-region]";
const SETTINGS_PAGE = '[data-ui-surface="settings-page"]';
const SKELETON = '[data-ui-surface="settings-skeleton"][aria-busy="true"]';
const QUICK_REPLY = "States Quick Reply";
const QUICK_REPLY_TEXT = "States quick reply text.";
const QUICK_REPLY_DELETE = /\/quickreplies\/States%20Quick%20Reply(\?|$)/;
const PROFILE_PATCH = /\/user(\?|$)/;
const AUTH_STATUS = /\/auth\/status(\?|$)/;

interface Hold {
  promise: Promise<void>;
  release(): void;
}

function createHold(): Hold {
  let released = false;
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = () => {
      if (released) return;
      released = true;
      resolve();
    };
  });
  return { promise, release };
}

interface PatchAnswer {
  status: number;
  body: Record<string, unknown>;
  hold?: Hold;
}

interface ProfilePatchControl {
  bodies: Record<string, unknown>[];
  dispose(): Promise<void>;
}

/**
 * Fulfils every PATCH /user in the page so the fixture profile is never
 * mutated. Non-PATCH /user requests (the load read) continue to the server.
 */
async function interceptProfilePatch(
  page: Page,
  reply: (body: Record<string, unknown>) => PatchAnswer,
): Promise<ProfilePatchControl> {
  const bodies: Record<string, unknown>[] = [];
  const holds: Hold[] = [];
  await page.route(PROFILE_PATCH, async (route) => {
    if (route.request().method() !== "PATCH") {
      await route.continue();
      return;
    }
    const body = (route.request().postDataJSON() ?? {}) as Record<string, unknown>;
    bodies.push(body);
    const answer = reply(body);
    if (answer.hold) {
      holds.push(answer.hold);
      await answer.hold.promise;
    }
    await route.fulfill({
      status: answer.status,
      contentType: "application/json",
      body: JSON.stringify(answer.body),
    });
  });
  let disposed = false;
  return {
    bodies,
    async dispose() {
      if (disposed) return;
      disposed = true;
      for (const hold of holds) hold.release();
      await page.unroute(PROFILE_PATCH).catch(() => {});
    },
  };
}

function profileEcho(body: Record<string, unknown>): Record<string, unknown> {
  return {
    name: typeof body.name === "string" ? body.name : "",
    note: typeof body.note === "string" ? body.note : "",
    updated_at: "2026-12-14T00:00:00Z",
    config: {},
  };
}

interface ProfileView {
  editor: Locator;
  region: Locator;
  name: Locator;
}

async function gotoProfile(page: Page, server: E2EServer): Promise<ProfileView> {
  await gotoReady(page, server.uiUrl("settings/profile"));
  await expect(page.locator(SETTINGS_PAGE)).toHaveCount(1);
  const editor = page.locator(EDITOR_ROOT);
  await expect(editor).toHaveCount(1);
  const name = page.getByRole("textbox", { name: "Name", exact: true });
  await expect(name).toBeVisible();
  // The identity channel is loaded; the fixture profile name is non-empty.
  await expect(name).not.toHaveValue("");
  const region = page.locator(ACTION_REGION);
  await expect(region).toHaveCount(1);
  await expect(region).toHaveAttribute("data-ui-save-state", "clean");
  await expect(region).toHaveAttribute("data-ui-dirty", "false");
  // The sessions query is independent of the draft; wait for it to settle.
  await expect(page.locator('[data-ui-section="sessions"]')).not.toContainText(
    "Loading sessions...",
  );
  return { editor, region, name };
}

async function editProfileName(page: Page, name: Locator, value: string): Promise<void> {
  await name.click();
  await name.fill(value);
  const region = page.locator(ACTION_REGION);
  await expect(region).toHaveAttribute("data-ui-dirty", "true");
  await expect(region).toHaveAttribute("data-ui-save-state", "dirty");
  await expect(page.locator("[data-ui-save-label]")).toHaveText("Unsaved changes");
  await expect(page.locator("[data-ui-save]")).toBeEnabled();
}

function inputIn(scope: Locator, selector: string): Locator {
  return scope
    .locator(`${selector}:is(input,textarea), ${selector} :is(input,textarea)`)
    .first();
}

async function gotoQuickReplies(
  page: Page,
  server: E2EServer,
): Promise<{ editor: Locator; row: Locator }> {
  await gotoReady(page, server.uiUrl("settings/quick-replies"));
  await expect(page.locator(SETTINGS_PAGE)).toHaveCount(1);
  const editor = page.locator(EDITOR_ROOT);
  await expect(editor).toHaveCount(1);
  await expect(page.locator("[data-ui-collection-workspace]")).toHaveCount(1);
  const row = page.locator(`[data-ui-collection-row][data-ui-row-key="${QUICK_REPLY}"]`);
  await expect(row).toBeVisible({ timeout: 15_000 });
  return { editor, row };
}

async function openQuickReply(
  page: Page,
  server: E2EServer,
): Promise<{ editor: Locator; region: Locator; panel: Locator }> {
  const { editor, row } = await gotoQuickReplies(page, server);
  await row.click();
  const panel = page.locator("[data-ui-qr-editor]");
  await expect(panel).toBeVisible();
  await expect(inputIn(panel, '[data-ui-qr-field="name"]')).toHaveValue(QUICK_REPLY);
  await expect(inputIn(panel, '[data-ui-qr-field="text"]')).toHaveValue(QUICK_REPLY_TEXT);
  const region = page.locator(ACTION_REGION);
  await expect(region).toHaveCount(1);
  await expect(region).toHaveAttribute("data-ui-save-state", "clean");
  await expect(page.locator("[data-ui-action-destructive]")).toBeEnabled();
  return { editor, region, panel };
}

async function openNewQuickReply(
  page: Page,
  server: E2EServer,
): Promise<{ editor: Locator; panel: Locator }> {
  const { editor } = await gotoQuickReplies(page, server);
  await page.locator('[data-ui-collection-row][data-ui-row-key="new"]').click();
  const panel = page.locator("[data-ui-qr-editor]");
  await expect(panel).toBeVisible();
  for (const field of ["name", "shortcut", "category", "text"] as const) {
    await expect(inputIn(panel, `[data-ui-qr-field="${field}"]`)).toHaveValue("");
  }
  await expect(page.locator("[data-ui-collection-detail]")).toContainText(
    "New quick reply",
  );
  return { editor, panel };
}

function deleteConfirmDialog(page: Page): Locator {
  return page.getByRole("dialog").filter({ hasText: "Delete quick reply" });
}

async function expectQuickReplyPresent(server: E2EServer): Promise<void> {
  const body = await apiJson<{ quick_replies: Array<{ name: string }> }>(
    server,
    "GET",
    "/quickreplies",
  );
  expect(body.quick_replies.some((row) => row.name === QUICK_REPLY)).toBe(true);
}

const SCHEMES = ["dark", "light"] as const satisfies readonly ColorScheme[];

for (const scheme of SCHEMES) {
  test(`@visual editor ${scheme} clean`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    let patch: ProfilePatchControl | undefined;
    try {
      restoreTheme = await applyScheme(server, scheme);
      patch = await interceptProfilePatch(page, (body) => ({
        status: 200,
        body: profileEcho(body),
      }));
      const { editor, region } = await gotoProfile(page, server);
      await expect(region).toHaveAttribute("data-ui-save-state", "clean");
      await expect(page.locator("[data-ui-save-label]")).toHaveText("All changes saved");
      await expect(page.locator("[data-ui-save]")).toBeDisabled();
      await expect(page.locator("[data-ui-cancel]")).toHaveCount(0);
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/clean.png`);
      expect(patch.bodies).toHaveLength(0);
    } finally {
      if (patch) await patch.dispose();
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} dirty`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    let patch: ProfilePatchControl | undefined;
    try {
      restoreTheme = await applyScheme(server, scheme);
      patch = await interceptProfilePatch(page, (body) => ({
        status: 200,
        body: profileEcho(body),
      }));
      const { editor, name } = await gotoProfile(page, server);
      await editProfileName(page, name, "Fixture Edited Name");
      await expect(page.locator("[data-ui-cancel]")).toBeVisible();
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/dirty.png`);
      expect(patch.bodies).toHaveLength(0);
    } finally {
      if (patch) await patch.dispose();
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} saving`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    let patch: ProfilePatchControl | undefined;
    const hold = createHold();
    try {
      restoreTheme = await applyScheme(server, scheme);
      patch = await interceptProfilePatch(page, (body) => ({
        status: 200,
        body: profileEcho(body),
        hold,
      }));
      const { editor, region, name } = await gotoProfile(page, server);
      await editProfileName(page, name, "Fixture Saving Name");
      await waitForVisualReady(page);
      await page.locator("[data-ui-save]").click();
      await expect(region).toHaveAttribute("data-ui-save-state", "saving");
      await expect(page.locator("[data-ui-save-status]")).toHaveAttribute(
        "data-ui-save-status",
        "saving",
      );
      await expect(page.locator("[data-ui-save-label]")).toHaveText("Saving...");
      await expect(page.locator("[data-ui-save]")).toBeDisabled();
      await expect.poll(() => patch?.bodies.length ?? 0).toBe(1);
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/saving.png`);
      hold.release();
      await expect(region).toHaveAttribute("data-ui-save-state", "saved");
    } finally {
      if (patch) await patch.dispose();
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} saved`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    let patch: ProfilePatchControl | undefined;
    try {
      restoreTheme = await applyScheme(server, scheme);
      patch = await interceptProfilePatch(page, (body) => ({
        status: 200,
        body: profileEcho(body),
      }));
      const { editor, region, name } = await gotoProfile(page, server);
      await editProfileName(page, name, "Fixture Saved Name");
      await waitForVisualReady(page);
      await page.locator("[data-ui-save]").click();
      await expect.poll(() => patch?.bodies.length ?? 0).toBe(1);
      // Capture during the 2s `saved` hold (SAVED_HOLD_MS).
      await expect(region).toHaveAttribute("data-ui-save-state", "saved");
      await expect(page.locator("[data-ui-save-label]")).toHaveText("Saved");
      await expect(region).toHaveAttribute("data-ui-dirty", "false");
      await expect(page.locator("[data-ui-save]")).toBeDisabled();
      await shot(editor, `${scheme}/editor/saved.png`);
    } finally {
      if (patch) await patch.dispose();
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} save-error`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    let patch: ProfilePatchControl | undefined;
    try {
      restoreTheme = await applyScheme(server, scheme);
      patch = await interceptProfilePatch(page, () => ({
        status: 500,
        body: { error: "The profile could not be saved.", code: "internal" },
      }));
      const { editor, region, name } = await gotoProfile(page, server);
      await editProfileName(page, name, "Fixture Error Name");
      await waitForVisualReady(page);
      await page.locator("[data-ui-save]").click();
      await expect.poll(() => patch?.bodies.length ?? 0).toBe(1);
      const alert = page.locator('[data-ui-alert="error"]');
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("The profile could not be saved.");
      await expect(alert.getByRole("button", { name: "Retry", exact: true })).toBeVisible();
      await expect(region).toHaveAttribute("data-ui-save-state", "error");
      await expect(page.locator("[data-ui-save-label]")).toHaveText("Not saved");
      await expect(region).toHaveAttribute("data-ui-dirty", "true");
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/save-error.png`);
    } finally {
      if (patch) await patch.dispose();
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} validation`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    let patch: ProfilePatchControl | undefined;
    try {
      restoreTheme = await applyScheme(server, scheme);
      patch = await interceptProfilePatch(page, (body) => ({
        status: 200,
        body: profileEcho(body),
      }));
      const { editor, region, name } = await gotoProfile(page, server);
      await editProfileName(page, name, "Fixture Validation Name");
      await name.fill("");
      await expect(region).toHaveAttribute("data-ui-save-state", "dirty");
      await page.locator("[data-ui-save]").click();
      const alert = page.locator('[data-ui-alert="invalid"]');
      await expect(alert).toBeVisible();
      await expect(alert.locator("[data-ui-invalid-summary]")).toHaveText(
        "1 field needs attention",
      );
      await expect(alert.locator("[data-ui-review]")).toBeVisible();
      await expect(region).toHaveAttribute("data-ui-save-state", "invalid");
      await expect(region).toHaveAttribute("data-ui-dirty", "true");
      await expect(page.getByText("Name is required", { exact: true })).toBeVisible();
      await expect(name).toHaveValue("");
      // Validation blocks the write: nothing was sent.
      expect(patch.bodies).toHaveLength(0);
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/validation.png`);
    } finally {
      if (patch) await patch.dispose();
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} conflict`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    let patch: ProfilePatchControl | undefined;
    try {
      restoreTheme = await applyScheme(server, scheme);
      patch = await interceptProfilePatch(page, () => ({
        status: 409,
        body: {
          error: "This profile was changed in another window.",
          code: "conflict",
          current: {
            value: { name: "Elsewhere Name", note: "Server edit" },
            updatedAt: "2026-12-14T00:00:00Z",
          },
        },
      }));
      const { editor, region, name } = await gotoProfile(page, server);
      await editProfileName(page, name, "Fixture Conflict Name");
      await waitForVisualReady(page);
      await page.locator("[data-ui-save]").click();
      await expect.poll(() => patch?.bodies.length ?? 0).toBe(1);
      const alert = page.locator('[data-ui-alert="conflict"]');
      await expect(alert).toBeVisible();
      await expect(alert).toContainText("This item was changed in another window.");
      await expect(page.locator("[data-ui-reload]")).toBeVisible();
      await expect(page.locator("[data-ui-overwrite]")).toBeVisible();
      await expect(region).toHaveAttribute("data-ui-save-state", "conflict");
      await expect(page.locator("[data-ui-save-label]")).toHaveText("Changed elsewhere");
      await expect(region).toHaveAttribute("data-ui-dirty", "true");
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/conflict.png`);
    } finally {
      if (patch) await patch.dispose();
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} delete-confirm`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    const deletes: string[] = [];
    try {
      restoreTheme = await applyScheme(server, scheme);
      // Defensive: a confirm must never reach the fixture row.
      await page.route(QUICK_REPLY_DELETE, async (route) => {
        if (route.request().method() !== "DELETE") {
          await route.continue();
          return;
        }
        deletes.push(route.request().url());
        await route.fulfill({
          status: 409,
          contentType: "application/json",
          body: JSON.stringify({ error: "delete blocked by visual spec", code: "conflict" }),
        });
      });
      await openQuickReply(page, server);
      await page.locator("[data-ui-action-destructive]").click();
      const dialog = deleteConfirmDialog(page);
      await expect(dialog).toBeVisible();
      await expect(dialog).toContainText(`Delete "${QUICK_REPLY}"?`);
      await expect(dialog.getByRole("button", { name: "Delete", exact: true })).toBeVisible();
      await waitForVisualReady(page);
      // Portalled modal: capture the visible dialog element, not the viewport.
      await shot(dialog, `${scheme}/editor/delete-confirm.png`);
      await dialog.getByRole("button", { name: "Cancel", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      expect(deletes).toHaveLength(0);
      await expectQuickReplyPresent(server);
    } finally {
      await page.unroute(QUICK_REPLY_DELETE).catch(() => {});
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} deleting`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    const hold = createHold();
    const deletes: string[] = [];
    try {
      restoreTheme = await applyScheme(server, scheme);
      await page.route(QUICK_REPLY_DELETE, async (route) => {
        if (route.request().method() !== "DELETE") {
          await route.continue();
          return;
        }
        deletes.push(route.request().url());
        await hold.promise;
        await route.fulfill({ status: 204 });
      });
      const { editor } = await openQuickReply(page, server);
      await page.locator("[data-ui-action-destructive]").click();
      const dialog = deleteConfirmDialog(page);
      await expect(dialog).toBeVisible();
      await waitForVisualReady(page);
      await dialog.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(dialog).toHaveCount(0);
      await expect.poll(() => deletes.length).toBe(1);
      // No dedicated deleting hook: the actual in-flight marker is the disabled
      // footer destructive action while the DELETE request is pending.
      const destructive = page.locator("[data-ui-action-destructive]");
      await expect(destructive).toBeDisabled();
      await expect(page.locator(ACTION_REGION)).toHaveAttribute("data-ui-save-state", "clean");
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/deleting.png`);
      hold.release();
      await expect(page.locator(ACTION_REGION)).toHaveCount(0);
      // The DELETE was fulfilled by the route, never by the server.
      await expectQuickReplyPresent(server);
    } finally {
      hold.release();
      await page.unroute(QUICK_REPLY_DELETE).catch(() => {});
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} empty-new`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    try {
      restoreTheme = await applyScheme(server, scheme);
      const { editor, panel } = await openNewQuickReply(page, server);
      await expect(inputIn(panel, '[data-ui-qr-field="name"]')).toBeEnabled();
      await expect(page.locator(ACTION_REGION)).toHaveAttribute("data-ui-dirty", "false");
      await expect(page.locator("[data-ui-save]")).toBeDisabled();
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/empty-new.png`);
      await expectQuickReplyPresent(server);
    } finally {
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} locked`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    const adminRequests: string[] = [];
    const onRequest = (request: Request): void => {
      const pathname = new URL(request.url()).pathname;
      if (pathname === "/users" || pathname.startsWith("/users/")) adminRequests.push(pathname);
    };
    try {
      restoreTheme = await applyScheme(server, scheme);
      page.on("request", onRequest);
      await page.route(AUTH_STATUS, async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({
            mode: "multi",
            user: { id: 1, username: "not-admin", role: "user", password_set: true },
          }),
        });
      });
      await gotoReady(page, server.uiUrl("settings/users"));
      // The URL stays on users; the locked surface renders in place, never the
      // first visible settings page.
      await expect(page).toHaveURL(server.uiUrl("settings/users"));
      const editor = page.locator(EDITOR_ROOT);
      await expect(editor).toHaveCount(1);
      await expect(page.locator('[data-ui-page="chat-config"]')).toHaveCount(0);
      await expect(page.locator("[data-ui-users-absent]")).toBeVisible();
      await expect(editor).toContainText("Admin required");
      expect(adminRequests).toEqual([]);
      await waitForVisualReady(page);
      await shot(editor, `${scheme}/editor/locked.png`);
    } finally {
      page.off("request", onRequest);
      await page.unroute(AUTH_STATUS).catch(() => {});
      if (restoreTheme) await restoreTheme();
    }
  });

  test(`@visual editor ${scheme} loading`, async ({ page, server }) => {
    let restoreTheme: (() => Promise<void>) | undefined;
    const hold = createHold();
    let navigation: Promise<unknown> | null = null;
    try {
      restoreTheme = await applyScheme(server, scheme);
      await page.route(AUTH_STATUS, async (route) => {
        if (route.request().method() !== "GET") {
          await route.continue();
          return;
        }
        await hold.promise;
        await route.continue();
      });
      navigation = page.goto(server.uiUrl("settings/profile"));
      const skeleton = page.locator(SKELETON);
      await expect(skeleton).toBeVisible();
      await expect(page.locator("#root")).toHaveAttribute("data-ui-ready", "surface");
      await expect(
        page.locator('[data-ui-surface="shell"][data-ui-ready="surface"]'),
      ).toHaveCount(1);
      await expect(page.locator(EDITOR_ROOT)).toHaveCount(0);
      await waitForVisualReady(page);
      await shot(skeleton, `${scheme}/editor/loading.png`);
    } finally {
      hold.release();
      if (navigation) await navigation.catch(() => {});
      await page.unroute(AUTH_STATUS).catch(() => {});
      if (restoreTheme) await restoreTheme();
    }
  });
}

// Contrast family (sec. 8.2): one canonical editor state per family. Same
// profile dirty scenario as `dark`/`light`, in the contrast color scheme.
test("@visual editor contrast dirty", async ({ page, server }) => {
  let restoreTheme: (() => Promise<void>) | undefined;
  let patch: ProfilePatchControl | undefined;
  try {
    restoreTheme = await applyScheme(server, "contrast");
    patch = await interceptProfilePatch(page, (body) => ({
      status: 200,
      body: profileEcho(body),
    }));
    const { editor, name } = await gotoProfile(page, server);
    await expect(page.locator('html[data-ui-contrast="true"]')).toHaveCount(1);
    await editProfileName(page, name, "Fixture Edited Name");
    await expect(page.locator("[data-ui-cancel]")).toBeVisible();
    await waitForVisualReady(page);
    await shot(editor, "contrast/editor/dirty.png");
    expect(patch.bodies).toHaveLength(0);
  } finally {
    if (patch) await patch.dispose();
    if (restoreTheme) await restoreTheme();
  }
});
