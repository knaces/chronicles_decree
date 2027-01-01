// Nothing on any screen may be cut off. Every page, side panel, window and
// dialog is opened with long sample names at a narrow, a usual and a very wide
// size and with large text, with its tabs and with its sections closed and open. The lists come
// from the app's own registries and files, so a new page tab, panel, surface or
// dialog is covered or fails here until it says how it opens. See
// docs/verification.md.
import { readdirSync } from 'node:fs';
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CONNECTIONS_TABS, LIBRARY_TABS, SERVER_TABS, SETTINGS_TABS } from '../src/app/guards';
import { LIBRARY_IMPORT_FLOW_IDS } from '../src/surfaces/library-import';
import { SURFACES, isFlatOverlaySurface, panelSurfaces, windowSurfaces } from '../src/surfaces/registry';
import { CUT_OFF_ON_PURPOSE } from './layout-exceptions';
import { checkCutOff, checkSections, settle } from './layout-check';
import type { LayoutProblem } from './layout-check';
import { login, openChat, openChatSettings, openPanelTab, resetMock } from './smoke-helpers';

interface View {
  width: number;
  /** App and chat text at sizes a person with weak eyes picks. */
  largeText?: boolean;
}
/** The smallest phone, and a 640px wide window at 200% zoom. */
const SMALL_PHONE: View = { width: 320 };
const PHONE: View = { width: 375 };
const DESK: View = { width: 1440 };
const WALL: View = { width: 2500 };
const LARGE_TEXT: View = { width: 1440, largeText: true };
const VIEWS = [SMALL_PHONE, PHONE, DESK, WALL, LARGE_TEXT];
const HEIGHT = 900;

/** One record of each kind, to open its editor. */
const EDITORS = [
  '/library/universes/u1',
  '/library/characters/ch1',
  '/library/lorebooks/lb1',
  '/library/promptbook/pb1',
  '/library/quick-replies/qr1',
  '/popout/connection.editor?entity_kind=connection&entity_id=conn1',
  '/popout/connection.editor?entity_kind=api&entity_id=api1',
];

/** What a surface needs beside the chat to open in its own window. */
const WINDOW_QUERY: Record<string, string> = {
  'chat.context': 'chat=c1&turn=1',
  'chat.turn-info': 'chat=c1&turn=1',
  'media.lightbox': 'chat=c1&image=img1',
  'media.inspector': 'chat=c1&image=img1',
  'library.editor': 'entity_kind=universe&entity_id=u1',
  'lorebook.view': 'entity_kind=lorebook&entity_id=lb1',
  'character.view': 'entity_kind=universe&entity_id=u1&character=mara',
  'connection.editor': 'entity_kind=connection&entity_id=conn1',
};

type Found = Map<string, string>;

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, { long: true });
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Switching a settings tab can leave a draft; it does not matter here.
  page.on('dialog', (dialog) => void dialog.accept());
  await login(page);
});

/** Runs a function of an app module: the dev server hands out the one the app uses. */
const call = (page: Page, module: string, name: string, ...args: unknown[]): Promise<void> =>
  page.evaluate(
    async ([module, name, args]) => {
      const loaded = (await import(/* @vite-ignore */ module as string)) as Record<string, (...args: unknown[]) => unknown>;
      loaded[name as string]!(...(args as unknown[]));
    },
    [module, name, args] as const,
  );
/** The same for an action of a store. */
const store = (page: Page, use: string, action: string, ...args: unknown[]): Promise<void> =>
  page.evaluate(
    async ([use, action, args]) => {
      const stores = (await import(/* @vite-ignore */ '/src/stores/index.ts' as string)) as Record<string, () => Record<string, (...args: unknown[]) => unknown>>;
      void stores[use as string]!()[action as string]!(...(args as unknown[]));
    },
    [use, action, args] as const,
  );

const setText = (page: Page, appearance: Record<string, number>): Promise<void> =>
  call(page, '/src/app/appearance.ts', 'applyAppearance', { appearance, customCss: '' });

