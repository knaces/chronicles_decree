import { expect, test } from '@playwright/test';
import {
  FIRST_TEXT,
  LONG_ARCHIVE_GREETING,
  LONG_ARCHIVE_LAST_ASK,
  LONG_ARCHIVE_LAST_REPLY,
  LONG_ARCHIVE_TOTAL_TURNS,
  PEER_TEXT,
  PIN_THRESHOLD_PX,
  SEED_ROW_TEXT,
  SECOND_TEXT,
  THIRD_TEXT,
  assertRenderedContrast,
  expectLivePartial,
  expectPinnedToBottom,
  type RenderedContrastProbe,
  clickStop,
  holdStream,
  horizontalOverflow,
  livePartialText,
  liveStages,
  login,
  normalizeText,
  openChat,
  readMockState,
  releaseStream,
  resetMock,
  rowMarkdownText,
  scrollMetrics,
  visibleRowIds,
  waitForJobState,
  waitForParkedJob,
} from './smoke-helpers';

// One happy-path smoke per slice against the dev mock: reset per test returns
// the shared mock server to its seed baseline; held-stream control (mock-only
// `/__mock/stream`) parks text generation after N visible deltas so stop and
// reload/resume assertions are deterministic without wall-clock races. All
// waits are predicate-based (expect.poll / locator waits); the smoke gate stays
// separate from `npm run verify`.

test.beforeEach(async ({ request }) => {
  await resetMock(request);
});

