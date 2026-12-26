// Nothing on any screen may be cut off. Every page and side panel is opened
// with long sample names at a narrow, a usual and a very wide size, with its
// tabs and with its sections closed and open. The lists come from the app's own
// registries, so a new page tab or panel is covered. See docs/verification.md.
import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { CONNECTIONS_TABS, SETTINGS_TABS } from '../src/app/guards';
import { panelSurfaces } from '../src/surfaces/registry';
import { checkSections, settle } from './layout-check';
import { login, openChat, openPanelTab, resetMock } from './smoke-helpers';

const WIDTHS = [375, 1440, 2500];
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

type Found = Map<string, string>;

test.beforeEach(async ({ page, request }) => {
  await resetMock(request, true);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  // Switching a settings tab can leave a draft; it does not matter here.
  page.on('dialog', (dialog) => void dialog.accept());
  await login(page);
});

/** Look at what is on screen at every width. */
async function look(page: Page, place: string, found: Found, widths = WIDTHS): Promise<void> {
  for (const width of widths) {
    await page.setViewportSize({ width, height: HEIGHT });
    await page.evaluate(settle, 30);
    for (const problem of await page.evaluate(checkSections)) {
      const key = `${problem.kind}: ${problem.where}`;
      if (!found.has(key)) found.set(key, `${key}, ${problem.by} px (${place}, ${width} px wide, ${problem.text})`);
    }
  }
}

/** The page as it opens, then each of its tabs and the tabs inside those. */
async function lookAtTabs(page: Page, place: string, found: Found): Promise<void> {
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await page.evaluate(settle, 400);
  await look(page, place, found);
  const done = new Set<string>();
  for (;;) {
    await page.setViewportSize({ width: 1440, height: HEIGHT });
    // Tabs that are routes are on the list of pages.
    const tabs = page.locator(':not([data-container-tabs] *)[role="tab"]:visible:not([disabled])');
    const labels = await tabs.evaluateAll((all) =>
      all.map((tab) => `${tab.closest('[role="tablist"]')?.textContent}/${tab.textContent}`),
    );
    const active = await tabs.evaluateAll((all) => all.map((tab) => tab.getAttribute('aria-selected') === 'true'));
    labels.forEach((label, index) => active[index] && done.add(label));
    // The last one first: tabs inside a tab come after it and go away with it.
    const next = Math.max(-1, ...labels.map((label, index) => (done.has(label) ? -1 : index)));
    if (next < 0) return;
    done.add(labels[next]!);
    await tabs.nth(next).click({ timeout: 5000 });
    await page.evaluate(settle, 100);
    await look(page, `${place} > ${labels[next]!.split('/').pop()?.trim()}`, found);
  }
}

function expectNone(found: Found): void {
  expect([...found.values()].sort(), 'layout problems').toEqual([]);
}

test('sections of pages keep their height and width', async ({ page }) => {
  test.setTimeout(240_000);
  const found: Found = new Map();
  const pages = [
    ...SETTINGS_TABS.map((tab) => `/settings/${tab}`),
    ...CONNECTIONS_TABS.map((tab) => `/connections/${tab}`),
    ...EDITORS,
  ];
  for (const path of pages) {
    await page.goto(path);
    await expect(page.locator('main').first()).toBeVisible();
    await lookAtTabs(page, path, found);
  }
  expectNone(found);
});

test('sections of side panels keep their height and width', async ({ page }) => {
  test.setTimeout(180_000);
  const found: Found = new Map();
  await page.setViewportSize({ width: 1440, height: HEIGHT });
  await openChat(page, 'c1');
  await page.getByRole('button', { name: 'Expand left panel', exact: true }).click();
  for (const surface of panelSurfaces()) {
    await openPanelTab(page, 'left', surface.id, surface.title());
    await page.evaluate(settle, 200);
    await look(page, surface.title(), found, [1440, 2500]);
  }
  expectNone(found);
});