/** Look at what is on screen at every width. */
async function look(page: Page, place: string, found: Found, views = VIEWS): Promise<void> {
  for (const { width, largeText } of views) {
    await page.setViewportSize({ width, height: HEIGHT });
    if (largeText) await setText(page, { appSize: 18, chatSize: 22 });
    await page.evaluate(settle, 30);
    const note = (problem: LayoutProblem) => {
      const key = `${problem.kind}: ${problem.where}`;
      if (CUT_OFF_ON_PURPOSE.some(({ where }) => problem.where.includes(where))) return;
      if (!found.has(key)) found.set(key, `${key}, ${problem.by} px (${place}, ${width} px wide${largeText ? ', large text' : ''}): ${problem.text}`);
    };
    (await page.evaluate(checkSections)).forEach(note); // leaves every section open
    (await page.evaluate(checkCutOff)).forEach(note);
    for (const target of await page.locator('[data-layout-hover]').all()) {
      const { full, where } = JSON.parse((await target.getAttribute('data-layout-hover'))!) as { full: string; where: string };
      const key = `"..." and its tooltip says less: ${where}`;
      if (found.has(key)) continue;
      // The tooltip of the one before may still be there.
      const tip = page.getByRole('tooltip').filter({ hasText: full });
      let said = false;
      for (let round = 0; round < 2 && !said; round += 1) {
        await target.hover({ force: true, timeout: 2000 }).catch(() => undefined);
        said = await tip.first().waitFor({ state: 'attached', timeout: 2000 }).then(() => true, () => false);
        if (!said) await page.mouse.move(0, 0);
      }
      if (!said) note({ kind: '"..." and its tooltip says less', where, text: full, by: 0 });
      await page.mouse.move(0, 0);
    }
    if (largeText) await setText(page, {});
  }
}

/** The page as it opens, then each of its tabs and the tabs inside those. */
async function lookAtTabs(page: Page, place: string, found: Found, scope = 'body'): Promise<void> {
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await page.evaluate(settle, 400);
  await look(page, place, found);
  const done = new Set<string>();
  for (;;) {
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    // Tabs that are routes are on the list of pages.
    const tabs = page.locator(scope).locator(':not([data-container-tabs] *)[role="tab"]:visible:not([disabled])');
    const all = await tabs.evaluateAll((elements) =>
      elements.map((tab) => ({
        label: `${tab.closest('[role="tablist"]')?.textContent}/${tab.textContent}`,
        active: tab.getAttribute('aria-selected') === 'true',
      })),
    );
    for (const { label, active } of all) if (active) done.add(label);
    // The last one first: tabs inside a tab come after it and go away with it.
    const next = Math.max(-1, ...all.map(({ label }, index) => (done.has(label) ? -1 : index)));
    const label = all[next]?.label;
    if (label === undefined) return;
    done.add(label);
    await tabs.nth(next).click({ timeout: 5000 });
    await page.evaluate(settle, 100);
    await look(page, `${place} > ${label.split('/').pop()?.trim()}`, found);
  }
}

function expectNone(found: Found): void {
  expect([...found.values()].sort(), 'layout problems').toEqual([]);
}

async function lookAtPages(page: Page, paths: readonly string[]): Promise<void> {
  test.setTimeout(240_000);
  const found: Found = new Map();
  for (const path of paths) {
    await page.goto(path);
    await expect(page.locator('main').first()).toBeVisible();
    await lookAtTabs(page, path, found);
  }
  expectNone(found);
}

test('chats, activity, settings, server and connections', async ({ page }) => {
  await lookAtPages(page, [
    '/',
    '/activity',
    '/no-such-page',
    ...SETTINGS_TABS.map((tab) => `/settings/${tab}`),
    ...SERVER_TABS.map((tab) => `/server/${tab}`),
    ...CONNECTIONS_TABS.map((tab) => `/connections/${tab}`),
  ]);
});