test('happy path: login, held stop keeps partial, unpin pill, held reload resume', async ({
  page,
  request,
}) => {
  // --- Login against the seeded mock accounts ---------------------------------
  await login(page);
  await expect(page.locator('[data-chats-body]')).toBeVisible();
  await expect(page.getByRole('table', { name: 'Chat list' })).toBeVisible();
  await expect(page.getByText('The Tavern Meeting', { exact: true })).toBeVisible();

  // --- Open the seeded chat ---------------------------------------------------
  await openChat(page, 'c1');
  const log = page.getByRole('log', { name: 'Chat history' });
  const liveSection = page.locator('[role="group"][aria-label="Live generation"]');
  const composer = page.getByRole('textbox', { name: 'Message text' });
  const primary = page.locator('[data-composer-primary]');
  const stopButton = page.locator('[data-composer-stop]');
  const committedRows = log.locator('[data-row-id]');
  const assistantRows = log.locator('[data-row-id][data-role="assistant"]');
  const userRows = log.locator('[data-row-id][data-role="user"]');

  await expect(log.getByText(SEED_ROW_TEXT, { exact: true })).toBeVisible();

  // --- Send -> held stream -> Stop -> kept partial text (no marker) ----------
  const rowsBeforeStop = await committedRows.count();
  const assistantBeforeStop = await assistantRows.count();
  await holdStream(request, 2);
  await composer.fill(FIRST_TEXT);
  await expect(composer).toHaveValue(FIRST_TEXT);
  await expect(primary).toBeEnabled();
  await expect(primary).toHaveText('Send');
  await primary.click();

  const stopJob = await waitForParkedJob(request, 'c1');
  const stoppedPartial = normalizeText(stopJob.provisional);
  expect(stoppedPartial.length).toBeGreaterThan(0);
  await expectLivePartial(page, stoppedPartial);
  const stopControl = await clickStop(page);
  expect(['plain', 'primary']).toContain(stopControl);

  const cancelledJob = await waitForJobState(request, stopJob.id, 'cancelled');
  expect(cancelledJob.cancelRequested).toBe(true);
  expect(cancelledJob.committedRowId).not.toBe('');
  await expect(liveSection).toHaveCount(0);
  await expect(log).not.toHaveAttribute('aria-busy');
  await expect(primary).toBeVisible();
  await expect(primary).toHaveText('Send');
  await expect(stopButton).toBeHidden();
  await expect(log.getByText(FIRST_TEXT, { exact: true })).toHaveCount(1);
  const stoppedRow = log.locator(`[data-row-id="${cancelledJob.committedRowId}"]`);
  await expect(stoppedRow).toBeVisible();
  const stoppedRowText = await rowMarkdownText(stoppedRow);
  expect(stoppedRowText).toBe(stoppedPartial);
  // Canonical commit keeps exactly the written partial; no fabricated extra
  // content and no stop/cancel marker appended to the row.
  expect(stoppedRowText).not.toContain('hearth remembers');
  expect(stoppedRowText.toLowerCase()).not.toContain('stopped');
  expect(stoppedRowText.toLowerCase()).not.toContain('cancelled');
  await expect.poll(async () => committedRows.count()).toBe(rowsBeforeStop + 2);
  await expect.poll(async () => assistantRows.count()).toBe(assistantBeforeStop + 1);

  // --- Unpin mid-stream + jump-to-latest pill --------------------------------
  const metrics = await scrollMetrics(log);
  expect(
    metrics.scrollHeight,
    'Chat history must be scrollable for the unpin/pill smoke; increase the seeded history or viewport height.',
  ).toBeGreaterThan(metrics.clientHeight);

  const rowsBeforeUnpin = await committedRows.count();
  const assistantBeforeUnpin = await assistantRows.count();
  await holdStream(request, 2);
  await composer.fill(SECOND_TEXT);
  await expect(composer).toHaveValue(SECOND_TEXT);
  await expect(primary).toBeEnabled();
  await expect(primary).toHaveText('Send');
  await primary.click();

  const unpinJob = await waitForParkedJob(request, 'c1');
  const unpinPartial = normalizeText(unpinJob.provisional);
  await expectLivePartial(page, unpinPartial);
  // The user row is committed on send and precedes the live stage; wait for it
  // to land in the client so the unpin baseline covers it (the completed reply
  // is the single new item below).
  await expect(log.getByText(SECOND_TEXT, { exact: true })).toHaveCount(1);
  await log.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
  });
  await expect
    .poll(async () => (await scrollMetrics(log)).bottomGap)
    .toBeGreaterThan(PIN_THRESHOLD_PX);

  await releaseStream(request);
  const doneUnpinJob = await waitForJobState(request, unpinJob.id, 'done');
  expect(doneUnpinJob.committedRowId).not.toBe('');
  // Wait for the client commit to settle before checking the pill: the pill
  // must survive the held stream completing (rows commit + live retreat), not
  // only the provisional growth; then clicking it re-pins to the bottom.
  await expect(liveSection).toHaveCount(0);
  await expect.poll(async () => committedRows.count()).toBe(rowsBeforeUnpin + 2);
  await expect.poll(async () => assistantRows.count()).toBe(assistantBeforeUnpin + 1);
  const pill = page.locator('button[aria-label="Jump to latest messages (1 new)"]');
  await expect(pill).toBeVisible();
  await pill.click();
  await expect(pill).toHaveCount(0);
  await expectPinnedToBottom(log);
  await expect(log).not.toHaveAttribute('aria-busy');
  await expect(liveSection).toHaveCount(0);
  await expect(primary).toBeVisible();
  await expect(primary).toHaveText('Send');
  await expect(log.getByText(SECOND_TEXT, { exact: true })).toHaveCount(1);
  const unpinRow = log.locator(`[data-row-id="${doneUnpinJob.committedRowId}"]`);
  await expect(unpinRow).toBeVisible();
  await expectPinnedToBottom(log);
  await expect.poll(async () => committedRows.count()).toBe(rowsBeforeUnpin + 2);
  await expect.poll(async () => assistantRows.count()).toBe(assistantBeforeUnpin + 1);

  // --- Reload reconnect resume (deterministic held stream) -------------------
  await expect(pill).toHaveCount(0);
  const rowsBeforeResume = await committedRows.count();
  const assistantBeforeResume = await assistantRows.count();
  const userBeforeResume = await userRows.count();
  await holdStream(request, 2);
  await composer.fill(THIRD_TEXT);
  await expect(composer).toHaveValue(THIRD_TEXT);
  await expect(primary).toBeEnabled();
  await expect(primary).toHaveText('Send');
  await primary.click();

  const resumeJob = await waitForParkedJob(request, 'c1');
  const resumePartial = normalizeText(resumeJob.provisional);
  await expectLivePartial(page, resumePartial);
  await expect(log.getByText(THIRD_TEXT, { exact: true })).toHaveCount(1);

  // Reload while the mock job is parked (no completion race).
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(log).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(log.getByText(THIRD_TEXT, { exact: true })).toHaveCount(1);

  // The client resubscribes with Last-Event-ID / stream replay before release;
  // the mock job is still running and its continuation is still parked.
  await expect
    .poll(async () => {
      const state = await readMockState(request);
      const job = state.jobs.find((item) => item.id === resumeJob.id);
      const resumeRequest = state.streams.some(
        (entry) => entry.lastEventId > 0 && entry.jobId === resumeJob.id,
      );
      // A reload can restart the shared worker (Last-Event-ID resume request)
      // or keep it alive (cursor-bearing subscription persists); both resume
      // the held stream from the persisted cursor before completion.
      const liveSubscriber = (job?.subscribers ?? []).some((cursor) => cursor > 0);
      return (
        job?.state === 'running' &&
        state.parkedJobs.includes(resumeJob.id) &&
        (resumeRequest || liveSubscriber)
      );
    })
    .toBe(true);
  const resumedState = await readMockState(request);
  expect(resumedState.jobs.find((job) => job.id === resumeJob.id)?.state).toBe('running');
  expect(resumedState.parkedJobs).toContain(resumeJob.id);
  await expectLivePartial(page, resumePartial);
  await expect(liveSection).toBeVisible();
  await expect.poll(async () => committedRows.count()).toBe(rowsBeforeResume + 1);
  await expect.poll(async () => userRows.count()).toBe(userBeforeResume + 1);
  await expect.poll(async () => assistantRows.count()).toBe(assistantBeforeResume);

  await releaseStream(request);
  const doneJob = await waitForJobState(request, resumeJob.id, 'done');
  expect(doneJob.committedRowId).not.toBe('');
  await expect(liveSection).toHaveCount(0);
  await expect(log).not.toHaveAttribute('aria-busy');
  await expect(primary).toBeVisible();
  await expect(primary).toHaveText('Send');
  await expect.poll(async () => committedRows.count()).toBe(rowsBeforeResume + 2);
  await expect.poll(async () => assistantRows.count()).toBe(assistantBeforeResume + 1);
  await expect(log.getByText(THIRD_TEXT, { exact: true })).toHaveCount(1);
  const committedReply = log.locator(`[data-row-id="${doneJob.committedRowId}"]`);
  await expect(committedReply).toBeVisible();
  expect(await rowMarkdownText(committedReply)).toBe(normalizeText(doneJob.provisional));
  const rowIds = await visibleRowIds(log);
  expect(rowIds).toHaveLength(rowsBeforeResume + 2);
  expect(new Set(rowIds).size).toBe(rowIds.length);
});