test('the top bar beside its menu, in the narrowest window that shows it', async ({ page }) => {
  await openChat(page, 'c1');
  await page.setViewportSize({ width: 768, height: HEIGHT });
  // By the app's own links: loading a page this soon can cut off the saving of which chat was last.
  await page.locator('[data-close-chat]').click();
  await page.locator('[data-app-nav-id="server"]').click();
  await expect(page).toHaveURL(/\/server$/);
  await expect(page.locator('[data-return-to-chat]')).toBeVisible();
  const overlaps = await page.locator('[data-app-top-bar] a:visible, [data-app-top-bar] button:visible').evaluateAll((all) => {
    const boxes = all.map((el) => el.getBoundingClientRect()).sort((a, b) => a.left - b.left);
    return boxes.slice(1).filter((box, index) => box.left < boxes[index]!.right - 1).length;
  });
  expect(overlaps).toBe(0);
});

test('the library and its editors', async ({ page }) => {
  await lookAtPages(page, [...LIBRARY_TABS.map((tab) => `/library/${tab}`), ...EDITORS]);
});

test('a chat with its side panels', async ({ page }) => {
  test.setTimeout(240_000);
  const found: Found = new Map();
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await openChat(page, 'c1');
  await page.evaluate(settle, 400);
  await look(page, 'Chat', found);
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  for (const surface of panelSurfaces()) {
    await openPanelTab(page, 'left', surface.id, surface.title());
    if (surface.id === 'chat.search') await page.locator('[data-panel-side="left"] input:visible').first().fill('the');
    await page.evaluate(settle, 200);
    await look(page, `${surface.title()} panel`, found, [DESK, WALL, LARGE_TEXT]);
  }
  expectNone(found);
});

test('the pages of the dialog over a chat', async ({ page }) => {
  test.setTimeout(240_000);
  const found: Found = new Map();
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await openChat(page, 'c1');
  await openChatSettings(page);
  await lookAtTabs(page, 'the settings of the chat', found, '[data-chat-page-pane]');
  for (const entry of [false, true]) {
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    await openChat(page, 'c1');
    await openPanelTab(page, 'left', 'chat.lore', 'Lore');
    await page.locator('[data-lore-open-lorebooks]').click();
    await expect(page.locator('[data-lore-source-group]').first()).toBeVisible();
    if (entry) await page.locator('[data-entry-edit]').first().click();
    await lookAtTabs(page, `the lorebooks of the chat${entry ? ' with an entry open' : ''}`, found, '[data-chat-page-pane]');
  }
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await page.goto('/chat/c1');
  await page.locator('[data-chat-tool="pages"]').click();
  await expect(page.locator('[data-chat-page]').first()).toBeVisible();
  const ids = await page.locator('[data-chat-page]').evaluateAll((all) => all.map((el) => (el as HTMLElement).dataset.chatPage!));
  expect(ids.length).toBeGreaterThan(1);
  for (const id of ids) {
    // From the chat again: a draft left on the page before would ask first.
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    await page.goto('/chat/c1');
    await page.locator('[data-chat-tool="pages"]').click();
    await page.locator(`[data-chat-page="${id}"]`).click();
    await expect(page.locator(`[data-chat-page="${id}"][aria-current="page"]`)).toBeVisible();
    await lookAtTabs(page, `${id} over the chat`, found, '[data-chat-page-pane]');
  }
  expectNone(found);
});

test('every surface in its own window', async ({ page }) => {
  test.setTimeout(240_000);
  const found: Found = new Map();
  for (const surface of windowSurfaces()) {
    await page.goto(`/popout/${surface.id}?${WINDOW_QUERY[surface.id] ?? 'chat=c1'}`);
    await expect(page.locator('main').first()).toBeVisible();
    await lookAtTabs(page, `${surface.id} window`, found);
  }
  expectNone(found);
});

type Opener = (page: Page) => Promise<void>;

/** Self-dialog surfaces are opened by their own store or function. */
const SELF_DIALOGS: Record<string, Opener> = {
  'media.lightbox': (page) => store(page, 'useMediaStore', 'openLightbox', 'c1', 'img1'),
  'media.inspector': (page) => store(page, 'useMediaStore', 'openInspector', 'c1', 'img1'),
  'guided.dialog': (page) => store(page, 'useGuidedStore', 'openGuidedNew', 'character'),
  'app.command-palette': (page) => call(page, '/src/surfaces/openers.ts', 'openCommandPalette'),
};