// Panels (left Party + right Context), popout window + restore focus/content +
// dock restore, and the timeline image flow (lightbox + inspector metadata Save).
test('panels, popout + restore focus/content + dock, image flow', async ({ page, context }) => {
  await login(page);
  await openChat(page, 'c1');

  // Left panel defaults to Party (seeded chat has LLM members).
  const leftPanel = page.locator('[data-panel-side="left"]');
  await expect(leftPanel.locator('[data-party-panel]')).toBeVisible();

  // Right panel toggle reveals the Context panel.
  await page.locator('[data-toggle-right-panel]').click();
  const rightPanel = page.locator('[data-panel-side="right"]');
  await expect(rightPanel.locator('[data-context-panel]')).toBeVisible();
  await expect(rightPanel.locator('[data-context-refresh]')).toBeVisible();

  // Pop the left panel out to a real browser window: compact panel chrome
  // keeps Pop out inside the More-tabs menu; the panel shows a placeholder
  // and the popup renders the pinned surface content.
  const popupPromise = context.waitForEvent('page');
  await leftPanel.locator('[data-panel-more]').click();
  await page.getByRole('menuitem', { name: 'Pop out', exact: true }).click();
  const popup = await popupPromise;
  await popup.waitForLoadState('domcontentloaded');
  await expect(popup).toHaveURL(/\/popout\/chat\.party/);
  await expect(popup.locator('[data-party-panel]')).toBeVisible();
  await expect(popup.locator('[data-party-member]')).toHaveCount(2);
  await expect(leftPanel.locator('[data-panel-popped]')).toBeVisible();

  // Listen for a focus regain on the popup; restoring the existing window calls
  // focus() without opening a duplicate.
  await popup.evaluate(() => {
    const marker = window as unknown as { __focusRegains?: number };
    marker.__focusRegains = 0;
    window.addEventListener('focus', () => {
      marker.__focusRegains = (marker.__focusRegains ?? 0) + 1;
    });
  });
  const pagesBeforeRestore = context.pages().length;

  // Global menu -> Restore windows lists the open popout and focuses it.
  await page.locator('[data-app-top-bar-brand-button]').click();
  await page.getByRole('menuitem', { name: /Restore windows/ }).click();
  await expect(page.locator('[data-restore-windows]')).toBeVisible();
  const restoreRow = page.locator('[data-restore-surface="chat.party"]');
  await expect(restoreRow).toBeVisible();
  await expect(page.locator('[data-restore-window-title]').first()).toContainText(/Party/i);
  await page.locator('[data-restore-window-open]').first().click();
  await expect
    .poll(async () =>
      popup.evaluate(() => {
        const marker = window as unknown as { __focusRegains?: number };
        return document.hasFocus() || (marker.__focusRegains ?? 0) > 0;
      }),
    )
    .toBe(true);
  await expect(popup.locator('[data-party-panel]')).toBeVisible();
  expect(context.pages().length).toBe(pagesBeforeRestore);
  await page.locator('[data-restore-close]').click();
  await expect(page.locator('[data-restore-windows]')).toHaveCount(0);

  // Dock returns the surface to the main app and restores the panel body/state.
  const popupClosed = popup.waitForEvent('close');
  await leftPanel.locator('[data-panel-dock]').click();
  await popupClosed;
  await expect(leftPanel.locator('[data-party-panel]')).toBeVisible();
  await expect(leftPanel.locator('[data-panel-popped]')).toHaveCount(0);
  await expect(leftPanel.locator('[data-party-member]')).toHaveCount(2);

  // Timeline media card -> lightbox -> close.
  const log = page.getByRole('log', { name: 'Chat history' });
  await log.getByRole('button', { name: 'Expand images' }).first().click();
  await log.locator('[data-turn-images] [data-image-tile="img1"] button').click();
  await expect(page.locator('[data-media-lightbox]')).toBeVisible();
  await expect(page.locator('[data-lightbox-img]')).toBeVisible();
  // Use the dialog header close (the body close sits under the header close tooltip on short viewports).
  await page
    .locator('[role="dialog"]')
    .filter({ has: page.locator('[data-media-lightbox]') })
    .locator('button[aria-label="Close"]')
    .first()
    .click();
  await expect(page.locator('[data-media-lightbox]')).toHaveCount(0);

  // Action menu -> inspector: edit metadata, Save (CAS), clean state, close.
  await log.locator('[data-turn-image-actions]').first().click();
  await page.getByRole('menuitem', { name: 'Edit generation', exact: true }).click();
  await expect(page.locator('[data-media-inspector]')).toBeVisible();
  const prompt = page.locator('[data-inspector-prompt]');
  await expect(prompt).toBeVisible();
  await prompt.fill('Playwright smoke inspector prompt');
  const save = page.locator('[data-inspector-metadata-save]');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();
  await page
    .locator('[role="dialog"]')
    .filter({ has: page.locator('[data-media-inspector]') })
    .locator('button[aria-label="Close"]')
    .first()
    .click();
  await expect(page.locator('[data-media-inspector]')).toHaveCount(0);
});