const chatMenu = (item: string): Opener => async (page) => {
  await page.locator('[data-chat-menu-trigger]').click();
  await page.getByRole('menuitem', { name: item, exact: true }).click();
};

/** The dialogs that are no surface: the page each is on and how it opens. */
const DIALOGS: Record<string, [path: string, open: Opener]> = {
  ChatExportDialog: ['/chat/c1', chatMenu('Export chat')],
  ChatRenameDialog: ['/chat/c1', chatMenu('Rename')],
  ChatScenarioDialog: ['/chat/c1', chatMenu('Change scenario')],
  ConfirmDialog: ['/chat/c1', chatMenu('Delete chat')],
  CommandsHelpDialog: [
    '/chat/c1',
    async (page) => {
      await page.locator('[data-composer-overflow]').click();
      await page.getByRole('menuitem', { name: 'Commands help', exact: true }).click();
    },
  ],
  GuideDialog: ['/chat/c1', (page) => call(page, '/src/guide/state.ts', 'openGuide', 'lorebooks')],
  LibraryCreateDialog: ['/library/characters', (page) => page.getByRole('button', { name: /^New / }).first().click()],
  LorebookBookDialog: ['/library/lorebooks/lb1', (page) => page.locator('[data-lorebook-book-edit]').click()],
  MemberChangeDialog: [
    '/chat/c1',
    async (page) => {
      await page.locator('[data-party-member-menu]').first().click();
      await page.getByRole('menuitem', { name: 'Rename in this chat' }).click();
    },
  ],
  ProfileExportDialog: ['/settings/account', (page) => page.locator('[data-profile-export-open]').click()],
  ProfileImportDialog: ['/settings/account', (page) => page.locator('[data-profile-import-open]').click()],
  ProblemReportDialog: ['/chat/c1', (page) => store(page, 'useProblemReportStore', 'open', { chat_id: 'c1', problem: 'It failed' })],
  PublicLinksDialog: [
    '/settings/shared',
    async (page) => {
      await page.evaluate(async () => {
        const links = (await import(/* @vite-ignore */ '/src/stores/publicLinks.ts' as string)) as { usePublicLinksStore: () => { allowed: boolean } };
        links.usePublicLinksStore().allowed = true;
      });
      await page.locator('[data-public-links-open]').click();
    },
  ],
  MakeTracksDialog: [
    '/library/music',
    async (page) => {
      await page.locator('[data-track-make]').click();
      await page.locator('[data-make-words] textarea, textarea[data-make-words]').first().fill('lute and flute');
      await page.locator('[data-make-plain]').click();
      await expect(page.locator('[data-track-prompt]').first()).toBeVisible();
    },
  ],
  ReaderDialog: [
    '/chat/c1',
    async (page) => {
      await call(page, '/src/surfaces/openers.ts', 'openNewChat', 'u1');
      await page.locator('[data-new-chat-universe-characters-toggle]').click();
      await page.getByRole('dialog').getByRole('button', { name: /^View / }).first().click();
    },
  ],
  SharedExportDialog: ['/settings/shared', (page) => page.locator('[data-shared-export-open]').click()],
  StepUpDialog: [
    '/chat/c1',
    (page) =>
      page.evaluate(async () => {
        const stores = (await import(/* @vite-ignore */ '/src/stores/index.ts' as string)) as { useSessionStore: () => { stepUpOpen: boolean } };
        stores.useSessionStore().stepUpOpen = true;
      }),
  ],
  ServerSetupDialog: ['/server/system', (page) => page.locator('[data-admin-ask]').click()],
  TagMenuDialog: [
    '/settings/appearance',
    async (page) => {
      await page.locator('[data-appearance-tags]').getByRole('button').first().click();
      await page.locator('[data-appearance-choose-tags]').click();
      await page.locator('[data-tag-group-new]').click();
    },
  ],
  // A profile reset asks again, for who you play first; the tallest state is the list. Last, as the question stays.
  OptionalContentDialog: [
    '/library/universes/u1',
    (page) => page.locator('[data-content-size-optional]').click(),
  ],
  StarterDialog: [
    '/chat/c1',
    async (page) => {
      await store(page, 'useAccountStore', 'resetProfile', true, true);
      await page.locator('[data-starter-skip]').click();
      await page.locator('[data-starter]').getByRole('radio', { name: /^Choose/ }).click();
    },
  ],
};