// Library create dialog focus trap/return, universe editor save + reload
// persistence, then contextual guided launch opens and closes.
test('library editor save + guided launch (dialog focus trap/return)', async ({ page }) => {
  await login(page);
  await page.goto('/library/universes');
  await expect(page.locator('[data-view="library"]')).toBeVisible();
  await expect(page.locator('[data-library-list]')).toBeVisible();
  // Dialog open/close animations settle instantly under reduced motion so the
  // rendered contrast probe never reads a mid-animation opacity.
  await page.emulateMedia({ reducedMotion: 'reduce' });

  const createTrigger = page.locator('[data-library-create]');
  const createDialog = page.locator('[data-library-create-dialog]');
  const focusInCreateDialog = (): Promise<boolean> =>
    page.evaluate(() => {
      const form = document.querySelector('[data-library-create-dialog]');
      const dialog = form?.closest('[role="dialog"]') ?? null;
      return dialog !== null && dialog.contains(document.activeElement);
    });

  // Open: focus moves into the modal; Tab/Shift+Tab stay trapped inside it.
  await createTrigger.focus();
  await createTrigger.click();
  await expect(createDialog).toBeVisible();
  await expect.poll(focusInCreateDialog).toBe(true);
  for (let index = 0; index < 8; index += 1) {
    await page.keyboard.press(index % 2 === 0 ? 'Tab' : 'Shift+Tab');
    expect(await focusInCreateDialog()).toBe(true);
  }
  // Move focus off the header Close tooltip trigger (focusing Close opens its
  // tooltip layer, which would consume the first Escape), then Escape dismisses
  // the modal and returns focus to the Create trigger.
  await createDialog.locator('[data-library-create-name]').focus();
  await expect(page.getByRole('tooltip')).toBeHidden();
  await page.keyboard.press('Escape');
  await expect(createDialog).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.hasAttribute('data-library-create') ?? false),
    )
    .toBe(true);

  await createTrigger.click();
  await expect(createDialog).toBeVisible();
  await createDialog.locator('[data-library-create-name]').fill('Smoke Universe');
  await assertRenderedContrast(
    page,
    [
      { name: 'create dialog surface text', selector: '[data-library-create-dialog]' },
      { name: 'create dialog name input', selector: '[data-library-create-name]' },
      { name: 'create dialog primary submit', selector: '[data-library-create-submit]' },
    ],
    { label: 'create dialog' },
  );
  await page.locator('[data-library-create-submit]').click();

  const editor = page.locator('[data-universe-editor]');
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/\/library\/universes\/[^/]+$/);
  const name = page.locator('[data-universe-name]');
  await expect(name).toBeVisible();
  await name.fill('Smoke Universe Renamed');
  const save = page.locator('[data-footer-save]').first();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-universe-editor]')).toBeVisible();
  await expect(page.locator('[data-universe-name]')).toHaveValue('Smoke Universe Renamed');

  await page.locator('[data-universe-guided]').click();
  const guided = page.locator('[data-guided-dialog]');
  await expect(guided).toBeVisible();
  await expect(page.locator('[data-guided-host-id]')).toBeVisible();
  await page
    .locator('[role="dialog"]')
    .filter({ has: guided })
    .locator('button[aria-label="Close"]')
    .first()
    .click();
  await expect(guided).toHaveCount(0);
});

// Connections container tabs, cache grouping toggle, seeded connection editor
// (effective concurrency/cache identity/role stars), then Defaults save +
// Global Queue/Images forms render.
test('connections container editor + defaults/queue/images', async ({ page }) => {
  // Taller viewport keeps the three stacked provider panes (Secrets/APIs/
  // Connections) scrollable while the cache-grouped rows are clickable.
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page);
  await page.goto('/connections');
  await expect(page.locator('[data-view="connections"]')).toBeVisible();
  const workspace = page.locator('[data-connections-workspace]');
  await expect(workspace).toBeVisible();

  // View-only Cache (X) grouping toggle lists group headers; count is non-zero.
  const cacheToggle = page.locator('[data-connections-cache-toggle]');
  await expect(cacheToggle).toBeVisible();
  await expect(page.locator('[data-connections-cache-count]')).not.toHaveText('0');
  await cacheToggle.getByRole('switch').click();
  await expect(page.locator('[data-connections-cache-group]').first()).toBeVisible();

  // Selecting the seeded connection opens the detail editor with read-only
  // derived displays.
  const connectionRow = page.locator(
    '[data-connections-row="connection"][data-connections-row-id="conn1"]',
  );
  await expect(connectionRow).toBeVisible();
  await connectionRow.click();
  await expect(page.locator('[data-connection-editor-host]')).toBeVisible();
  const editor = page.locator('[data-connection-editor]');
  await expect(editor).toBeVisible();
  await expect(page.locator('[data-connection-effective-concurrency]')).toBeVisible();
  await expect(page.locator('[data-connection-cache-identity]')).toBeVisible();
  await expect(page.locator('[data-connection-role-stars]')).toBeVisible();

  // Defaults tab: seeded form loads; edit one text field and Save (CAS).
  await page.getByRole('tab', { name: 'Defaults', exact: true }).click();
  await expect(page).toHaveURL(/\/connections\/defaults$/);
  const defaultsForm = page.locator('[data-profile-form="defaults"]');
  await expect(defaultsForm).toBeVisible();
  await expect(page.locator('[data-role-default="chat"]')).toBeVisible();
  const writer = page.locator('[data-profile-input="prompting.scene.action_writer"]');
  await expect(writer).toBeVisible();
  await writer.fill('Playwright smoke writer');
  const save = defaultsForm.locator('[data-footer-save]');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();

  // Global Queue and Images tabs render their profile forms with one footer.
  await page.getByRole('tab', { name: 'Global Queue', exact: true }).click();
  await expect(page).toHaveURL(/\/connections\/global-queue$/);
  await expect(page.locator('[data-profile-form="global-queue"]')).toBeVisible();
  await expect(page.locator('[data-profile-input="generation.adaptive.enabled"]')).toBeVisible();

  await page.getByRole('tab', { name: 'Images', exact: true }).click();
  await expect(page).toHaveURL(/\/connections\/images$/);
  await expect(page.locator('[data-profile-form="images"]')).toBeVisible();
  await expect(page.locator('[data-profile-input="prompting.image.focus"]')).toBeVisible();
  await expect(page.locator('[data-profile-input="image.cfg"]')).toBeVisible();
});