/** Dialog files that need no entry above, and why. */
const NOT_OPENED: Record<string, string> = {
  OverlaySurfaceDialog: 'the frame of surfaces',
  NewChatDialog: 'surface chats.new',
  ChatSettingsDialog: 'a dialog over the chat, and window chat.settings',
  LibraryImportDialog: 'surface library.import',
  ShortcutsDialog: 'surface app.shortcuts',
  RestoreWindowsDialog: 'surface app.restore-windows',
  GuidedDialog: 'surface guided.dialog',
  CommandPaletteDialog: 'surface app.command-palette',
  BranchVersionDialog: 'needs a replaced reply; ConfirmDialog with other words',
  ImageJobDialog: 'needs a running picture service; one text box',
  CardPictureDialog: 'ImageJobDialog with a prompt from a card',
  LorebookCompressDialog: 'needs a compression method; covered by the smoke',
};

/** Opens dialogs one after another and looks at each. */
function dialogLooker(page: Page): { found: Found; lookAtDialog: (path: string, place: string, open: Opener) => Promise<void> } {
  const found: Found = new Map();
  const lookAtDialog = async (path: string, place: string, open: Opener): Promise<void> => {
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    await page.goto(path);
    if (path.startsWith('/chat/')) await expect(page.getByRole('textbox', { name: 'Message text' })).toBeVisible();
    await page.evaluate(settle, 200);
    await open(page);
    await expect(page.getByRole('dialog').first()).toBeVisible();
    await lookAtTabs(page, place, found, '[role="dialog"]');
  };
  return { found, lookAtDialog };
}

// Two tests, so that each stays well inside its time in Firefox too, which takes twice as long.
test('every dialog of a surface', async ({ page }) => {
  test.setTimeout(480_000);
  const { found, lookAtDialog } = dialogLooker(page);
  // Panel surfaces look the same here as in the panel.
  const panels = new Set(panelSurfaces().map((surface) => surface.id));
  for (const surface of SURFACES) {
    if (!surface.hosts.includes('overlay') || surface.declaredOnly || panels.has(surface.id)) continue;
    if (isFlatOverlaySurface(surface)) {
      const flows = surface.id === 'library.import' ? LIBRARY_IMPORT_FLOW_IDS : [undefined];
      for (const flow of flows) {
        const context = { chatId: 'c1', turn: 1, ...(flow ? { extra: { flow } } : {}) };
        await lookAtDialog('/chat/c1', `${surface.id}${flow ? ` ${flow}` : ''} dialog`, (at) =>
          call(at, '/src/surfaces/overlay.ts', 'openOverlay', surface.id, context),
        );
      }
    } else {
      expect(SELF_DIALOGS, 'how the surface opens').toHaveProperty([surface.id]);
      await lookAtDialog('/chat/c1', `${surface.id} dialog`, SELF_DIALOGS[surface.id]!);
    }
  }
  expectNone(found);
});

test('every other dialog', async ({ page }) => {
  test.setTimeout(480_000);
  const files = readdirSync('src/components', { recursive: true, encoding: 'utf8' })
    .map((file) => /([A-Za-z]+Dialog)\.vue$/.exec(file)?.[1])
    .filter((name) => name !== undefined);
  expect(files.filter((name) => !(name in DIALOGS) && !(name in NOT_OPENED)), 'dialogs without a way to open').toEqual([]);

  const { found, lookAtDialog } = dialogLooker(page);
  for (const [name, [path, open]] of Object.entries(DIALOGS)) await lookAtDialog(path, name, open);
  expectNone(found);
});