// Settings tabs (appearance/scroll/shared/regex/account), theme switch with
// computed surface sanity, admin sections (system/backup pending/users), and
// command palette keyboard open.
test('settings tabs, appearance theme switch, admin sections, command palette', async ({
  page,
}) => {
  await login(page);
  await page.goto('/settings/appearance');
  await expect(page.locator('[data-view="settings"]')).toBeVisible();
  await expect(page.locator('[data-settings-appearance]')).toBeVisible();

  interface ThemeSurface {
    dark: boolean;
    rootBg: string;
    surfaceBg: string;
    surfaceColor: string;
    noOverlap: boolean;
    noHorizontalOverflow: boolean;
  }
  const themeSurface = (): Promise<ThemeSurface> =>
    page.evaluate(() => {
      const root = document.documentElement;
      const surface = document.querySelector('[data-view="settings"]');
      const bar = document.querySelector('[data-app-top-bar]')?.getBoundingClientRect();
      const main = document.querySelector('#app-main')?.getBoundingClientRect();
      const surfaceStyle = surface ? getComputedStyle(surface) : null;
      return {
        dark: root.classList.contains('dark'),
        rootBg: getComputedStyle(root).backgroundColor,
        surfaceBg: surfaceStyle?.backgroundColor ?? '',
        surfaceColor: surfaceStyle?.color ?? '',
        noOverlap: Boolean(bar && main && bar.bottom <= main.top + 1),
        noHorizontalOverflow: root.scrollWidth <= root.clientWidth + 1,
      };
    });
  const selectTheme = async (name: 'Dark' | 'Light'): Promise<void> => {
    await expect(page.locator('[data-appearance-theme]')).toBeEnabled();
    await page.locator('[data-appearance-theme]').click();
    await page.getByRole('option', { name, exact: true }).click();
  };
  const appearanceProbes: RenderedContrastProbe[] = [
    { name: 'settings main surface', selector: '[data-view="settings"]' },
    { name: 'top bar surface', selector: '[data-app-top-bar]' },
    { name: 'card heading', selector: '[data-settings-appearance] h2' },
    { name: 'muted help text', selector: '[data-settings-appearance] [data-slot="help"]' },
    { name: 'theme select input', selector: '[data-appearance-theme]' },
    { name: 'active primary tab', selector: '[data-container-tabs] [role="tab"][data-state="active"]' },
  ];
  // Theme color transitions settle instantly (theme.css reduced-motion rule)
  // before computed styles are sampled.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await selectTheme('Dark');
  await expect.poll(async () => (await themeSurface()).dark).toBe(true);
  await expect(page.locator('[data-appearance-error]')).toHaveCount(0);
  await expect(page.locator('[data-appearance-theme]')).toBeEnabled();
  const darkSurface = await themeSurface();
  expect(darkSurface.surfaceBg).not.toBe('');
  expect(darkSurface.noOverlap).toBe(true);
  expect(darkSurface.noHorizontalOverflow).toBe(true);
  const darkContrast = await assertRenderedContrast(page, appearanceProbes, {
    dark: true,
    label: 'settings appearance dark',
  });
  expect(darkContrast.checked).toBe(appearanceProbes.length);

  await selectTheme('Light');
  await expect.poll(async () => (await themeSurface()).dark).toBe(false);
  await expect(page.locator('[data-appearance-error]')).toHaveCount(0);
  await expect(page.locator('[data-appearance-theme]')).toBeEnabled();
  const lightSurface = await themeSurface();
  expect(lightSurface.surfaceBg).not.toBe('');
  expect(lightSurface.noOverlap).toBe(true);
  expect(lightSurface.noHorizontalOverflow).toBe(true);
  expect(darkSurface.rootBg).not.toBe(lightSurface.rootBg);
  expect(darkSurface.surfaceBg).not.toBe(lightSurface.surfaceBg);
  expect(darkSurface.surfaceColor).not.toBe(lightSurface.surfaceColor);
  const lightContrast = await assertRenderedContrast(page, appearanceProbes, {
    dark: false,
    label: 'settings appearance light',
  });
  expect(lightContrast.checked).toBe(appearanceProbes.length);

  await page.getByRole('tab', { name: 'Scroll', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/scroll$/);
  const scrollForm = page.locator('[data-profile-form="scroll"]');
  await expect(scrollForm).toBeVisible();
  const percent = page.locator('[data-profile-input="scroll.lore.percent"]');
  await expect(percent).toBeVisible();
  await percent.fill('20');
  const save = scrollForm.locator('[data-footer-save]');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();

  await page.getByRole('tab', { name: 'Shared', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/shared$/);
  await expect(page.locator('[data-settings-shared]')).toBeVisible();
  await expect(page.locator('[data-shared-list], [data-shared-empty]').first()).toBeVisible();

  await page.getByRole('tab', { name: 'Regex', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/regex$/);
  await expect(page.locator('[data-regex-editor]')).toBeVisible();

  await page.getByRole('tab', { name: 'Account', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect(page.locator('[data-account-details]')).toBeVisible();

  await page.getByRole('tab', { name: 'Admin', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/admin$/);
  await expect(page.locator('[data-settings-admin]')).toBeVisible();
  await expect(page.locator('[data-admin-section="system"]')).toBeVisible();

  await page.locator('[data-admin-section-tab="backup"]').click();
  await expect(page.locator('[data-admin-section="backup"]')).toBeVisible();
  await expect(page.locator('[data-backup-pending]')).toBeVisible();

  await page.locator('[data-admin-section-tab="users"]').click();
  await expect(page.locator('[data-admin-section="users"]')).toBeVisible();
  await expect(page.locator('[data-user-row]').first()).toBeVisible();

  await page.keyboard.press('Control+K');
  await expect(page.locator('[data-command-palette]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-command-palette]')).toHaveCount(0);
});

// Rendered contrast usage check on the dev token gallery (public dev-only
// route): every semantic surface swatch, text token, 10% alpha subtle badge,
// and solid/soft button rendered in both light and dark, measured through
// computed styles + ancestor background compositing.
test('rendered contrast: dev token gallery light + dark (surfaces, text, alpha tints, buttons)', async ({
  page,
}) => {
  await page.goto('/dev/skeletons');
  await expect(page.locator('[data-view="skeletons"]')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  const within = '[data-view="skeletons"]';
  const galleryProbes: RenderedContrastProbe[] = [
    { name: 'surface default swatch', text: 'bg-default', within },
    { name: 'surface muted swatch', text: 'bg-muted', within },
    { name: 'surface elevated swatch', text: 'bg-elevated', within },
    { name: 'surface accented swatch', text: 'bg-accented', within },
    { name: 'surface inverted swatch', text: 'bg-inverted', within },
    { name: 'text-highlighted token', text: 'text-highlighted', within },
    { name: 'text-default token', text: 'text-default', within },
    { name: 'text-muted token', text: 'text-muted', within },
    { name: 'text-dimmed token', text: 'text-dimmed', within },
    { name: 'text-inverted on bg-inverted', text: 'text-inverted', within },
    { name: 'primary subtle badge (10% tint)', text: 'Primary', within },
    { name: 'error subtle badge (10% tint)', text: 'Error', within },
    { name: 'primary solid button', text: 'Primary action', within },
    { name: 'neutral soft button', text: 'Neutral action', within },
  ];
  const isDark = (): Promise<boolean> =>
    page.evaluate(() => document.documentElement.classList.contains('dark'));

  await page.locator('[data-theme-light]').click();
  await expect.poll(isDark).toBe(false);
  const light = await assertRenderedContrast(page, galleryProbes, {
    dark: false,
    label: 'token gallery light',
  });
  expect(light.checked).toBe(galleryProbes.length);
  expect(light.skipped).toEqual([]);

  await page.locator('[data-theme-dark]').click();
  await expect.poll(isDark).toBe(true);
  const dark = await assertRenderedContrast(page, galleryProbes, {
    dark: true,
    label: 'token gallery dark',
  });
  expect(dark.checked).toBe(galleryProbes.length);
  expect(dark.skipped).toEqual([]);
});

// Narrow viewport (375px): panels become overlay drawers with focus trap and
// trigger focus return; 320px reflow covers the 200%-zoom layout equivalent:
// no horizontal overflow, single-line composer prompt, footer quick actions
// overflow into the composer menu.
test('narrow drawer at 375px + 320px reflow (no overflow, composer overflow menu)', async ({
  page,
}) => {
  await page.setViewportSize({ width: 375, height: 667 });
  await login(page);
  await openChat(page, 'c1');

  const log = page.getByRole('log', { name: 'Chat history' });
  const composer = page.getByRole('textbox', { name: 'Message text' });
  const primary = page.locator('[data-composer-primary]');
  await expect(log).toBeVisible();
  await expect(composer).toBeVisible();
  await expect(primary).toBeVisible();
  await expect(page.locator('[data-chat-workspace] > [data-panel-side]')).toHaveCount(0);

  const toggleLeft = page.locator('[data-toggle-left-panel]');
  const leftDrawer = page.locator('[data-panel-drawer="left"]');
  await expect(toggleLeft).toBeVisible();
  await toggleLeft.click();
  await expect(leftDrawer).toBeVisible();
  await expect(leftDrawer.locator('[data-party-panel]')).toBeVisible();
  await expect(leftDrawer.locator('[data-party-member]')).toHaveCount(2);

  // Escape closes the drawer and returns focus to the Main Bar toggle trigger.
  await page.keyboard.press('Escape');
  await expect(leftDrawer).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.hasAttribute('data-toggle-left-panel') ?? false),
    )
    .toBe(true);

  // 375px layout keeps the workspace, prompt row, and footer within the viewport.
  const overflow375 = await horizontalOverflow(page);
  expect(overflow375.docOverflow).toBeLessThanOrEqual(1);
  expect(overflow375.bodyOverflow).toBeLessThanOrEqual(1);
  expect(
    await page.locator('[data-composer-prompt-row]').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);

  // 320px CSS width is the reflow equivalent of 200% zoom on a 640px window.
  await page.setViewportSize({ width: 320, height: 640 });
  await expect(log).toBeVisible();
  await expect(composer).toBeVisible();
  const overflow320 = await horizontalOverflow(page);
  expect(overflow320.docOverflow).toBeLessThanOrEqual(1);
  expect(overflow320.bodyOverflow).toBeLessThanOrEqual(1);
  expect(
    await page.locator('[data-app-top-bar]').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  expect(
    await page.locator('[data-composer-prompt-row]').evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);
  expect(
    await page
      .locator('[data-composer-footer-row]')
      .evaluate((el) => el.scrollWidth - el.clientWidth),
  ).toBeLessThanOrEqual(1);

  // Textarea stays single-line and compact at 320px.
  const textareaMetrics = await composer.evaluate((el) => {
    const node = el as HTMLTextAreaElement;
    return {
      rows: node.rows,
      clientHeight: node.clientHeight,
      scrollHeight: node.scrollHeight,
    };
  });
  expect(textareaMetrics.rows).toBe(1);
  expect(textareaMetrics.clientHeight).toBeLessThanOrEqual(48);
  expect(textareaMetrics.scrollHeight).toBeLessThanOrEqual(textareaMetrics.clientHeight + 1);

  // Inline quick actions are not rendered at narrow widths; they move into the
  // composer overflow menu.
  await expect(page.locator('[data-quick-replies]')).toHaveCount(0);
  const overflowTrigger = page.locator('[data-composer-overflow]');
  await expect(overflowTrigger).toBeVisible();
  await overflowTrigger.click();
  await expect(page.getByRole('menuitem', { name: 'Manage quick replies' })).toBeVisible();
  await expect(page.getByRole('menuitem', { name: 'Greeting', exact: true })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('menuitem', { name: 'Manage quick replies' })).toBeHidden();
});

// Virtualized long history (seeded c3: 62 turns > 60 threshold): list
// semantics with aria-setsize/posinset, bounded rendered DOM, bottom pin,
// scroll-to-top/browse, jump-to-latest, and no page errors.
test('virtualized >=60-turn seed (list semantics, scroll/pin, no crash)', async ({ page }) => {
  const pageErrors: string[] = [];
  page.on('pageerror', (error) => pageErrors.push(error.message));
  await login(page);
  await openChat(page, 'c3');

  const log = page.getByRole('log', { name: 'Chat history' });
  const virtual = page.locator('[data-chat-timeline-list="virtual"]');
  await expect(virtual).toBeVisible();
  await expect(virtual).toHaveAttribute('role', 'list');
  await expect(virtual).toHaveAttribute('aria-label', 'Turns');
  await expect(page.locator('[data-turns-count]')).toHaveText(`${LONG_ARCHIVE_TOTAL_TURNS} turns`);

  const items = virtual.locator('[role="listitem"]');
  await expect.poll(async () => items.count()).toBeGreaterThan(0);
  const renderedCount = await items.count();
  expect(renderedCount).toBeLessThan(LONG_ARCHIVE_TOTAL_TURNS);
  const itemMeta = await items.evaluateAll((els) =>
    els.map((el) => ({
      pos: Number(el.getAttribute('aria-posinset')),
      size: Number(el.getAttribute('aria-setsize')),
      index: Number(el.getAttribute('data-index')),
    })),
  );
  expect(
    itemMeta.every(
      (item) =>
        item.size === LONG_ARCHIVE_TOTAL_TURNS &&
        item.pos >= 1 &&
        item.pos <= LONG_ARCHIVE_TOTAL_TURNS &&
        item.pos === item.index + 1,
    ),
  ).toBe(true);
  expect(new Set(itemMeta.map((item) => item.pos)).size).toBe(itemMeta.length);

  // Pinned at the bottom on open with the latest turn rendered and visible.
  await expectPinnedToBottom(log);
  await expect(virtual.locator('[role="listitem"][aria-posinset="62"]')).toBeVisible();
  await expect(log.getByText(LONG_ARCHIVE_LAST_ASK, { exact: true })).toBeVisible();
  await expect(log.getByText(LONG_ARCHIVE_LAST_REPLY, { exact: true })).toBeVisible();

  // Scroll to the top: early turns render in place of the far tail.
  await log.evaluate((el) => {
    el.scrollTop = 0;
    el.dispatchEvent(new Event('scroll'));
  });
  await expect(log.getByText(LONG_ARCHIVE_GREETING, { exact: true })).toBeVisible();
  await expect(virtual.locator('[role="listitem"][aria-posinset="1"]')).toBeVisible();
  await expect(log.getByText(LONG_ARCHIVE_LAST_ASK, { exact: true })).toHaveCount(0);
  const topCount = await items.count();
  expect(topCount).toBeGreaterThan(0);
  expect(topCount).toBeLessThan(LONG_ARCHIVE_TOTAL_TURNS);
  await expect
    .poll(async () =>
      (await items.evaluateAll((els) => els.map((el) => el.getAttribute('aria-posinset')))).every(
        (value) => Number(value) >= 1 && Number(value) <= LONG_ARCHIVE_TOTAL_TURNS,
      ),
    )
    .toBe(true);

  // Jump to latest re-pins the bottom and restores the tail turn rows.
  await page.locator('[data-header-jump]').click();
  await expectPinnedToBottom(log);
  await expect(virtual.locator('[role="listitem"][aria-posinset="62"]')).toBeVisible();
  await expect(log.getByText(LONG_ARCHIVE_LAST_ASK, { exact: true })).toBeVisible();
  await expect(log.getByText(LONG_ARCHIVE_LAST_REPLY, { exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message text' })).toBeVisible();
  expect(pageErrors).toEqual([]);
});

// Two-window peer sync: a second page in the same browser context shares the
// sync worker, Dexie mirror, and liveQuery reactivity; a mutation from page A
// (held stream, then released commit) reflects in page B with identical rows.
test('two-window peer sync over shared worker + liveQuery', async ({ page, context, request }) => {
  await login(page);
  await openChat(page, 'c1');
  const logA = page.getByRole('log', { name: 'Chat history' });
  await expect(logA.getByText(SEED_ROW_TEXT, { exact: true })).toBeVisible();

  const pageB = await context.newPage();
  await pageB.goto('/chat/c1');
  await expect(pageB).toHaveURL(/\/chat\/c1$/);
  const logB = pageB.getByRole('log', { name: 'Chat history' });
  const composerB = pageB.getByRole('textbox', { name: 'Message text' });
  await expect(logB).toBeVisible();
  await expect(composerB).toBeVisible();
  await expect(logB.getByText(SEED_ROW_TEXT, { exact: true })).toBeVisible();

  const composerA = page.getByRole('textbox', { name: 'Message text' });
  const primaryA = page.locator('[data-composer-primary]');
  await holdStream(request, 2);
  await composerA.fill(PEER_TEXT);
  await expect(composerA).toHaveValue(PEER_TEXT);
  await expect(primaryA).toBeEnabled();
  await expect(primaryA).toHaveText('Send');
  await primaryA.click();

  const peerJob = await waitForParkedJob(request, 'c1');
  const peerPartial = normalizeText(peerJob.provisional);
  await expectLivePartial(page, peerPartial);
  await expectLivePartial(pageB, peerPartial);
  await expect.poll(async () => logA.getByText(PEER_TEXT, { exact: true }).count()).toBe(1);
  await expect.poll(async () => logB.getByText(PEER_TEXT, { exact: true }).count()).toBe(1);
  await expect(liveStages(page)).toHaveCount(1);
  await expect(liveStages(pageB)).toHaveCount(1);
  expect(await livePartialText(page)).toBe(await livePartialText(pageB));

  await releaseStream(request);
  const doneJob = await waitForJobState(request, peerJob.id, 'done');
  for (const current of [page, pageB]) {
    const log = current.getByRole('log', { name: 'Chat history' });
    await expect(current.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    await expect(log).not.toHaveAttribute('aria-busy');
    await expect(log.getByText(PEER_TEXT, { exact: true })).toHaveCount(1);
    const replyRow = log.locator(`[data-row-id="${doneJob.committedRowId}"]`);
    await expect(replyRow).toBeVisible();
    expect(await rowMarkdownText(replyRow)).toBe(normalizeText(doneJob.provisional));
  }

  const idsA = await visibleRowIds(logA);
  const idsB = await visibleRowIds(logB);
  expect(idsA).toHaveLength(10);
  expect(new Set(idsA).size).toBe(idsA.length);
  expect(idsB).toEqual(idsA);
  await pageB.close();
});

// Presence lane: a real workspace interaction dispatches the direct
// fire-and-forget cache-intent RPC through the sync worker; the mock records
// the last report under /__mock/state (cleared per test by the mock reset).
test('chat workspace presence: interaction reports cache intent (no console errors)', async ({
  page,
  request,
}) => {
  await login(page);
  await openChat(page, 'c1');
  const composer = page.getByRole('textbox', { name: 'Message text' });
  await expect(composer).toBeVisible();

  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(`console: ${message.text()}`);
  });

  // First pointerdown inside the chat workspace reports the pointer intent.
  // Chat-open pin-to-bottom can report a scroll intent first and consume the
  // 10s presence leading edge, so the pointer report may only land as the
  // +10s trailing flush: keep the poll window beyond that throttle interval.
  await composer.click();
  await expect
    .poll(async () => (await readMockState(request)).cacheIntents?.c1?.interaction, {
      timeout: 16_000,
    })
    .toBe('pointer');

  const report = (await readMockState(request)).cacheIntents?.c1;
  expect(report?.window_id.length ?? 0).toBeGreaterThan(0);
  expect(report?.visible).toBe(true);
  expect(errors, 'no console/page errors around presence reporting').toEqual([]);
});

// Prompt-cache policy controls: typed selects write profile leaves through
// the shared profile form; a fresh document reads them back from the server.
test('settings scroll tab: prompt-cache billing/keepalive selects save + reload roundtrip', async ({
  page,
}) => {
  await login(page);
  await page.goto('/settings/scroll');
  const scrollForm = page.locator('[data-profile-form="scroll"]');
  await expect(scrollForm).toBeVisible();

  const billing = page.locator('[data-profile-input="scroll.connection.cache.billing_mode"]');
  const keepalive = page.locator('[data-profile-input="scroll.connection.cache.keepalive"]');
  await expect(billing).toBeVisible();
  await expect(keepalive).toBeVisible();

  await billing.click();
  await page.getByRole('option', { name: 'Subscription / credit', exact: true }).click();
  await keepalive.click();
  await page.getByRole('option', { name: 'Off', exact: true }).click();

  const save = scrollForm.locator('[data-footer-save]');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toBeDisabled();

  // Fresh document: the stored profile leaves survive a snapshot rebuild.
  await page.reload();
  await expect(page.locator('[data-profile-form="scroll"]')).toBeVisible();
  const leaves = await page.evaluate(async () => {
    const res = await fetch('/profile/config', { credentials: 'include' });
    const body = (await res.json()) as {
      values?: { scroll?: { connection?: { cache?: { billing_mode?: string; keepalive?: string } } } };
    };
    return (body?.values?.scroll?.connection?.cache ?? {}) as { billing_mode?: string; keepalive?: string };
  });
  expect(leaves.billing_mode).toBe('subscription');
  expect(leaves.keepalive).toBe('off');
});
