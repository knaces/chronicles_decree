import { readFileSync, readdirSync } from 'node:fs';
import { saidByBrowser, stubBrowserVoices, stubRecognition } from './browser-speech-stub';
import { expect, test } from '@playwright/test';
import { slug } from '../src/guide/content';
import { parseGuideLink } from '../src/guide/links';
import type { Locator } from '@playwright/test';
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
  expandSections,
  expectLivePartial,
  expectPinnedToBottom,
  type RenderedContrastProbe,
  clickStop,
  holdSaves,
  holdStream,
  horizontalOverflow,
  livePartialText,
  liveStages,
  login,
  normalizeText,
  openChat,
  openChatSettings,
  openPanelTab,
  popOutPanelTab,
  readMockState,
  releaseSaves,
  releaseStream,
  resetMock,
  rowMarkdownText,
  scrollMetrics,
  visibleRowIds,
  waitForJobState,
  waitForParkedJob,
} from './smoke-helpers';

// One happy-path smoke per flow against the dev mock: reset per test returns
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
  await expect(page.locator('[data-chats-list]')).toBeVisible();
  await expect(page.locator('[data-chats-list]').getByText('The Tavern Meeting', { exact: true })).toBeVisible();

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

  await page.setViewportSize({ width: 1440, height: 900 });
  const center = page.locator('[data-chat-center]');
  const composer = page.getByRole('textbox', { name: 'Message text' });
  await expect(composer).toBeVisible();

  // Both sides start open: Party on the left (the seeded chat has LLM members).
  const leftPanel = page.locator('[data-panel-side="left"]');
  await expect(leftPanel.locator('[data-party-panel]')).toBeVisible();

  // The right panel opens on Activity; Context is a tab beside it.
  const rightPanel = page.locator('[data-panel-side="right"]');
  await expect(rightPanel.locator('[data-activity-panel]')).toBeVisible();
  await openPanelTab(page, 'right', 'chat.context', 'Context');
  await expect(rightPanel.locator('[data-context-panel]')).toBeVisible();

  // The two rails leave the center's minimum width intact. The vendor
  // separator exposes its public value range and controls the adjacent pane.
  const leftSeparator = page.getByRole('separator', { name: 'Resize left panel' });
  const rightSeparator = page.getByRole('separator', { name: 'Resize right panel' });
  await expect(leftSeparator).toBeVisible();
  await expect(rightSeparator).toBeVisible();
  // Reka reports separator values as percentages of the complete splitter,
  // while the adapter translates the keyboard step to 16px for the rail.
  for (const separator of [leftSeparator, rightSeparator]) {
    const min = Number(await separator.getAttribute('aria-valuemin'));
    const max = Number(await separator.getAttribute('aria-valuemax'));
    const now = Number(await separator.getAttribute('aria-valuenow'));
    expect(min).toBeGreaterThanOrEqual(0);
    expect(max).toBeLessThanOrEqual(100);
    expect(now).toBeGreaterThanOrEqual(min);
    expect(now).toBeLessThanOrEqual(max);
    expect(max).toBeGreaterThan(min);
  }
  expect((await center.boundingBox())!.width).toBeGreaterThanOrEqual(320);

  // Keyboard resize changes the requested rail width, while retaining a
  // visible, stable center and composer. Collapse/expand restores that width.
  await leftSeparator.focus();
  const leftWidthBeforeResize = (await leftPanel.boundingBox())!.width;
  await page.keyboard.press('ArrowRight');
  await expect
    .poll(async () => (await leftPanel.boundingBox())!.width)
    .toBeGreaterThan(leftWidthBeforeResize + 8);
  const leftWidthAfterResize = (await leftPanel.boundingBox())!.width;
  expect(leftWidthAfterResize).toBeLessThanOrEqual(leftWidthBeforeResize + 24);
  await expect(center).toBeVisible();
  await expect(composer).toBeVisible();
  const widthBeforeCollapse = (await leftPanel.boundingBox())!.width;
  await leftPanel.getByRole('button', { name: 'Collapse panel' }).click();
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'true');
  await expect(center).toBeVisible();
  await expect(composer).toBeVisible();
  await page.getByRole('button', { name: 'Expand left panel' }).click();
  await expect(leftPanel).toHaveAttribute('data-collapsed', 'false');
  await expect
    .poll(async () => Math.abs((await leftPanel.boundingBox())!.width - widthBeforeCollapse))
    .toBeLessThanOrEqual(2);
  await expect(leftPanel.locator('[data-party-panel]')).toHaveCount(1);
  await expect(rightPanel.locator('[data-context-panel]')).toHaveCount(1);
  // Desktop pressure constrains the rails without saving the computed sizes.
  const rightDesiredWidth = (await rightPanel.boundingBox())!.width;
  await page.setViewportSize({ width: 800, height: 900 });
  await expect.poll(async () => (await center.boundingBox())!.width).toBeGreaterThanOrEqual(316);
  await expect.poll(async () => (await leftPanel.boundingBox())!.width).toBeGreaterThanOrEqual(222);
  await expect.poll(async () => (await rightPanel.boundingBox())!.width).toBeGreaterThanOrEqual(222);
  await page.setViewportSize({ width: 1440, height: 900 });
  await expect.poll(async () => Math.abs((await leftPanel.boundingBox())!.width - widthBeforeCollapse)).toBeLessThanOrEqual(2);
  await expect.poll(async () => Math.abs((await rightPanel.boundingBox())!.width - rightDesiredWidth)).toBeLessThanOrEqual(2);


  // Pop the left panel out to a real browser window: the panel shows a
  // placeholder and the popup renders the pinned surface content.
  const popup = await popOutPanelTab(page, 'left');
  await popup.waitForLoadState('domcontentloaded');
  await expect(popup).toHaveURL(/\/popout\/chat\.party/);
  await expect(popup.locator('[data-party-panel]')).toBeVisible();
  await expect(popup.locator('[data-party-member]')).toHaveCount(2);
  await expect(page.locator('[data-party-panel]:visible')).toHaveCount(0);
  await expect(popup.getByRole('main')).toHaveCount(1);
  await expect(popup.getByRole('heading', { name: 'Party', level: 1 })).toBeVisible();
  await expect(popup.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await expect(popup.locator('[data-window-dock]')).toBeVisible();
  await expect(popup.getByRole('dialog')).toHaveCount(0);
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

  // Command palette -> Restore windows lists the open popout and focuses it.
  await page.keyboard.press('Control+K');
  await page.getByLabel('Command palette search').fill('Restore windows');
  await page.getByRole('option', { name: /Restore windows/ }).click();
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
  await page.getByRole('dialog', { name: 'Restore windows' }).getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('[data-restore-windows]')).toHaveCount(0);

  // Dock returns the surface to the main app and restores the panel body/state.
  const popupClosed = popup.waitForEvent('close');
  await leftPanel.locator('[data-panel-dock]').click();
  await popupClosed;
  await expect(leftPanel.locator('[data-party-panel]')).toBeVisible();
  await expect(leftPanel.locator('[data-panel-popped]')).toHaveCount(0);
  await expect(leftPanel.locator('[data-party-member]')).toHaveCount(2);
  await expect(page.locator('[data-party-panel]:visible')).toHaveCount(1);

  // Chat settings is a dialog of its own over the chat, with its own footer.
  const chatSettings = await openChatSettings(page);
  await expect(chatSettings.locator('[data-auto-save]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(chatSettings).toBeHidden();

  // Timeline media card -> lightbox -> close.
  const log = page.getByRole('log', { name: 'Chat history' });
  await log.locator('[data-turn-images] [data-image-tile="img1"] > button').click();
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
  await log.getByRole('button', { name: 'Regenerate with changes' }).first().click();
  await expect(page.locator('[data-inspector-regenerate-prompt] textarea, textarea[data-inspector-regenerate-prompt]')).toBeFocused();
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
  // The list has the whole page until a record is open beside it.
  await page.goto('/library/universes/u1');
  await expect(page.locator('[data-view="library"]')).toBeVisible();
  await expect(page.locator('[data-library-list]')).toBeVisible();
  const split = page.locator('[data-view="library"] [data-split-pane-layout]').first();
  const listPane = split.locator('[data-pane-id="list"]').first();
  const separator = split.getByRole('separator').first();
  const listWidth = () => listPane.evaluate((el) => el.getBoundingClientRect().width);
  await expect(separator).toHaveAttribute('aria-orientation', 'vertical');
  await expect.poll(listWidth).toBeGreaterThan(310);
  await separator.focus();
  await page.keyboard.press('Home');
  await expect.poll(listWidth).toBeLessThan(290);
  await page.keyboard.press('ArrowRight');
  await expect.poll(listWidth).toBeGreaterThan(290);
  const handle = (await separator.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(handle.x + 100, handle.y + handle.height / 2, { steps: 3 });
  await page.mouse.up();
  await expect.poll(listWidth).toBeGreaterThan(330);
  await page.setViewportSize({ width: 1000, height: 480 });
  await expect.poll(listWidth).toBeGreaterThan(330);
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
  // Firefox under test does not take the reduced motion above, so it fades in.
  await expect(page.getByRole('dialog')).toHaveCSS('opacity', '1');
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
  await expect(createDialog).toHaveCount(0);
  await expect(page).not.toHaveURL(/\/u1$/);

  const editor = page.locator('[data-universe-editor]');
  await expect(editor).toBeVisible();
  await expect(page).toHaveURL(/\/library\/universes\/[^/]+$/);
  const name = page.locator('[data-universe-name]');
  await expect(name).toBeVisible();
  await name.fill('Smoke Universe Renamed');
  const save = page.locator('[data-footer-save]').first();
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toHaveAttribute('data-dirty', 'false');

  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.locator('[data-universe-editor]')).toBeVisible();
  await expect(page.locator('[data-universe-name]')).toHaveValue('Smoke Universe Renamed');

  await page.getByRole('tab', { name: /^Scenarios/ }).click();
  await page.locator('[data-universe-scenario-guided]').click();
  const guided = page.locator('[data-guided-dialog]');
  await expect(guided).toBeVisible();
  await expect(page.locator('[data-guided-host-label]')).toBeVisible();
  await page
    .locator('[role="dialog"]')
    .filter({ has: guided })
    .locator('button[aria-label="Close"]')
    .first()
    .click();
  await expect(guided).toHaveCount(0);
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(page.locator('[data-library-narrow-detail]')).toBeVisible();
  await expect(page.locator('[data-pane-id="list"]')).toHaveAttribute('inert', '');
  await page.locator('[data-editor-close]').click();
  await expect(page.locator('[data-library-narrow-detail]')).toHaveCount(0);
  await expect(page.locator('[data-library-list]')).toBeVisible();

  // Exercise the nested real editor at a width that permits both split groups.
  await page.setViewportSize({ width: 1440, height: 800 });
  await page.goto('/library/lorebooks/lb1');
  const lore = page.locator('[data-lorebook-editor]');
  await expect(lore).toHaveAttribute('data-lorebook-layout', 'split');
  await lore.locator('[data-lorebook-entry-select="le1"]').click();
  await expect(lore.locator('[data-lorebook-entry-detail]')).toBeVisible();
  const books = page.locator('[data-view="library"] [data-pane-id="list"]');
  const entries = lore.locator('[data-pane-id="entries"]');
  const detail = lore.locator('[data-pane-id="entry"]');
  const [b, e, d] = await Promise.all([books.boundingBox(), entries.boundingBox(), detail.boundingBox()]);
  expect(b!.width).toBeGreaterThanOrEqual(279);
  expect(e!.width).toBeGreaterThanOrEqual(299);
  expect(d!.width).toBeGreaterThanOrEqual(319);
  expect(b!.x + b!.width).toBeLessThanOrEqual(e!.x + 1);
  expect(e!.x + e!.width).toBeLessThanOrEqual(d!.x + 1);
  expect(d!.x + d!.width).toBeLessThanOrEqual(1441);
  await page.setViewportSize({ width: 320, height: 700 });
  await expect(lore.locator('[data-lorebook-narrow-detail]')).toBeVisible();
  await lore.locator('[data-lorebook-entry-back]').click();
  await expect(lore.locator('[data-lorebook-narrow-detail]')).toHaveCount(0);
  // Focus restoration belongs to a narrow user activation, not a selection
  // made in the wide layout before the viewport changed.
  const entry = lore.locator('[data-lorebook-entry-select="le1"]');
  await entry.focus();
  await entry.click();
  await expect(lore.locator('[data-lorebook-narrow-detail]')).toBeFocused();
  await lore.locator('[data-lorebook-entry-back]').click();
  await expect(entry).toBeFocused();
});

// One model with several settings: arranged on the Connections page, switched
// below the message box.
test('the quick connection list follows the order, the eye and the cache groups', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page);
  const copyId = async (name: string): Promise<string> => {
    const res = await page.request.post('/connections/conn1/duplicate', { data: { name } });
    expect(res.ok()).toBe(true);
    return ((await res.json()) as { connection: { id: string } }).connection.id;
  };
  const calm = await copyId('Calm');
  const wild = await copyId('Wild');

  await page.goto('/connections');
  await expect(page.locator('[data-connections-cache-group]').first()).toHaveText(/Shared prompt cache 1/);
  const rows = page.locator('[data-connections-row="connection"]');
  const wildItem = page.locator(`[data-drag-item$="|${wild}"]`);
  await wildItem.locator('[data-drag-grip]').press('ArrowUp');
  await expect.poll(() => rows.evaluateAll((items) => items.map((item) => item.getAttribute('data-connections-row-id'))))
    .toEqual(expect.arrayContaining([wild, calm]));
  await expect(rows.nth(1)).toHaveAttribute('data-connections-row-id', wild);
  await page.locator(`[data-connections-quick-list="${calm}"]`).click();
  await expect(page.locator(`[data-connections-quick-list="${calm}"]`)).toHaveAttribute('aria-pressed', 'false');

  await openChat(page, 'c1');
  const picker = page.getByRole('button', { name: 'Chat connection quick switch' });
  await picker.click();
  const list = page.getByRole('listbox');
  await expect(list.getByText('Keeps the prompt cache', { exact: true })).toBeVisible();
  await expect(list.getByRole('option', { name: /Wild/ })).toBeVisible();
  await expect(list.getByRole('option', { name: /Calm/ })).toHaveCount(0);
  await list.getByRole('option', { name: /Wild/ }).click();
  await expect(picker).toContainText('Wild');

  // The chat's settings still offer the one left out.
  const settings = await openChatSettings(page);
  await settings.getByRole('button', { name: 'Chat connection' }).click();
  await expect(page.getByRole('option', { name: /Calm/ })).toBeVisible();
});

// Connections container tabs, seeded connection editor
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
  await expandSections(page.locator('[data-connection-editor-host]'));
  await expect(page.locator('[data-connection-effective-concurrency]')).toBeVisible();
  await expect(page.locator('[data-connection-cache-identity]')).toBeVisible();
  await expect(page.locator('[data-connection-role-stars]')).toBeVisible();

  // Defaults tab: only which connection does what.
  await page.getByRole('tab', { name: 'Defaults', exact: true }).click();
  await expect(page).toHaveURL(/\/connections\/defaults$/);
  const defaultsForm = page.locator('[data-profile-form="defaults"]');
  await expect(defaultsForm).toBeVisible();
  await expect(page.locator('[data-role-default="chat"]')).toBeVisible();
  await expect(defaultsForm.locator('[data-footer-save]')).toBeDisabled();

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

// A link to one setting ends at it, and the buttons of the tab share its row.
test('a rule leads to its instruction on the Prompts tab', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 760 });
  await login(page);
  await page.goto('/settings/regex?rule=preplan_summary');
  await page.locator('[data-tag-askers]').getByRole('link', { name: 'COT instruction' }).click();
  const field = page.locator('[data-profile-field="prompting.scene.cot_instruction"]');
  await expect(field.locator('textarea')).toBeFocused();
  await expect(field).toBeInViewport();
  const row = page.locator('[data-container-tabs]');
  await expect(row.locator('[data-profile-refresh]')).toBeInViewport();
  const toggle = row.locator('[data-section-toggles]');
  await expect(toggle).toHaveAttribute('title', 'Expand all sections');
  await toggle.click();
  await expect(toggle).toHaveAttribute('title', 'Collapse all sections');
});

// Leaving right after Save waits for the answer: the page changes once the save
// is done, and a refused save keeps the page and says why.
test('leaving while a save is in flight', async ({ page, request }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page);
  const guard = page.locator('[data-draft-guard]');
  const forms = [
    {
      path: '/settings/prompts',
      field: '[data-profile-input="prompting.scene.action_writer"]',
      form: '[data-profile-form="prompts"]',
      leave: () => page.getByRole('tab', { name: 'Scroll', exact: true }).click(),
      left: /\/settings\/scroll$/,
    },
    {
      path: '/library/universes/u1',
      field: '[data-universe-name]',
      form: '[data-view="library"]',
      leave: () => page.getByRole('link', { name: 'Settings', exact: true }).click(),
      left: /\/settings/,
    },
    {
      path: '/library/lorebooks/lb1?entry=le1',
      field: '[data-entry-description]',
      form: '[data-lorebook-entry-detail]',
      leave: () => page.getByRole('tab', { name: 'Characters', exact: true }).click(),
      left: /\/library\/characters/,
    },
  ];
  for (const { path, field, form, leave, left } of forms) {
    for (const fail of [true, false]) {
      await page.goto(path);
      const entry = page.locator('[data-lorebook-entry-select="le1"]');
      if (path.includes('lorebooks')) await entry.click();
      const input = page.locator(field).first();
      if (path.endsWith('prompts') && !(await input.isVisible())) await expandSections(page.locator(form));
      await input.fill(`Saved while leaving ${fail}`);
      await holdSaves(request);
      const save = page.locator(form).locator('[data-footer-save]').first();
      await save.click();
      await expect(save).toBeDisabled();
      await leave();
      await expect(guard).toHaveAttribute('data-draft-guard-mode', 'saving');
      await releaseSaves(request, fail);
      if (fail) {
        await expect(page.locator('[data-draft-guard-error]')).toContainText('Mock save refused');
        await page.locator('[data-draft-guard-stay]').click();
        await expect(guard).toHaveCount(0);
        await expect(input).toHaveValue('Saved while leaving true');
      } else {
        await expect(page).toHaveURL(left);
        await expect(guard).toHaveCount(0);
      }
    }
  }
});

// Settings tabs (scroll/shared/regex/account), theme switch with
// computed surface sanity, admin sections (system/backup pending/users), and
// command palette keyboard open.
test('settings tabs, top bar theme switch, admin sections, command palette', async ({
  page,
}) => {
  await login(page);
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Chats', level: 1 })).toBeVisible();
  await expect(page.getByRole('button', { name: 'New chat', exact: true })).toHaveCount(1);
  await expect(page.locator('[data-chats-list]')).toBeVisible();
  const chatsFit = await page.locator('[data-chats-body]').evaluate((body) => {
    const main = body.closest('main')!;
    return body.getBoundingClientRect().bottom <= main.getBoundingClientRect().bottom + 1
      && body.clientHeight > 0
      && getComputedStyle(body).overflowY === 'auto';
  });
  expect(chatsFit).toBe(true);
  await page.goto('/settings/scroll');
  await expect(page.locator('[data-view="settings"]')).toBeVisible();
  await expect(page.locator('[data-profile-body]')).toBeVisible();
  await expect(page.getByRole('main')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Settings', level: 1 })).toBeVisible();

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
    await expect(page.locator('[data-theme-toggle]')).toBeEnabled();
    await page.locator('[data-theme-toggle]').click();
    await page.locator('[data-themes]').getByText(name, { exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator('[data-display-menu]')).toHaveCount(0);
  };
  const settingsProbes: RenderedContrastProbe[] = [
    { name: 'settings main surface', selector: '[data-view="settings"]' },
    { name: 'top bar surface', selector: '[data-app-top-bar]' },
    { name: 'card heading', selector: '[data-profile-body] h3' },
    { name: 'muted section summary', selector: '[data-profile-body] [data-section-summary]' },
    { name: 'theme toggle', selector: '[data-theme-toggle]' },
    { name: 'active primary tab', selector: '[data-container-tabs] [role="tab"][data-state="active"]' },
  ];
  // Theme color transitions settle instantly (theme.css reduced-motion rule)
  // before computed styles are sampled.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await selectTheme('Dark');
  await expect.poll(async () => (await themeSurface()).dark).toBe(true);
  await expect(page.locator('[data-theme-toggle]')).toBeEnabled();
  const darkSurface = await themeSurface();
  expect(darkSurface.surfaceBg).not.toBe('');
  expect(darkSurface.noOverlap).toBe(true);
  expect(darkSurface.noHorizontalOverflow).toBe(true);
  const darkContrast = await assertRenderedContrast(page, settingsProbes, {
    dark: true,
    label: 'settings dark',
  });
  expect(darkContrast.checked).toBe(settingsProbes.length);

  await selectTheme('Light');
  await expect.poll(async () => (await themeSurface()).dark).toBe(false);
  await expect(page.locator('[data-theme-toggle]')).toBeEnabled();
  const lightSurface = await themeSurface();
  expect(lightSurface.surfaceBg).not.toBe('');
  expect(lightSurface.noOverlap).toBe(true);
  expect(lightSurface.noHorizontalOverflow).toBe(true);
  expect(darkSurface.rootBg).not.toBe(lightSurface.rootBg);
  expect(darkSurface.surfaceBg).not.toBe(lightSurface.surfaceBg);
  expect(darkSurface.surfaceColor).not.toBe(lightSurface.surfaceColor);
  const lightContrast = await assertRenderedContrast(page, settingsProbes, {
    dark: false,
    label: 'settings light',
  });
  expect(lightContrast.checked).toBe(settingsProbes.length);

  // Reflow at the minimum width and keep the single form footer visible
  // while its sibling body scrolls independently.
  await page.setViewportSize({ width: 320, height: 667 });
  await expect(page.locator('[data-app-nav-toggle]')).toBeVisible();
  await expect(page.locator('[data-theme-toggle]')).toBeVisible();
  await expect(page.locator('[data-profile-form="scroll"] [data-footer-save]')).toBeInViewport();
  expect((await themeSurface()).noHorizontalOverflow).toBe(true);
  const footerPinned = await page.locator('[data-profile-body]').evaluate((body) => {
    const footer = body.parentElement!.querySelector('[data-footer-save]')!;
    const before = footer.getBoundingClientRect().top;
    body.scrollTop = body.scrollHeight;
    return body.scrollTop > 0 && Math.abs(footer.getBoundingClientRect().top - before) <= 1;
  });
  expect(footerPinned).toBe(true);
  await page.setViewportSize({ width: 1280, height: 480 });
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
  await expect(page.locator('[data-shared-row], [data-shared-empty]').first()).toBeVisible();
  // Upload into the profile folder, import it, then delete it.
  await page.locator('[data-shared-scope]').click();
  await page.getByRole('option', { name: 'Profile' }).click();
  await page.locator('[data-settings-shared] input[type="file"]').setInputFiles({
    name: 'smoke-note.md',
    mimeType: 'text/markdown',
    buffer: Buffer.from('# smoke'),
  });
  const added = page.locator('[data-shared-row][data-shared-name="smoke-note.md"]');
  await expect(added).toBeVisible();
  await added.locator('[data-shared-delete]').click();
  await page.getByRole('button', { name: 'Delete', exact: true }).click();
  await expect(added).toHaveCount(0);

  await page.getByRole('tab', { name: 'Regex', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/regex$/);
  await expect(page.locator('[data-regex-editor]')).toBeVisible();

  await page.getByRole('tab', { name: 'Account', exact: true }).click();
  await expect(page).toHaveURL(/\/settings\/account$/);
  await expect(page.locator('[data-account-details]')).toBeVisible();

  await page.getByRole('link', { name: 'Server', exact: true }).click();
  await expect(page).toHaveURL(/\/server$/);
  await expect(page.getByRole('heading', { name: 'Server', level: 1 })).toBeVisible();
  await expect(page.locator('[data-admin-section="system"]')).toBeVisible();

  await page.getByRole('tab', { name: 'Backup', exact: true }).click();
  await expect(page).toHaveURL(/\/server\/backup$/);
  await expect(page.locator('[data-admin-section="backup"]')).toBeVisible();
  await expect(page.locator('[data-backup-pending]')).toBeVisible();

  await page.getByRole('tab', { name: 'Users', exact: true }).click();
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
test('rendered contrast: dev token gallery light + dark, splitter and dialog fit', async ({
  page, browser, browserName,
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

  await test.step('splitter collapse and restore', async () => {
    await page.setViewportSize({ width: 1440, height: 900 });
    const sample = page.locator('[data-split-sample="two-pane"]');
    const pane = sample.locator('[data-pane-id="characters"]');
    const widthDelta = async (target: number) => Math.abs((await pane.boundingBox())!.width - target);
    // Actual section geometry can differ by a pixel from the panel size
    // because the vendor allocates its divider/border separately.
    await expect.poll(() => widthDelta(200)).toBeLessThanOrEqual(2);
    await sample.getByRole('button', { name: 'Collapse Characters' }).click();
    await expect.poll(() => widthDelta(44)).toBeLessThanOrEqual(2);
    await sample.getByRole('button', { name: 'Expand Characters' }).click();
    await expect.poll(() => widthDelta(200)).toBeLessThanOrEqual(2);
    await sample.getByRole('separator').focus();
    await page.keyboard.press('Enter');
    await expect.poll(() => widthDelta(44)).toBeLessThanOrEqual(2);
    await page.keyboard.press('Enter');
    await expect.poll(() => widthDelta(200)).toBeLessThanOrEqual(2);
  });

  // A dialog is moved by its title bar, stays inside the window, and fills a narrow one.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.locator('[data-open-modal]').click();
  const dialog = page.getByRole('dialog', { name: 'Edit scene' });
  const title = dialog.locator('[data-slot="title"]');
  await expect(title).toBeVisible();
  const before = (await dialog.boundingBox())!;
  const handle = (await title.boundingBox())!;
  await page.mouse.move(handle.x + handle.width / 2, handle.y + handle.height / 2);
  await page.mouse.down();
  await page.mouse.move(1279, 719, { steps: 8 });
  await page.mouse.up();
  await expect.poll(async () => (await dialog.boundingBox())!.x, { message: 'title-bar drag changes position' }).toBeGreaterThan(before.x);
  const insideWindow = async (width: number, height: number) => {
    const box = (await dialog.boundingBox())!;
    return box.x >= -1 && box.y >= -1 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1;
  };
  expect(await insideWindow(1280, 720)).toBe(true);
  await page.setViewportSize({ width: 900, height: 500 });
  await expect.poll(() => insideWindow(900, 500), { message: 'a smaller window keeps the dialog in reach' }).toBe(true);

  await page.setViewportSize({ width: 320, height: 480 });
  await expect.poll(async () => Math.round((await dialog.boundingBox())!.width), { message: 'open dialog fills a 320px window' }).toBe(320);
  const narrow = (await dialog.boundingBox())!;
  expect(Math.abs(narrow.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(narrow.y)).toBeLessThanOrEqual(1);
  expect(Math.round(narrow.height)).toBe(480);
  await dialog.getByRole('button', { name: 'Close', exact: true }).first().click();
  await expect(dialog).toBeHidden();

  // The splitter takes a finger beside its line. Firefox under test has no touch.
  if (browserName === 'firefox') return;
  const touch = await browser.newContext({ viewport: { width: 1024, height: 600 }, hasTouch: true });
  try {
    const touchPage = await touch.newPage();
    await touchPage.goto(page.url());
    await touchPage.emulateMedia({ reducedMotion: 'reduce' });
    await test.step('coarse splitter hit area', async () => {
      expect(await touchPage.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
      const sample = touchPage.locator('[data-split-sample="two-pane"]');
      const pane = sample.locator('[data-pane-id="characters"]');
      const handle = sample.getByRole('separator');
      await handle.scrollIntoViewIfNeeded();
      const box = (await handle.boundingBox())!;
      const initial = (await pane.boundingBox())!.width;
      // Start 18px alongside the 1px divider: outside the fine-pointer margin,
      // inside the coarse margin. Real Chromium touch input, not a DOM event.
      const x = Math.round(box.x + 18);
      const y = Math.round(box.y + box.height / 2);
      const cdp = await touch.newCDPSession(touchPage);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + 60, y }] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await cdp.detach();
      await expect.poll(async () => (await pane.boundingBox())!.width).toBeGreaterThan(initial + 30);
    });
  } finally {
    await touch.close();
  }
});

// Tabs float over the chat as windows: by menu and by dropping them on the chat.
// They keep what is typed, stay in reach, come back after a reload, and are tabs on a phone.
test('side panel tabs float over the chat; a side can be emptied and filled', async ({ page, browserName }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c1');
  const left = page.locator('[data-panel-side="left"]');
  const right = page.locator('[data-panel-side="right"]');
  const windowOf = (id: string) => page.locator(`[data-floating-id="${id}"]`);

  await openPanelTab(page, 'right', 'chat.search', 'Search');
  await right.locator('input:visible').first().fill('lantern');
  await right.locator('[data-tab-menu]').click();
  await page.getByRole('menuitem', { name: 'Float over the chat' }).click();
  const search = windowOf('chat.search');
  await expect(search.locator('input:visible').first()).toHaveValue('lantern');
  await expect(right.locator('[data-panel-tab-id="chat.search"]')).toHaveCount(0);

  // Dropped on the chat; the front window is the one pressed last. The page takes no
  // pointer until the menu has faded out, and a scripted drag fits inside that moment.
  await expect(page.getByRole('menu')).toHaveCount(0);
  const loreTab = (await left.locator('[data-panel-tab-id="chat.lore"]').elementHandle())!;
  await loreTab.hover();
  await page.mouse.down();
  await page.mouse.move(600, 300, { steps: 5 });
  const dropZone = page.locator('[data-chat-drop]');
  await expect(dropZone).toBeVisible();
  await page.mouse.move(620, 320, { steps: 3 });
  await page.mouse.up();
  // Firefox under test sends no page the end of a drag, so it is sent here.
  if (browserName === 'firefox') {
    await dropZone.dispatchEvent('drop', { clientX: 620, clientY: 320 });
    await loreTab.dispatchEvent('dragend');
  }
  const lore = windowOf('chat.lore');
  await expect(lore).toBeVisible();

  // Moved far past the corner it stops at the edge, and a smaller window keeps it in reach.
  const grip = (await search.locator('[data-container-title]').boundingBox())!;
  await page.mouse.move(grip.x + 5, grip.y + 5);
  await page.mouse.down();
  await page.mouse.move(5, 895, { steps: 8 });
  await page.mouse.up();
  const inside = async (width: number, height: number) => {
    const box = (await search.boundingBox())!;
    return box.x >= -1 && box.y >= 0 && box.x + box.width <= width + 1 && box.y + box.height <= height + 1;
  };
  expect((await search.boundingBox())!.x).toBeLessThan(5);
  expect(await inside(1440, 900)).toBe(true);
  await page.setViewportSize({ width: 900, height: 420 });
  await expect.poll(() => inside(900, 420)).toBe(true);
  await page.setViewportSize({ width: 1440, height: 900 });

  await page.reload();
  await expect(search).toBeVisible();
  expect((await search.boundingBox())!.x).toBeLessThan(5);

  // Emptied, the side stays open and offers what is not open anywhere.
  await left.locator('[data-panel-add-tab]').click();
  await page.getByRole('menuitem', { name: 'Close all tabs here' }).click();
  await expect(left.locator('[data-panel-empty]')).toBeVisible();
  await expect(left.locator('[data-panel-empty-add="chat.lore"]')).toHaveCount(0);
  await left.locator('[data-panel-empty-add="chat.party"]').click();
  await expect(left.locator('[data-panel-tab-id="chat.party"]')).toBeVisible();

  await search.locator('[data-floating-dock]').click();
  await expect(search).toHaveCount(0);
  await expect(right.locator('[data-panel-tab-id="chat.search"]')).toBeVisible();

  // No windows on a phone: the tab is in its side's drawer.
  await page.setViewportSize({ width: 375, height: 800 });
  await expect(lore).toHaveCount(0);
});

// Narrow viewport (375px): panels become overlay drawers with focus trap and
// trigger focus return; 320px reflow covers the 200%-zoom layout equivalent:
// no horizontal overflow, single-line composer prompt, footer quick actions
// overflow into the composer menu.
test('narrow drawer at 375px + 320px reflow (no overflow, composer overflow menu)', async ({
  page,
  request,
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
  await composer.fill('Draft');

  const tools = page.locator('[data-chat-tools-menu]');
  const leftDrawer = page.locator('[data-panel-side="left"]');
  await tools.click();
  await page.getByRole('menuitem', { name: 'Party', exact: true }).click();
  await expect(leftDrawer).toBeVisible();
  await expect(leftDrawer.locator('[data-party-panel]')).toBeVisible();
  await expect(leftDrawer.locator('[data-party-member]')).toHaveCount(2);

  // Escape closes the drawer and returns focus to the button it came from.
  await page.keyboard.press('Escape');
  await expect(leftDrawer).toBeHidden();
  await expect
    .poll(() =>
      page.evaluate(() => document.activeElement?.hasAttribute('data-chat-tools-menu') ?? false),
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
  await expect(composer).toHaveValue('Draft');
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

  // The single app-owned Enter path and live UChatMessage at 320px.
  await holdStream(request, 2);
  await composer.press('Enter');
  const held = await waitForParkedJob(request, 'c1');
  await expectLivePartial(page, normalizeText(held.provisional));
  const liveOverflow = await horizontalOverflow(page);
  expect(liveOverflow.docOverflow).toBeLessThanOrEqual(1);
  expect(liveOverflow.bodyOverflow).toBeLessThanOrEqual(1);
  expect(await log.evaluate((el) => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  await clickStop(page);
  await waitForJobState(request, held.id, 'cancelled');
  await expect(primary).toHaveText('Send');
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
  await page.locator('[data-jump-latest]').click();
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

  // The chat scrolling itself to the end is no interaction, so the first
  // pointerdown inside the workspace is the first report.
  await composer.click();
  await expect
    .poll(async () => (await readMockState(request)).cacheIntents?.c1?.interaction)
    .toBe('pointer');

  const report = (await readMockState(request)).cacheIntents?.c1;
  expect(report?.window_id.length ?? 0).toBeGreaterThan(0);
  expect(report?.visible).toBe(true);
  expect(errors, 'no console/page errors around presence reporting').toEqual([]);
});

// Prompt-cache policy controls: typed selects write profile leaves through
// the shared profile form; a fresh document reads them back from the server.
test('settings scroll tab: prompt-cache billing/keepalive save + reload roundtrip', async ({
  page,
}) => {
  await login(page);
  await page.goto('/settings/scroll');
  const scrollForm = page.locator('[data-profile-form="scroll"]');
  await expect(scrollForm).toBeVisible();

  await expandSections(scrollForm);
  const billing = page.locator('[data-profile-input="scroll.connection.cache.billing_mode"]');
  const keepalive = page.locator('[data-profile-input="scroll.connection.cache.keepalive"]');
  await expect(billing).toBeVisible();
  await expect(keepalive).toBeVisible();

  await billing.click();
  await page.getByRole('option', { name: 'Subscription / credit', exact: true }).click();
  await keepalive.click();
  await expect(keepalive).toHaveAttribute('aria-checked', 'false');

  await page
    .locator('[data-profile-field="scroll.recall.max_tokens"] input')
    .fill('1000');
  const save = scrollForm.locator('[data-footer-save]');
  await expect(save).toBeEnabled();
  await save.click();
  await expect(save).toHaveAttribute('data-dirty', 'false');

  // Recall is on: the context view names the quoted old turns.
  const context = await page.evaluate(async () => {
    const res = await fetch('/chats/c1/context', { credentials: 'include' });
    return (await res.json()) as { blocks: Array<{ source: string }> };
  });
  expect(context.blocks.map((block) => block.source)).toContain('chat-recall');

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

test('settings compression tab: add the LLM method, pick a connection, save + reload', async ({
  page,
}) => {
  await login(page);
  await page.goto('/settings/compression');
  const compressionForm = page.locator('[data-profile-form="compression"]');
  await expect(compressionForm).toBeVisible();
  await page.locator('[data-compression-add-llm]').click();
  await expect(page.locator('[data-compression-llm-note]')).toBeVisible();
  await page.locator('[data-profile-input="compression.llm.connection_id"]').click();
  await page.getByRole('option').nth(1).click();
  const save = compressionForm.locator('[data-footer-save]');
  await save.click();
  await expect(save).toHaveAttribute('data-dirty', 'false');

  await page.reload();
  await expect(page.locator('[data-compression-engine="llm"]')).toBeVisible();
  await expect(page.locator('[data-compression-llm-no-connection]')).toHaveCount(0);
});

test('the lorebooks of a chat: sources, entries and the form over the chat, or in a window', async ({ page }) => {
  await login(page);
  await openChat(page, 'c1');
  const left = page.locator('[data-panel-side="left"]');
  await openPanelTab(page, 'left', 'chat.lore', 'Lore');
  await left.locator('[data-lore-open-lorebooks]').click();
  const books = page.locator('[data-chat-page-pane]');
  await expect(books.locator('[data-lore-source-group="chat"]')).toBeVisible();
  await books.locator('[data-entry-edit="chat:cen1"]').click();
  const text = books.locator('[data-lorebooks-editor] [data-entry-description]');
  await text.fill('Changed for the smoke.');

  // It is saved by itself; Undo and the text again are two more saves.
  const saved = books.locator('[data-lorebooks-editor] [data-auto-save]');
  await expect(saved).toHaveAttribute('data-state', 'saved');
  await saved.locator('[data-auto-save-undo]').click();
  await expect(text).not.toHaveValue('Changed for the smoke.');
  await text.fill('Changed for the smoke.');

  // On a phone the three columns are three steps.
  await page.setViewportSize({ width: 420, height: 850 });
  await books.locator('[data-lorebooks-entry-back]').click();
  await expect(books.locator('[data-lorebook-entry="chat:cen1"]')).toContainText('Changed for the smoke.');
  await books.locator('[data-lorebooks-back]').click();
  await expect(books.locator('[data-lorebooks-select="chat"]')).toBeVisible();

  await page.setViewportSize({ width: 1440, height: 900 });
  const opened = page.context().waitForEvent('page');
  await books.locator('[data-chat-page-popout]').click();
  const window = await opened;
  await expect(window.locator('[data-lorebook-entry="chat:cen1"]')).toBeVisible();
  await expect(books).toHaveCount(0);
});

test('manual lore compression: review one entry, then the whole lorebook', async ({ page }) => {
  await login(page);
  await page.goto('/library/lorebooks/lb1');
  const lore = page.locator('[data-lorebook-editor]');
  // The mock's sidecar is stopped: no method is usable until one is set up.
  await lore.locator('[data-lorebook-entry-select="le1"]').click();
  await expect(lore.locator('[data-compress-unavailable]').first()).toBeVisible();
  await expect(lore.locator('[data-entry-compress]')).toHaveCount(0);

  await page.goto('/settings/compression');
  const compressionForm = page.locator('[data-profile-form="compression"]');
  await page.locator('[data-compression-add-llm]').click();
  await page.locator('[data-profile-input="compression.llm.connection_id"]').click();
  await page.getByRole('option').nth(1).click();
  const save = compressionForm.locator('[data-footer-save]');
  await save.click();
  await expect(save).toHaveAttribute('data-dirty', 'false');

  await page.goto('/library/lorebooks/lb1');
  await lore.locator('[data-lorebook-entry-select="le1"]').click();
  const description = lore.locator('[data-entry-description]');
  const original = await description.inputValue();

  await lore.locator('[data-entry-compress]').click();
  const result = lore.locator('[data-compress-result]');
  await expect(result).not.toHaveValue('');
  await expect(description).toHaveValue(original);
  await result.fill('Reviewed short text.');
  await lore.locator('[data-compress-apply]').click();
  await expect(lore.locator('[data-compress-review]')).toHaveCount(0);
  await expect(lore.locator('[data-lorebook-entry-unsaved]')).toHaveCount(0);
  await page.reload();
  await lore.locator('[data-lorebook-entry-select="le1"]').click();
  await expect(description).toHaveValue('Reviewed short text.');

  await lore.locator('[data-lorebook-compress-open]').click();
  const dialog = page.locator('[data-lorebook-compress]');
  await expect(dialog.locator('[data-compress-result]')).not.toHaveValue('');
  await dialog.locator('[data-compress-dismiss]').click();
  await expect(dialog.locator('[data-lorebook-compress-progress]')).toContainText('Entry 2 of');
  // A resize keeps the review where it is, with the text being reviewed.
  await expect(dialog.locator('[data-compress-result]')).not.toHaveValue('');
  await dialog.locator('[data-compress-result]').fill('Half-reviewed text.');
  for (const width of [500, 1280]) {
    await page.setViewportSize({ width, height: 700 });
    await expect(lore).toHaveAttribute('data-lorebook-layout', width === 500 ? 'narrow' : 'split');
    await expect(dialog.locator('[data-lorebook-compress-progress]')).toContainText('Entry 2 of');
    await expect(dialog.locator('[data-compress-result]')).toHaveValue('Half-reviewed text.');
  }
  await dialog.locator('[data-lorebook-compress-close]').click();
  await expect(dialog).toHaveCount(0);
});

// Crossing a layout breakpoint restyles the mounted surfaces; nothing remounts,
// so chosen files, open menus, unsaved text, and scroll positions stay.
test('resizing across layout breakpoints keeps open work', async ({ page }) => {
  const wide = { width: 1440, height: 600 };
  const narrow = { width: 500, height: 600 };
  const scrollTop = (target: Locator) => target.evaluate((element) => element.scrollTop);
  await page.setViewportSize(wide);
  await login(page);

  // Gallery: files picked for upload.
  await page.goto('/library/universes/u1');
  const library = page.locator('[data-view="library"]');
  await page.getByRole('tab', { name: 'Gallery', exact: true }).click();
  await page.locator('[data-entity-gallery] input[type="file"]').setInputFiles(
    ['one', 'two'].map((name) => ({
      name: `${name}.png`, mimeType: 'image/png', buffer: Buffer.from('png'),
    })),
  );
  const chosen = await page.locator('[data-gallery-upload-file]').innerText();
  for (const [size, layout] of [[narrow, 'narrow'], [wide, 'split']] as const) {
    await page.setViewportSize(size);
    await expect(library).toHaveAttribute('data-library-layout', layout);
    await expect(page.locator('[data-gallery-upload-file]')).toHaveText(chosen);
  }

  // Lorebook entry: unsaved text and the editor's scroll position.
  await page.goto('/library/lorebooks/lb1');
  const lore = page.locator('[data-lorebook-editor]');
  await lore.locator('[data-lorebook-entry-select="le1"]').click();
  await lore.locator('[data-entry-description]').fill('Unsaved words.');
  const entryScroll = lore.locator('[data-lorebook-entry-scroll]');
  await entryScroll.evaluate((element) => { element.scrollTop = 200; });
  for (const [size, layout] of [[narrow, 'narrow'], [wide, 'split']] as const) {
    await page.setViewportSize(size);
    await expect(lore).toHaveAttribute('data-lorebook-layout', layout);
    await expect(lore.locator('[data-entry-description]')).toHaveValue('Unsaved words.');
    // Scroll anchoring may shift the offset while text above reflows.
    expect(await scrollTop(entryScroll)).toBeGreaterThan(50);
  }

  // Connections: the same editor element, its fields still where they were. A
  // short window has the bars above the fields inside that element, a phone
  // turned on its side too.
  await page.goto('/connections');
  const workspace = page.locator('[data-connections-workspace]');
  await workspace.locator('[data-connections-row]').first().click();
  const editorScroll = workspace.locator('[data-connections-detail] [data-container-body]').first();
  await expect.poll(() => editorScroll.evaluate((element) => {
    element.scrollTop = 90;
    return element.scrollTop;
  })).toBe(90);
  const editorBody = await editorScroll.elementHandle();
  const onItsSide = { width: 900, height: 400 };
  for (const [size, layout, short] of [
    [narrow, 'narrow', true], [wide, 'split', false], [onItsSide, 'split', true], [wide, 'split', false],
  ] as const) {
    await page.setViewportSize(size);
    await expect(workspace).toHaveAttribute('data-connections-layout', layout);
    await expect(workspace.locator('[data-container-body] [data-editor-bar]')).toHaveCount(short ? 1 : 0);
    await expect.poll(() => editorBody!.evaluate((element) => {
      const bar = element.querySelector('[data-editor-bar]');
      return [element.isConnected, Math.round(element.scrollTop - (bar?.getBoundingClientRect().height ?? 0))];
    })).toEqual([true, 90]);
    await expect(workspace.locator('[data-container-footer]')).toBeInViewport({ ratio: 1 });
  }

  // Chat: a pinned timeline stays at the bottom, and the side panel does
  // not jump to its top when it moves between the rail and the narrow drawer.
  await openChat(page, 'c1');
  const log = page.locator('[data-chat-timeline-scroller]');
  await page.locator('[data-chat-center] textarea').first().fill('Unsent draft');
  const panel = page.locator('[data-panel-body="left"]');
  // Folded rows are too short to scroll in the drawer.
  for (const row of [0, 1]) {
    const toggle = panel.locator('[data-party-member] [data-party-row-toggle]').nth(row);
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
  }
  // While they still open, the browser moves the scroll place along.
  await expect.poll(() => panel.evaluate((element) =>
    element.getAnimations({ subtree: true }).filter((animation) => animation.timeline === document.timeline).length,
  )).toBe(0);
  await expect.poll(() => panel.evaluate((element) => {
    element.scrollTop = 150;
    return element.scrollTop;
  })).toBe(150);
  await expectPinnedToBottom(log);
  await page.setViewportSize(narrow);
  await page.locator('[data-chat-tools-menu]').click();
  await page.getByRole('menuitem', { name: 'Party', exact: true }).click();
  await expect(panel).toBeVisible();
  await expect.poll(() => scrollTop(panel)).toBeGreaterThan(100);
  await expectPinnedToBottom(log);
  await page.setViewportSize(wide);
  await expect.poll(() => scrollTop(panel)).toBeGreaterThan(100);
  await expectPinnedToBottom(log);
  await expect(page.locator('[data-chat-center] textarea').first()).toHaveValue('Unsent draft');
});

// Another name in one chat: a line of the story says so, and goes with the name.
test('a member gets another name in the chat, and deleting the line takes it back', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c1');
  const member = page.locator('[data-panel-side="left"] [data-party-member]').last();
  const label = member.locator('[data-party-member-label]');
  const before = (await label.innerText()).trim();
  await member.locator('[data-party-member-menu]').click();
  await page.getByRole('menuitem', { name: 'Rename in this chat' }).click();
  await expect(page.locator('[data-member-new-name]')).toBeFocused();
  await page.locator('[data-member-new-name]').fill('Tomas');
  await page.keyboard.press('Enter');
  const line = page.locator('[data-rename-line]');
  await expect(line).toHaveText(`${before} is called Tomas from now on.`);
  await expect(label).toHaveText('Tomas');
  await expect(page.locator('article').filter({ hasText: before }).last()).toBeVisible();
  await line.locator('[data-rename-line-delete]').click();
  await expect(line).toHaveCount(0);
  await expect(label).toHaveText(before);
});

// Reply now: members of the party speak on top of the latest turn, one from the
// card and several from the top, and no turn opens.
test('party members reply when asked, alone and together', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c1');
  const party = page.locator('[data-panel-side="left"] [data-party-panel]');
  const rows = async () =>
    page.evaluate(async () => (await (await fetch('/chats/c1/state')).json()).rows as { id: string; text: string; role: string; member_id?: string }[]);
  const before = await rows();

  await party.locator('[data-party-member-ask]').last().click();
  await expect.poll(async () => (await rows()).length).toBe(before.length + 1);
  const together = page.locator('[data-party-ask-reply]');
  const several = party.locator('[data-party-ask-open]');
  await several.click();
  await expect(together).toBeDisabled();
  for (const box of await page.locator('[data-party-ask] [role="checkbox"]').all()) await box.click();
  await expect(together).toBeEnabled();
  await together.click();
  await expect(together).toHaveCount(0);
  await expect.poll(async () => (await rows()).length).toBe(before.length + 3);
  await expect(party.locator('[data-party-member-ask]').last()).toBeEnabled();

  const added = (await rows()).slice(before.length);
  expect(added.every((row) => row.role === 'assistant')).toBe(true);
  expect(added.map((row) => row.member_id)).toEqual([added[0]!.member_id, added[1]!.member_id, added[0]!.member_id]);

  // A member who answers with nothing leaves a note to try again from.
  await page.request.post('/__mock/stream', { data: { script: { silent: true } } });
  await party.locator('[data-party-member-ask]').last().click();
  const note = page.locator('[data-silent-reply]');
  await expect(note).toContainText('had nothing to say');
  expect((await rows()).length).toBe(before.length + 3);
  await note.getByRole('button', { name: 'Try again' }).click();
  await expect.poll(async () => (await rows()).length).toBe(before.length + 4);
  await expect(note).toHaveCount(0);

  // The arrow of one member's reply writes another swipe into that message.
  const log = page.getByRole('log', { name: 'Chat history' });
  const settled = await rows();
  const target = settled.at(-2)!;
  const message = log.locator(`[data-row-id="${target.id}"]`);
  await message.scrollIntoViewIfNeeded();
  await holdStream(page.request, 2);
  await message.getByRole('button', { name: /^Write another version/ }).click();
  const job = await waitForParkedJob(page.request, 'c1', 'regenerate');
  await expect(message.locator('[data-continuing]')).toContainText('Writing another swipe');
  await expect(liveStages(page)).toHaveCount(0);
  await releaseStream(page.request);
  await waitForJobState(page.request, job.id, 'done');
  await expect(message.locator('[data-continuing]')).toHaveCount(0);
  await expect(message.locator('[data-swipe-count]')).toContainText('2/2');
  const swiped = await rows();
  expect(swiped.map((row) => row.id)).toEqual(settled.map((row) => row.id));
  expect(swiped.filter((row, i) => row.text !== settled[i]!.text).map((row) => row.id)).toEqual([target.id]);

  // Regenerating the turn keeps every reply that was asked for.
  const asked = settled.slice(before.length).map((row) => row.id);
  await page.getByRole('button', { name: 'More turn actions' }).last().click();
  await page.getByRole('menuitem', { name: /^Regenerate everything after your message/ }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('4 replies you asked for with Reply now stay.');
  await dialog.locator('[data-confirm-dialog-confirm]').click();
  await expect.poll(async () => (await rows()).some((row) => settled.every((old) => old.id !== row.id))).toBe(true);
  expect((await rows()).slice(-asked.length).map((row) => row.id)).toEqual(asked);
});

// Chat side bodies: Party/Lore(+Starred/ChatLorebooks)/Context/Activity/
// Media render their vendor compositions in the rails, TurnInfo opens as one
// overlay, tab move + collapse keep the visited body, and the narrow drawer
// spot-check keeps a single Close panel. Seeded c1 carries 2 party members,
// starred entry sn1, chat lorebook entry cen1, and image img1.
test('a free-form party talks on its own until it is paused', async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  await login(page);
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.locator('[data-universe-card] button').first().click();
  await expect(page.getByRole('radio', { name: /^Narrative/ })).toBeChecked();
  await page.locator('[data-new-chat-type]').getByText('Free-form party', { exact: true }).click();
  const world = page.locator('[data-new-chat-form] [data-party-world]');
  await world.getByRole('switch', { name: 'The world takes turns' }).click();
  await expect(world.locator('[data-section-summary]')).toHaveText('Auto 1x: once per round of the party');
  await world.locator('[data-section-toggle]').click();
  await world.getByRole('spinbutton').fill('9');
  await world.getByRole('spinbutton').press('Tab');
  await world.locator('[data-section-toggle]').click();
  await page.locator('[data-new-chat-characters]').click();
  for (const name of ['Mara Vell', 'Dorn the Wanderer']) await page.getByRole('option', { name }).click();
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Create chat' }).click();

  const bar = page.locator('[data-party-run]');
  const status = bar.locator('[data-party-run-status]');
  await expect(status).toContainText('Write something');
  await page.getByRole('textbox', { name: 'Message text' }).fill('Dorn, what did you see?');
  await page.keyboard.press('Enter');
  // The one named answers, and after a break the other goes on without the user.
  await expect(status).toHaveText(/^Mara Vell is next in/);
  await bar.locator('[data-party-run-now]').click();
  await expect(status).toHaveText(/^Dorn the Wanderer is next in/);
  // In the middle of a sentence: the keys and the button leave the text and the cursor alone.
  const box = page.getByRole('textbox', { name: 'Message text' });
  const tag = page.locator('[data-party-paused-tag]');
  const toggle = page.locator('[data-party-run-toggle]');
  await box.fill('Wait ');
  await expect(status).toHaveText('Dorn the Wanderer waits while you write');
  await expect(tag).toHaveCount(0);
  await page.keyboard.press('Control+Space');
  await expect(tag).toHaveText('Paused');
  await expect(toggle).toHaveAccessibleName('Go on');
  await toggle.click();
  await expect(tag).toHaveCount(0);
  await toggle.click();
  await expect(tag).toHaveText('Paused');
  await page.keyboard.type('a moment');
  await expect(box).toHaveValue('Wait a moment');
  await expect(status).toHaveText(/^Paused\. Dorn the Wanderer (would be next|is next, \d+ s after you go on)\.$/);
  await bar.locator('[data-party-run-world]').click();
  await expect(page.getByRole('log')).toContainText('World');
  await expect(tag).toHaveText('Paused');
  await box.focus();
  await tag.click();
  await expect(toggle).toHaveAccessibleName('Pause');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('Wait a moment');
  await box.fill('');

  await page.getByRole('button', { name: 'Expand left panel', exact: true }).click();
  await expect(page.locator('[data-party-member-when]').filter({ hasText: 'Next: waited' })).toHaveCount(1);
  await expect(page.locator('[data-party-panel] [data-party-world] [data-section-summary]')).toHaveText('Auto 9x: every 18 messages');
});

test('side panels: bodies render, move/collapse survival, narrow drawer', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 720 });
  await login(page);
  await openChat(page, 'c1');
  const left = page.locator('[data-panel-side="left"]');
  const right = page.locator('[data-panel-side="right"]');

  // Party is the default left body: compact member cards, one footer
  // that says what is saved in the host target, and an independently scrolling panel body.
  await expect(left.locator('[data-party-panel]')).toBeVisible();
  await expect(left.locator('[data-party-member]')).toHaveCount(2);
  await expect(left.locator('[data-party-user]')).toBeVisible();
  await expect(left.locator('[data-auto-save]')).toHaveCount(1);
  const scrolled = await left.locator('[data-panel-body="left"]').evaluate((el) => {
    el.scrollTop = el.scrollHeight;
    return el.scrollTop;
  });
  expect(scrolled).toBeGreaterThan(0);

  // The right side opens on Activity; Context loads its summary by itself.
  await expect(right.locator('[data-activity-panel]')).toBeVisible();
  await expect(right.locator('[data-activity-active-empty]')).toContainText('Nothing is running');
  await openPanelTab(page, 'right', 'chat.context', 'Context');
  await expect(right.locator('[data-context-panel]')).toBeVisible();
  await expect
    .poll(async () => right.locator('[data-context-summary], [data-context-empty]').count())
    .toBeGreaterThan(0);

  // Lore shows the starred entries of the seeded chat, folded.
  await openPanelTab(page, 'left', 'chat.lore', 'Lore');
  await expect(left.locator('[data-lore-panel]')).toBeVisible();
  await expect(left.locator('[data-starred-section]')).toBeVisible();
  await expect(left.locator('[data-starred-note="sn1"]')).toBeVisible();

  // Move the visited Lore body to the other side: content survives in place.
  await left.locator('[data-tab-menu]').click();
  await page.getByRole('menuitem', { name: 'Move to other side', exact: true }).click();
  await expect(right.locator('[data-starred-note="sn1"]')).toBeVisible();
  await expect(left.locator('[data-panel-tab-id="chat.lore"]')).toHaveCount(0);

  // The gallery joins the right side.
  await openPanelTab(page, 'right', 'chat.media', 'Gallery');
  await expect(right.locator('[data-media-panel]')).toBeVisible();
  await expect(right.locator('[data-media-group]').first()).toBeVisible();
  await expect(right.locator('[data-media-tile="img1"]')).toBeVisible();
  await expect(right.getByRole('button', { name: 'Close', exact: true })).toHaveCount(0);

  // Turn info opens as a single-header overlay from the last turn actions.
  const log = page.getByRole('log', { name: 'Chat history' });
  await log
    .locator('button[aria-label="More turn actions"]')
    .last()
    .click();
  await page.getByRole('menuitem', { name: 'Turn info', exact: true }).click();
  const turnInfoDialog = page
    .getByRole('dialog')
    .filter({ has: page.locator('[data-turn-info-panel]') });
  await expect(page.locator('[data-turn-info-panel]')).toBeVisible();
  await expect(page.locator('[data-turn-info-overview]')).toBeVisible();
  await expect(turnInfoDialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await turnInfoDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('[data-turn-info-panel]')).toHaveCount(0);

  // Collapse/expand keeps the active Media body mounted with its content.
  await right.getByRole('button', { name: 'Collapse panel', exact: true }).click();
  await expect(right).toHaveAttribute('data-collapsed', 'true');
  await page.getByRole('button', { name: 'Expand right panel', exact: true }).click();
  await expect(right).toHaveAttribute('data-collapsed', 'false');
  await expect(right.locator('[data-media-tile="img1"]')).toBeVisible();

  // Narrow drawer spot-check: Party body with exactly one Close panel button.
  await page.setViewportSize({ width: 375, height: 667 });
  const drawer = page.locator('[data-panel-side="left"]');
  await page.locator('[data-chat-tools-menu]').click();
  await page.getByRole('menuitem', { name: 'Party', exact: true }).click();
  await expect(drawer).toBeVisible();
  await expect(drawer.locator('[data-party-panel]')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Close panel', exact: true })).toHaveCount(1);
  await drawer.getByRole('button', { name: 'Close panel', exact: true }).click();
  await expect(drawer).toBeHidden();
});

// Workflows: NewChat opens at its universe browser with one footer; Guided is a controlled
// UStepper whose Back/Next/Finish stay validation-gated before any accepted
// result; library import runs UFileUpload -> parser -> outcome rows.
test('workflows: new chat form, guided stepper, import accept', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);

  // New chat: universe browser first, one footer, header Close, clean close.
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  const newChat = page.locator('[data-new-chat-form]');
  await expect(newChat).toBeVisible();
  await expect(page.locator('[data-new-chat-footer]')).toHaveCount(1);
  await expect(newChat).toContainText('Choose a universe');
  const newChatDialog = page.getByRole('dialog').filter({ has: newChat });
  await expect(newChatDialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await newChatDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(newChat).toHaveCount(0);

  // Guided from the seeded universe editor: stepper + validation reasons.
  await page.goto('/library/universes/u1');
  await expect(page.locator('[data-universe-editor]')).toBeVisible();
  await page.getByRole('tab', { name: /^Scenarios/ }).click();
  await page.locator('[data-universe-scenario-guided]').click();
  const guided = page.locator('[data-guided-dialog]');
  await expect(guided).toBeVisible();
  await expect(page.locator('[data-guided-host-label]')).toBeVisible();
  const stepper = page.locator('[aria-label="Guided steps"]');
  await expect(stepper).toBeVisible();
  const steps = stepper.locator('[data-slot="item"]');
  await expect.poll(async () => steps.count()).toBeGreaterThan(0);
  await expect(page.locator('[data-guided-footer]')).toHaveCount(1);
  await expect(page.locator('[data-guided-back]')).toHaveCount(0);
  await expect(page.locator('[data-guided-finish]')).toBeDisabled();
  await expect(page.locator('[data-guided-finish-reason]')).not.toBeEmpty();
  const guidedDialog = page.getByRole('dialog').filter({ has: guided });
  await expect(guidedDialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await page.locator('[data-guided-brief]').fill('a city of ash and rain');
  await expect(page.locator('[data-guided-brief]')).toHaveValue('a city of ash and rain');
  // Zero guided requests: the single close guard closes directly.
  await guidedDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(guided).toHaveCount(0);

  // Library import: header Import -> file -> submit gate -> accepted tally.
  await page.goto('/library/universes');
  await expect(page.locator('[data-library-overflow-trigger]')).toBeVisible();
  await page.locator('[data-library-import-open]').click();
  await expect(page.locator('[data-import-flow]')).toBeVisible();
  await expect(page.locator('[data-library-import]')).toHaveAttribute(
    'data-library-import-flow',
    'import',
  );
  await expect(page.locator('[data-import-submit]')).toBeDisabled();
  await expect(page.locator('[data-import-disabled-reason]')).toContainText(
    'Choose a file or paste a link',
  );
  const bundle = JSON.stringify({
    format: 'chronicles-decree',
    version: 1,
    kind: 'lorebook',
    items: [{ name: 'Smoke Imported Book', entries: [] }],
  });
  // UFileUpload forwards $attrs onto its hidden input element itself.
  await page
    .locator('input[data-import-file]')
    .setInputFiles({
      name: 'smoke-book.json',
      mimeType: 'application/json',
      buffer: Buffer.from(bundle, 'utf8'),
    });
  await expect(page.locator('[data-import-file-selected]')).toContainText('smoke-book.json');
  await expect(page.locator('[data-import-submit]')).toBeEnabled();
  await page.locator('[data-import-submit]').click();
  await expect(page.locator('[data-import-outcome]')).toBeVisible();
  await expect(page.locator('[data-import-tally-added]')).toHaveAttribute(
    'data-import-tally-added',
    '1',
  );
  await expect(page.locator('[data-import-result]')).toHaveCount(1);
  await expect(page.locator('[data-import-result]')).toHaveAttribute('data-import-result-action', 'added');
  const importDialog = page
    .getByRole('dialog')
    .filter({ has: page.locator('[data-library-import]') });
  await expect(importDialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await importDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(page.locator('[data-library-import]')).toHaveCount(0);
});

// Media + secondary dialogs: ChatSettings UTabs with one clean footer,
// composer commands help, lightbox zoom (button + keyboard), status popover,
// shortcuts help, restore-windows empty outcome, confirm cancel path, and
// the entity gallery at desktop + narrow widths.
test('media/dialogs: settings tabs, lightbox zoom, help/restore/confirm/status, gallery', async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c1');

  // Chat settings: UTabs tabpanel switching, one guarded footer, clean close.
  const settingsDialog = await openChatSettings(page);
  await expect(page.locator('[data-chat-settings-dialog]')).toBeVisible();
  await expect(page.locator('[data-chat-settings-tabs]')).toHaveAttribute(
    'data-active-tab',
    'general',
  );
  await settingsDialog.getByRole('tab', { name: 'History', exact: true }).click();
  await expect(page.locator('[data-chat-settings-tabs]')).toHaveAttribute(
    'data-active-tab',
    'history',
  );
  await expect(page.locator('[data-chat-settings-tab="history"]')).toBeVisible();
  await expect(settingsDialog.locator('[data-auto-save]')).toHaveAttribute('data-state', 'idle');
  await page.keyboard.press('Escape');
  await expect(settingsDialog).toBeHidden();

  // Composer commands help opens from the composer overflow menu (the
  // commands-palette button is a separate surface): single-header dialog.
  await page.locator('[data-composer-overflow]').click();
  await page.getByRole('menuitem', { name: 'Commands help', exact: true }).click();
  const commandsDialog = page.getByRole('dialog', { name: 'Composer commands and keys' });
  await expect(commandsDialog).toBeVisible();
  await expect(commandsDialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await commandsDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(commandsDialog).toBeHidden();

  // Lightbox: seeded single image gates variant arrows out; zoom by button
  // and by keyboard, then reset.
  const log = page.getByRole('log', { name: 'Chat history' });
  await log.locator('[data-turn-images] [data-image-tile="img1"] > button').click();
  await expect(page.locator('[data-media-lightbox]')).toBeVisible();
  await expect(page.locator('[data-lightbox-stage]').getByRole('button', { name: /^(Previous|Next) / })).toHaveCount(0);
  await expect(page.locator('[data-lightbox-zoom-level]')).toContainText('100%');
  await page.locator('[data-lightbox-zoom-in]').click();
  await expect(page.locator('[data-lightbox-zoom-level]')).toContainText('125%');
  await page.keyboard.press('+');
  // Every press is a quarter more: 125% -> 156.25 -> 156%.
  await expect(page.locator('[data-lightbox-zoom-level]')).toContainText('156%');
  // A long drag stops exactly at the edge, so every part can be reached.
  const frame = (await page.locator('[data-zoom-stage]').boundingBox())!;
  await page.mouse.move(frame.x + 20, frame.y + 20);
  await page.mouse.down();
  await page.mouse.move(frame.x + 1200, frame.y + 700, { steps: 5 });
  await page.mouse.up();
  await expect
    .poll(async () => {
      const layer = (await page.locator('[data-zoom-layer]').boundingBox())!;
      return [Math.round(layer.x - frame.x), Math.round(layer.y - frame.y)];
    })
    .toEqual([0, 0]);
  await page.locator('[data-lightbox-zoom-reset]').click();
  await expect(page.locator('[data-lightbox-zoom-level]')).toContainText('100%');
  const lightboxDialog = page
    .getByRole('dialog')
    .filter({ has: page.locator('[data-media-lightbox]') });
  await lightboxDialog.locator('button[aria-label="Close"]').first().click();
  await expect(page.locator('[data-media-lightbox]')).toHaveCount(0);

  // Shortcuts help via the global '?' hotkey: single header Close.
  await page.evaluate(() => {
    (document.activeElement as HTMLElement | null)?.blur();
  });
  await page.keyboard.press('?');
  const shortcutsDialog = page.getByRole('dialog', { name: 'Keyboard shortcuts' });
  await expect(page.locator('[data-shortcuts-dialog]')).toBeVisible();
  await expect(page.locator('[data-shortcuts-group]').first()).toBeVisible();
  await expect(shortcutsDialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await shortcutsDialog.getByRole('button', { name: 'Close', exact: true }).click();
  await expect(shortcutsDialog).toBeHidden();

  // Restore windows without open window records: the palette action is
  // disabled (the empty-state dialog is unit-covered).
  await page.keyboard.press('Control+K');
  await expect(page.locator('[data-command-palette]')).toBeVisible();
  await page.getByLabel('Command palette search').fill('Restore windows');
  await expect(page.getByRole('option', { name: /Restore windows/ })).toBeDisabled();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-command-palette]')).toHaveCount(0);

  // Confirm dialog: single header Close; cancel keeps the seeded chat.
  await page.goto('/');
  const menuButton = page.locator('[data-chats-list]').getByRole('button', { name: 'Actions for The Tavern Meeting', exact: true });
  await expect(menuButton).toBeVisible();
  await menuButton.click();
  await page.getByRole('menuitem', { name: 'Delete', exact: true }).click();
  const confirmDialog = page.getByRole('dialog', { name: 'Delete chat' });
  await expect(confirmDialog).toBeVisible();
  await expect(confirmDialog.getByRole('button', { name: 'Close', exact: true })).toHaveCount(1);
  await expect(confirmDialog.locator('[data-confirm-dialog-cancel]')).toBeVisible();
  await confirmDialog.locator('[data-confirm-dialog-cancel]').click();
  await expect(confirmDialog).toBeHidden();
  await expect(menuButton).toBeVisible();

  // Status popover toggles as a single popover outside a chat; terminal-toast host present.
  await page.locator('[data-status-trigger]').click();
  await expect(page.locator('[data-status-popover]')).toBeVisible();
  await expect(page.locator('[data-status-popover]')).toHaveCount(1);
  await page.locator('[data-status-trigger]').click();
  await expect(page.locator('[data-status-popover]')).toBeHidden();
  await expect(page.locator('[data-terminal-toasts]')).toHaveCount(1);

  // Entity gallery: seeded empty outcome at desktop, reflows at 375px.
  await page.goto('/library/universes/u1');
  await expect(page.locator('[data-universe-editor]')).toBeVisible();
  await page.getByRole('tab', { name: 'Gallery', exact: true }).click();
  await expect(page.locator('[data-entity-gallery]')).toBeVisible();
  await expect
    .poll(async () => page.locator('[data-gallery-empty], [data-gallery-asset]').count())
    .toBeGreaterThan(0);
  await expect(page.locator('[data-gallery-count]')).toBeVisible();
  await page.setViewportSize({ width: 375, height: 667 });
  await expect(page.locator('[data-entity-gallery]')).toBeVisible();
  const overflow = await horizontalOverflow(page);
  expect(overflow.docOverflow).toBeLessThanOrEqual(1);
  expect(overflow.bodyOverflow).toBeLessThanOrEqual(1);
});

test('continue streams into the reply it extends', async ({ page, request }) => {
  await login(page);
  await openChat(page, 'c3');
  const log = page.getByRole('log', { name: 'Chat history' });
  const replies = log.locator('[data-row-id][data-role="assistant"]');
  await expect(replies.first()).toBeVisible();
  const tail = replies.last();
  const before = await tail.getAttribute('data-row-id');
  const original = await rowMarkdownText(tail);

  await holdStream(request, 2);
  await page.getByRole('button', { name: /^Continue/ }).click();
  const job = await waitForParkedJob(request, 'c3', 'continue');
  await expect(tail.locator('[data-continuing]')).toBeVisible();
  await expect.poll(() => rowMarkdownText(tail)).toContain(normalizeText(job.provisional));
  await expect(liveStages(page)).toHaveCount(0);
  await expect(tail).toHaveAttribute('data-row-id', before!);

  await releaseStream(request);
  await waitForJobState(request, job.id, 'done');
  await expect(log.locator('[data-continuing]')).toHaveCount(0);
  await expect(tail).toHaveAttribute('data-row-id', before!);
  expect(await rowMarkdownText(tail)).toContain(original);
});

test('library favorites: mark, filter, and keep the mark across reload', async ({ page }) => {
  await login(page);
  await page.goto('/library/universes');
  const star = page.locator('[data-library-favorite="u1"]');
  await expect(star).toHaveAttribute('aria-pressed', 'false');
  await star.click();
  await expect(star).toHaveAttribute('aria-pressed', 'true');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(star).toHaveAttribute('aria-pressed', 'true');
});

test('a prompt changed elsewhere asks before overwriting, and a deleted one stays gone', async ({
  page,
}) => {
  await login(page);
  await page.goto('/library/promptbook/pb1');
  const text = page.locator('[data-promptbook-text]');
  await expect(text).not.toHaveValue('');
  await text.fill('Written here.');
  // Another client saves the same prompt first.
  await page.evaluate(async () => {
    const { entry } = await (await fetch('/promptbook/pb1')).json();
    const { name, placement, scope, tags, revision } = entry;
    await fetch('/promptbook/pb1', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name, placement, scope, tags, text: 'Written elsewhere.', expected_revision: revision,
      }),
    });
  });
  await page.locator('[data-footer-save]').click();
  await expect(page.locator('[data-footer-conflict]')).toBeVisible();
  await expect(text).toHaveValue('Written here.');
  await page.locator('[data-footer-overwrite]').click();
  await expect(page.locator('[data-footer-conflict]')).toHaveCount(0);
  await expect(page.locator('[data-footer-save]')).toHaveAttribute('data-dirty', 'false');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(text).toHaveValue('Written here.');

  await page.locator('[data-footer-destructive-action]').click();
  await page.getByRole('dialog').getByRole('button', { name: /^Delete/ }).click();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await page.goto('/library/promptbook');
  await expect(page.locator('[data-library-row-id="pb2"]')).toBeVisible();
  await expect(page.locator('[data-library-row-id="pb1"]')).toHaveCount(0);
});

test('duplicate copies a library entity and a connection and opens the copy', async ({ page }) => {
  await login(page);
  await page.goto('/library/universes/u1');
  const rows = page.locator('[data-library-row]');
  await expect(rows.first()).toBeVisible();
  const before = await rows.count();
  await page.locator('[data-library-duplicate]').click();
  await expect(rows).toHaveCount(before + 1);
  await expect(page).not.toHaveURL(/\/library\/universes\/u1$/);

  await page.goto('/connections/connections');
  const connections = page.locator('[data-connections-row="connection"]');
  await connections.first().click();
  const count = await connections.count();
  await page.locator('[data-connections-duplicate="connection"]').click();
  await expect(connections).toHaveCount(count + 1);

  const download = page.waitForEvent('download');
  await page.locator('[data-connections-export="connection"]').click();
  expect((await download).suggestedFilename()).toMatch(/\.json$/);
});

test('a chat can be exported as an archive', async ({ page }) => {
  await login(page);
  await openChat(page, 'c1');
  await page.locator('[aria-label^="Chat menu"]').click();
  await page.getByRole('menuitem', { name: 'Export chat' }).click();
  const dialog = page.getByRole('dialog', { name: 'Export chat' });
  await expect(dialog.locator('[data-chat-export-pictures]')).toBeChecked();
  await expect(dialog.locator('[data-chat-export-music]')).toBeChecked();
  const download = page.waitForEvent('download');
  await dialog.locator('[data-confirm-dialog-confirm]').click();
  expect((await download).suggestedFilename()).toMatch(/\.zip$/);
});

test('an exported chat imports as a new chat and names what is missing', async ({ page }) => {
  await login(page);
  await page.goto('/');
  await page.locator('[data-view="chats"] input[type="file"]').setInputFiles({
    name: 'night-watch.zip',
    mimeType: 'application/zip',
    buffer: Buffer.from('mock-chat c1'),
  });
  const notice = page.locator('[data-chats-imported]');
  await expect(notice).toContainText('u-elsewhere');
  await notice.getByRole('button', { name: 'Open chat' }).click();
  await expect(page).toHaveURL(/\/chat\/[^/]+$/);
});

// Library, Connections and Settings are pages of one dialog over the chat, which
// stays open behind it; the chat's own settings have a dialog of their own.
test('one dialog over the chat holds the pages and asks before unsaved changes are left', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c1');
  const composer = page.getByRole('textbox', { name: 'Message text' });
  await composer.fill('Unsent words');
  const pages = page.locator('[data-chat-tool="pages"]');
  const pane = page.locator('[data-chat-page-pane]');

  await pages.click();
  await page.locator('[data-chat-page="connections"]').click();
  await expect(page).toHaveURL(/\/connections/);
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);
  await expect(page).toHaveURL(/\/chat\/c1$/);
  await expect(composer).toHaveValue('Unsent words');

  // It opens on the page it was last on.
  await pages.click();
  await expect(page).toHaveURL(/\/connections/);
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);

  // The chat's own settings stand alone under its name, and do not become the last page.
  const name = (await page.locator('[data-chat-name]').innerText()).trim();
  await openChatSettings(page);
  await expect(page.getByRole('dialog', { name, exact: true })).toBeVisible();
  await expect(page.locator('[data-chat-page]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);
  await pages.click();
  await expect(page).toHaveURL(/\/connections/);
  await page.keyboard.press('Escape');

  // What belongs to the chat is saved on leaving it; a connection asks first, which can be called off.
  await openChatSettings(page);
  await pane.locator('[data-chat-settings-name]').fill('Another name');
  await pane.locator('[data-connection-edit]').click();
  await expect(page.locator('[data-chat-name]')).toHaveText('Another name');
  const connection = pane.locator('[data-connection-name]');
  await connection.fill('Another connection');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /^(Cancel|Keep editing|Stay)/ }).last().click();
  await expect(connection).toHaveValue('Another connection');
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: /Discard/ }).last().click();
  await expect(connection).not.toHaveValue('Another connection');
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);

  // A phone gets the whole screen for it.
  await page.setViewportSize({ width: 390, height: 800 });
  await page.locator('[data-chat-tools-menu]').click();
  await page.getByRole('menuitem', { name: 'Library & settings', exact: true }).click();
  await expect(pane).toBeVisible();
  const box = async () => {
    const at = (await page.getByRole('dialog').filter({ has: pane }).boundingBox())!;
    return [at.x, at.y, at.width, at.height].map(Math.round);
  };
  await expect.poll(box).toEqual([0, 0, 390, 800]);
});

test('search keeps its results after a jump and moves the chat from its own window', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c3');
  await page.keyboard.press('Control+Shift+F');
  const input = page.locator('[data-search-input]');
  await expect(input).toBeFocused();
  await input.fill('the');
  const hits = page.locator('[data-search-hit]');
  await hits.first().click();
  await expect(page).toHaveURL(/[?&]row=/);
  await expect(hits.first()).toBeVisible();

  const popup = await popOutPanelTab(page, 'right');
  await popup.locator('[data-search-input]').fill('the');
  await expect(popup.locator('[data-search-hit]').nth(3)).toBeVisible();
  const before = page.url();
  await popup.locator('[data-search-hit]').nth(3).click();
  await expect.poll(() => page.url()).not.toBe(before);
  await expect(popup).toHaveURL(/\/popout\/chat\.search/);
});

test('the layout of side panels becomes the start of new chats when asked', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c1');
  const left = page.locator('[data-panel-side="left"]');
  await openPanelTab(page, 'left', 'chat.lore', 'Lore');
  await expect(left.locator('[data-lore-panel]')).toBeVisible();
  // Another chat still starts as shipped, until the layout is kept.
  await openChat(page, 'c3');
  await expect(left.locator('[data-party-panel]')).toBeVisible();
  await openChat(page, 'c1');
  await expect(left.locator('[data-lore-panel]')).toBeVisible();
  await left.locator('[data-panel-add-tab]').click();
  await page.getByRole('menuitem', { name: /^Use this layout for new chats/ }).click();
  await expect(page.getByText('New chats start with these panels', { exact: true }).first()).toBeVisible();
  await openChat(page, 'c3');
  await expect(left.locator('[data-lore-panel]')).toBeVisible();
});

test('chat search marks the match and browses messages by page', async ({ page }) => {
  await login(page);
  await openChat(page, 'c3');
  await openPanelTab(page, 'right', 'chat.search', 'Search');
  const strip = page.locator('[data-search-panel]');
  await strip.locator('[data-search-browse]').click();
  const hits = strip.locator('[data-search-hit]');
  await expect(hits.first()).toBeVisible();
  const firstPage = await hits.count();
  await strip.locator('[data-search-more]').click();
  await expect.poll(() => hits.count()).toBeGreaterThan(firstPage);
  await strip.locator('[data-search-input]').fill('the');
  await expect(strip.locator('mark').first()).toBeVisible();
});

test('a message is read aloud with a speech connection chosen for the chat', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(window, 'speechSynthesis', { value: undefined }));
  await login(page);
  await openChat(page, 'c1');
  await expect(page.getByRole('button', { name: 'Edit message' }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Read aloud' })).toHaveCount(0);
  await page.evaluate(async () => {
    const send = { method: 'POST', headers: { 'Content-Type': 'application/json' } };
    const { apis } = await (await fetch('/apis')).json();
    await fetch('/connections', {
      ...send,
      body: JSON.stringify({ name: 'Voices', type: 'tts', api_id: apis[0].id, model: 'kokoro', context_size: 4096 }),
    });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });

  await openChatSettings(page);
  await page.getByRole('tab', { name: 'Sound' }).click();
  await page.locator('[data-setting-input="speech.connection_id"]').click();
  await page.getByRole('option', { name: /Voices/ }).click();
  await expect(page.getByRole('dialog').locator('[data-auto-save]')).toHaveAttribute('data-state', 'saved');
  await page.keyboard.press('Escape');

  const button = page.getByRole('button', { name: 'Read aloud' }).last();
  await button.click();
  await expect(page.locator('[data-reading="playing"]')).toBeVisible();
  await expect(page.locator('[data-reading]')).toHaveCount(0);
});

test('a ComfyUI connection: settings from the lists, and a workflow of its own', async ({ page }) => {
  await login(page);
  const id = await page.evaluate(async () => {
    const post = async (path: string, body: object) =>
      (await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })).json();
    const { api } = await post('/apis', {
      name: 'ComfyUI', protocol: 'comfyui', base_url: 'http://my-computer:8188', endpoint_mode: 'api', auth_mode: 'bearer', max_concurrency: 1,
    });
    const { connection } = await post('/connections', {
      name: 'Pictures', type: 'image', api_id: api.id, model: 'mock-image', context_size: 4096,
    });
    return connection.id as string;
  });
  await page.goto(`/popout/connection.editor?entity_kind=connection&entity_id=${id}`);
  const pictures = page.locator('[data-connection-pictures]');
  await pictures.locator('[data-connection-picture-list="sampler"]').click();
  await page.getByRole('option', { name: /DPM/ }).click();
  await pictures.getByRole('button', { name: '832 x 1216' }).click();
  const workflow = page.locator('[data-connection-workflow]');
  await workflow.getByRole('button', { name: /Workflow/ }).first().click();
  await workflow.locator('[data-connection-workflow-text]').fill('{"1": {"class_type": "Any", "inputs": {"text": "%prompt%"}}}');
  await workflow.getByRole('button', { name: 'Use this workflow' }).click();
  await expect(workflow.locator('[data-connection-workflow-state]')).toContainText('1 node');
  expect((await horizontalOverflow(page)).docOverflow).toBeLessThanOrEqual(1);
  await page.getByRole('button', { name: 'Save', exact: true }).click();
  await expect
    .poll(() => page.evaluate(async (key) => (await (await fetch(`/connections/${key}`)).json()).connection.options, id))
    .toMatchObject({ sampler: 'dpmpp_2m', width: 832, height: 1216, workflow: { 1: { class_type: 'Any' } } });
});

test('without a speech connection the voices of the browser read, picked per card', async ({ page }) => {
  await stubBrowserVoices(page);
  await login(page);
  const asked: string[] = [];
  page.on('request', (request) => {
    if (/\/(actions|audio)/.test(request.url()) && request.method() === 'POST') asked.push(request.url());
  });
  await page.goto('/settings/new-chats');
  await page.locator('[data-browser-voice="narrator"]').locator('[data-browser-voice-pick]').click();
  await page.getByRole('option', { name: 'Ben' }).click();
  await expect(page.locator('[data-profile-input="speech.narrator_voice"]')).toHaveCount(0);
  await expect(page.locator('[data-footer-save]')).toHaveAttribute('data-dirty', 'false');

  const { characters } = await page.evaluate(async () => (await fetch('/characters')).json());
  await page.goto(`/library/characters/${characters[0].id}`);
  const field = page.locator(`[data-browser-voice="character:${characters[0].id}"]`);
  await expect(field).toBeVisible();
  await expect(page.locator('[data-character-voice]')).toHaveCount(0);
  await expect(field.getByRole('button', { name: 'Reset' })).toHaveCount(0);
  await field.locator('[data-browser-voice-pick]').click();
  await page.getByRole('option', { name: 'Ben' }).click();
  await field.getByRole('button', { name: 'Hear this voice' }).click();
  await expect(field.getByRole('button', { name: 'Stop the voice' })).toBeVisible();
  await expect(field.getByRole('button', { name: 'Hear this voice' })).toBeVisible();
  expect((await saidByBrowser(page)).map(([, voice]) => voice)).toEqual(['Ben']);
  await field.getByRole('button', { name: 'Reset' }).click();
  await expect(field.locator('[data-browser-voice-pick]')).toHaveText('Default voice');

  await openChat(page, 'c1');
  await page.getByRole('button', { name: 'Read aloud' }).last().click();
  await expect(page.locator('[data-reading="playing"]')).toBeVisible();
  await page.getByRole('button', { name: 'Stop reading aloud' }).click();
  await expect(page.locator('[data-reading]')).toHaveCount(0);
  // How many parts were read by then depends on the machine; after Stop none follows.
  const said = await saidByBrowser(page);
  await page.waitForTimeout(600);
  expect(await saidByBrowser(page)).toEqual(said);
  expect(asked).toEqual([]);
});

test('new replies are read by themselves, and one button in the top bar mutes all sound', async ({ page }) => {
  await stubBrowserVoices(page);
  await login(page);
  await openChat(page, 'c1');
  await openChatSettings(page);
  await page.getByRole('tab', { name: 'Sound' }).click();
  await page.getByRole('switch', { name: /Read new replies aloud/ }).click();
  await expect(page.getByRole('dialog').locator('[data-auto-save]')).toHaveAttribute('data-state', 'saved');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(500);
  expect(await saidByBrowser(page)).toEqual([]);

  const box = page.locator('[data-composer-textarea]');
  const reading = page.locator('[data-reading="playing"]');
  await box.fill('I knock.');
  await page.locator('[data-composer-primary]').click();
  await expect(reading).toBeVisible();

  const mute = page.locator('[data-mute]');
  await mute.click();
  await expect(mute).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('[data-reading]')).toHaveCount(0);
  const said = await saidByBrowser(page);
  await box.fill('I knock again.');
  await page.locator('[data-composer-primary]').click();
  await expect(page.getByText('I knock again.').first()).toBeVisible();
  await expect(page.locator('[data-composer-stop]')).toHaveCount(0);
  await page.waitForTimeout(600);
  expect(await saidByBrowser(page)).toEqual(said);

  await page.getByRole('button', { name: 'Read aloud' }).last().click();
  await page.getByRole('button', { name: 'Unmute and play' }).click();
  await expect(mute).toHaveAttribute('aria-pressed', 'false');
  await expect(reading).toBeVisible();
});

test('dictation adds to the message box and leaves sending to the user', async ({ page }) => {
  await stubRecognition(page, 'and a lantern');
  await login(page);
  await openChat(page, 'c1');
  const box = page.locator('[data-composer-textarea]');
  await box.fill('I take the rope');
  await page.getByRole('button', { name: 'Dictate', exact: true }).click();
  await expect(box).toHaveValue('I take the rope and a lantern');
  await expect(page.locator('[data-composer-dictation]')).toContainText('online service');
  await page.getByRole('button', { name: 'Stop dictating' }).click();
  await expect(page.locator('[data-composer-dictation]')).toHaveCount(0);
  await expect(box).toHaveValue('I take the rope and a lantern');
});

test('a voice is picked from the list and heard, and a typed name stays', async ({ page }) => {
  await login(page);
  await page.evaluate(async () => {
    const call = async (method: string, path: string, body?: unknown) =>
      (
        await fetch(path, {
          method,
          headers: { 'Content-Type': 'application/json' },
          body: body ? JSON.stringify(body) : undefined,
        })
      ).json();
    const { apis } = await call('GET', '/apis');
    const { connection } = await call('POST', '/connections', {
      name: 'Voices', type: 'tts', api_id: apis[0].id, model: 'kokoro', context_size: 4096,
    });
    const { revision } = await call('GET', '/profile/config');
    await call('PATCH', '/profile/config', {
      expected_revision: revision, patch: { speech: { connection_id: connection.id } },
    });
  });
  const { characters } = await page.evaluate(async () => (await fetch('/characters')).json());
  await page.goto(`/library/characters/${characters[0].id}`);
  const voice = page.locator('[data-character-voice]');
  await voice.click();
  await expect(page.getByRole('option')).toHaveCount(3);
  await voice.fill('bel');
  await page.getByRole('option', { name: 'Bella' }).click();
  await expect(voice).toHaveValue('af_bella');
  await expect(page.locator('[data-voice-name]')).toHaveText('Bella');

  await page.getByRole('button', { name: 'Hear this voice (paid call)' }).click();
  const again = page.getByRole('button', { name: 'Hear this voice again' });
  await expect(again).toBeVisible();
  await again.click();
  await expect(again).toBeVisible();

  // A long list is searched as a whole.
  await page.evaluate(async () => {
    const { connections } = await (await fetch('/connections')).json();
    const { id, revision } = connections.find((entry: { type: string }) => entry.type === 'tts');
    await fetch(`/connections/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ expected_revision: revision, model: 'many-voices' }),
    });
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await voice.click();
  await expect(page.getByRole('option', { name: 'Speaker 3 ' }).first()).toBeVisible();
  await voice.fill('speaker 487');
  await page.getByRole('option', { name: 'Speaker 487' }).click();
  await expect(voice).toHaveValue('voice_487');

  await voice.fill('my own');
  await expect(page.getByRole('button', { name: 'Hear this voice (paid call)' })).toBeVisible();
  await expect(voice).toHaveValue('my own');
});

test('a character of a universe is read from New chat, on top or in its own window', async ({ page, context }) => {
  await login(page);
  await page.evaluate(async () => {
    const response = await fetch('/universes', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'Lighthouse',
        data: {
          characters: [
            {
              key: 'mira',
              name: 'Mira',
              data: {
                description: { description: '{{self}} keeps the light.' },
                personality: 'Dry and patient.',
              },
            },
          ],
        },
      }),
    });
    if (!response.ok) throw new Error(await response.text());
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'New chat', exact: true }).click();
  await page.locator('input[data-universe-search], [data-universe-search] input').fill('Lighthouse');
  await page.keyboard.press('Enter');
  await page.locator('[data-new-chat-universe-characters-toggle]').click();
  await page.getByRole('button', { name: 'View Mira' }).click();
  const reader = page.locator('[data-character-reader]');
  await expect(reader.locator('[data-reading-text]')).toHaveText('Mira keeps the light.');
  await expect(reader.locator('[data-content-size-total]')).toContainText('tokens go along');
  await reader.getByRole('button', { name: /^Personality/ }).click();
  await expect(reader.getByText('Dry and patient.')).toBeVisible();
  const [own] = await Promise.all([
    context.waitForEvent('page'),
    page.locator('[data-reader-popout]').click(),
  ]);
  await expect(own.locator('[data-reading-text]')).toHaveText('Mira keeps the light.');
  await expect(reader).toHaveCount(0);
  await expect(page.locator('[data-new-chat-universe-characters-toggle]')).toBeVisible();
});

test('activity: a chat lists its own work; a guided draft goes back to its card from the page', async ({ page }) => {
  await page.setViewportSize({ width: 1600, height: 860 });
  await login(page);
  await page.goto('/library/universes/u2');
  await page.getByRole('tab', { name: /^Scenarios/ }).click();
  await page.locator('[data-universe-scenario-guided]').click();
  await page.locator('[data-guided-brief]').fill('a foggy pier at night');
  await page.locator('[data-guided-generate]').click();
  await expect(page.locator('[data-guided-review]')).toBeVisible();
  // The reload drops the open dialog and the card's editor tab.
  await page.reload();

  await openChat(page, 'c1');
  const panel = page.locator('[data-panel-region][data-side="right"] [data-activity-panel]');
  await expect(panel.locator('[data-activity-active-empty]')).toBeVisible();
  await expect(panel.locator('[data-activity-item]')).toHaveCount(0);
  await panel.locator('[data-activity-all]').click();
  await expect(page).toHaveURL(/\/activity$/);

  const row = page.locator('[data-view="activity"] [data-activity-item]').filter({ hasText: 'a foggy pier' });
  await expect(row).toContainText('Guided scenario');
  await row.locator('[data-activity-open]').click();
  await expect(page).toHaveURL(/\/library\/universes\/u2$/);
  await page.locator('[data-guided-finish]').click();
  await expect(page.locator('[data-guided-dialog]')).toHaveCount(0);
  await expect(page.getByRole('tab', { name: /^Scenarios/ })).toHaveAttribute('aria-selected', 'true');
});

test('pictures of a turn stand beside the reply without moving it when they load', async ({ page, request }) => {
  await resetMock(request, { pictures: true });
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await page.goto('/settings/appearance');
  await page.locator('[data-appearance-pictures] [data-section-toggle]').click();
  await page.locator('[data-picture-side]').getByRole('button', { name: 'Left' }).or(page.locator('[data-picture-side]').getByRole('radio', { name: 'Left' })).click();

  let load = (): void => undefined;
  const held = new Promise<void>((resolve) => (load = resolve));
  await page.route('**/images/*/bytes*', async (route) => {
    await held;
    await route.continue();
  });
  await openChat(page, 'c1');
  const reply = page.locator('[data-row-id="r6"]');
  const picture = reply.locator('[data-turn-images] article:not([inert] *) [data-image-tile]');
  await expect(picture).toBeVisible();
  const box = async () => (await reply.boundingBox())!;
  await expect.poll(async () => (await picture.boundingBox())!.width).toBeGreaterThan(150);
  const before = (await box()).height;
  load();
  await expect(picture.locator('img')).not.toHaveClass(/opacity-0/);
  expect((await box()).height).toBe(before);

  // The text is beside the picture, and the picture takes the clicks.
  const text = (await reply.locator('.comark-content p').first().evaluate((el) => {
    const range = document.createRange();
    range.selectNodeContents(el);
    return range.getClientRects()[0]!.left;
  }));
  const frame = (await picture.boundingBox())!;
  expect(text).toBeGreaterThan(frame.x + frame.width);
  await reply.getByRole('button', { name: 'Next picture' }).click();
  await expect(picture).toHaveAttribute('data-image-tile', 'pic-wide');
  await picture.getByRole('button', { name: /^Open in lightbox/ }).click();
  await expect(page.locator('[data-media-lightbox]')).toBeVisible();
  await page.keyboard.press('Escape');

  // With the picture on the right, the arrow of the text stands between the two.
  await page.evaluate(async () => {
    const stores = await import('/src/stores/index.ts' as string);
    await stores.useUiStateStore().patchValue('ui.prefs', 'appearance', 'ui', { pictureSide: 'right' });
  });
  const arrow = reply.getByRole('button', { name: /^Write another version/ });
  await expect.poll(async () => (await arrow.boundingBox())!.x + 16 < (await picture.boundingBox())!.x).toBe(true);

  // The arrow after the last version makes another, and the reply keeps its text.
  const words = await reply.locator('.comark-content').innerText();
  await reply.getByRole('tab', { name: 'Picture 4 of 4' }).click();
  await reply.getByRole('button', { name: /^Make another version of this picture/ }).click();
  await expect(reply.getByRole('tab', { name: 'Picture 5 of 5' })).toHaveAttribute('aria-selected', 'true');
  expect(await reply.locator('.comark-content').innerText()).toBe(words);

  // Under the text as many stand side by side as fit, each with its own actions.
  await page.evaluate(async () => {
    const stores = await import('/src/stores/index.ts' as string);
    await stores.useUiStateStore().patchValue('ui.prefs', 'appearance', 'ui', { pictureSide: 'under', pictureSize: 12 });
  });
  const section = page.locator('[data-turn-ordinal="2"] [data-turn-images]');
  const seen = section.locator('article:not([inert] *)');
  await expect(section.locator('[data-slot="dot"]')).toHaveCount(2);
  await section.getByRole('button', { name: 'Next pictures' }).click();
  await expect(seen).toHaveCount(2);
  await section.getByRole('button', { name: 'Previous pictures' }).click();
  await expect(seen).toHaveCount(3);
  const tops = await seen.evaluateAll((all) => all.map((el) => el.getBoundingClientRect().top));
  expect(new Set(tops).size).toBe(1);
  await seen.nth(1).getByRole('button', { name: 'Regenerate with changes' }).click();
  await expect(page.locator('[data-inspector-regenerate-prompt] textarea, textarea[data-inspector-regenerate-prompt]')).toHaveValue(
    (await seen.nth(1).getAttribute('aria-label'))!.replace(/^Image Ready: /, '').replace(/, version .*$/, ''),
  );
});

test('a new profile is guided through persona, connection and starter cards, once', async ({ page, request }) => {
  await resetMock(request, { fresh: true });
  await login(page);
  const guide = page.locator('[data-starter]');
  const submit = page.locator('[data-starter-submit]');
  await expect(guide).toBeVisible();
  await expect(submit).toBeDisabled();

  // The persona; what was typed is still there after Back.
  await guide.locator('[data-starter-persona-name]').fill('Mira');
  await guide.getByRole('textbox', { name: 'Description' }).fill('A sailor.');
  await submit.click();
  await expect(guide.locator('[data-starter-connection]')).toBeVisible();
  await page.locator('[data-starter-back]').click();
  await expect(guide.locator('[data-starter-persona-name]')).toHaveValue('Mira');
  await submit.click();

  // Key, model list, test. Its name, key and the default come by themselves.
  await guide.locator('[data-api-provider]').click();
  await page.getByRole('option', { name: 'OpenAI', exact: true }).click();
  await guide.locator('[data-starter-key]').fill('mock-key');
  await submit.click();
  await expect(submit).toHaveText('Save and test');

  // Put off here, the next start goes on with the connection, key included.
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click();
  await expect(guide).toHaveCount(0);
  await page.reload();
  await expect(guide.locator('[data-starter-connection]')).toBeVisible();
  await expect(guide.locator('[data-api-provider]')).toContainText('OpenAI');
  await guide.locator('input[data-connection-model], [data-connection-model] input').click();
  await page.getByRole('option').first().click();
  await submit.click();
  await expect(guide.locator('[data-starter-library]')).toBeVisible();

  // Another window goes on at what is open too, and closes with this one.
  const other = await page.context().newPage();
  await other.goto('/library/universes');
  await expect(other.locator('[data-starter-library]')).toBeVisible();
  await guide.getByRole('radio', { name: /^Choose/ }).click();
  await guide.locator('[data-templates-all="characters"]').click();
  await guide.locator('[data-templates-all="universes"]').click();
  await expect(submit).toBeDisabled();
  await guide.getByRole('checkbox', { name: 'Tavern' }).click();
  await submit.click();
  await expect(guide).toHaveCount(0);
  await expect(other.locator('[data-starter]')).toHaveCount(0);
  const rows = other.locator('[data-library-row-label]');
  await expect(rows.getByText('Tavern', { exact: true })).toBeVisible();
  await expect(rows.getByText('Mystery', { exact: true })).toHaveCount(0);

  await page.reload();
  await expect(page.locator('[data-chats-body]')).toBeVisible();
  await expect(guide).toHaveCount(0);
  // New chats start with the persona and the connection made here.
  const config = await page.evaluate(async () => (await fetch('/profile/config')).json());
  expect(config.values.party.user_character_id).toMatch(/^ch/);
  expect(config.values.chat.connection_id).toMatch(/^conn/);
});

test('a scrollbar stays in view, shows the place and moves by mouse', async ({ page }) => {
  await login(page);
  await page.goto('/settings/scroll');
  const body = page.locator('[data-profile-body]');
  await expect(body.locator('[data-form-section="Turn grouping"]')).toHaveAttribute('data-open', 'true');
  const state = () =>
    body.evaluate((el) => {
      const style = getComputedStyle(el);
      return { bar: parseFloat(style.borderRightWidth), at: parseFloat(style.backgroundPositionY), top: el.scrollTop, end: el.scrollHeight - el.clientHeight };
    });
  await expect.poll(async () => (await state()).bar).toBeGreaterThan(8);
  expect((await state()).at).toBe(0);

  const box = (await body.boundingBox())!;
  const x = box.x + box.width - 6;
  await page.mouse.move(x, box.y + 10);
  await page.mouse.down();
  await page.mouse.move(x - 80, box.y + 10 + box.height * 0.4, { steps: 4 });
  // Half of the way the thumb can go, four fifths of the bar.
  await expect.poll(async () => { const now = await state(); return Math.abs(now.top / now.end - 0.5); }).toBeLessThan(0.1);
  await page.mouse.up();
  await page.mouse.move(x, box.y + 20);
  const { top } = await state();
  await page.mouse.move(x, box.y + 60);
  expect((await state()).top).toBe(top);

  // A press beside the thumb goes there.
  await page.mouse.click(x, box.y + box.height - 4);
  await expect.poll(async () => { const now = await state(); return now.end - now.top; }).toBeLessThan(2);
  await expect.poll(async () => (await state()).at).toBeGreaterThan(98);

  // With nothing to scroll there is no bar.
  await page.setViewportSize({ width: 2500, height: 1600 });
  await expect.poll(async () => (await state()).bar).toBe(0);
});

test('the scrollbar of a chat between two panels scrolls, and the width handle beside it still works', async ({ page }) => {
  await login(page);
  await page.setViewportSize({ width: 1440, height: 480 });
  await openChat(page, 'c1');
  await openPanelTab(page, 'left', 'chat.search', 'Search');
  const scroller = page.getByRole('log', { name: 'Chat history' });
  await expect.poll(() => scroller.evaluate((el) => el.scrollHeight - el.clientHeight)).toBeGreaterThan(100);
  const box = (await scroller.boundingBox())!;
  const handle = (await page.locator('[data-reading-width-handle="right"]').boundingBox())!;
  // This width leaves no room beside the messages, or the check would show nothing.
  expect(box.width).toBeLessThan(800);
  expect(handle.x + handle.width).toBeLessThanOrEqual(box.x + box.width - 14);

  // The menu that opened the panel lets nothing behind it be pressed until it is gone.
  await expect.poll(() => page.evaluate(() => getComputedStyle(document.body).pointerEvents)).not.toBe('none');

  const width = () => page.evaluate(() => localStorage.getItem('chronicles-reading-width'));
  const before = await width();
  const top = () => scroller.evaluate((el) => el.scrollTop);
  for (const inset of [2, 7, 13]) {
    const x = box.x + box.width - inset;
    await page.mouse.click(x, box.y + 4);
    await expect.poll(top).toBeLessThan(2);
    await page.mouse.move(x, box.y + 10);
    await page.mouse.down();
    await page.mouse.move(x - 30, box.y + box.height / 2, { steps: 4 });
    await expect.poll(top).toBeGreaterThan(50);
    await page.mouse.up();
  }
  expect(await width()).toBe(before);

  const y = box.y + box.height / 2;
  await page.mouse.move(handle.x + handle.width / 2, y);
  await page.mouse.down();
  await page.mouse.move(handle.x - 60, y, { steps: 4 });
  await page.mouse.up();
  expect(await width()).not.toBe(before);
});

test('beside the messages the swipe arrow, the width handle and the scrollbar each have their own room', async ({ page }) => {
  await login(page);
  for (const [width, reading] of [[1440, 'full'], [1000, 'full'], [1920, 'narrow'], [1920, 'default'], [768, 'full']] as const) {
    await page.setViewportSize({ width, height: 480 });
    await page.evaluate((value) => localStorage.setItem('chronicles-reading-width', JSON.stringify({ width: value })), reading);
    await openChat(page, 'c1');
    await expect(page.locator('[data-swipe-count]').first()).toBeAttached();
    await expect(async () => {
      const at = await page.evaluate(() => {
        const box = (sel: string) => document.querySelector(sel)!.getBoundingClientRect();
        const list = box('[data-chat-timeline-list]');
        const scroller = document.querySelector<HTMLElement>('[data-chat-timeline-scroller]')!;
        const count = document.createRange();
        count.selectNodeContents(document.querySelector('[data-swipe-count] [aria-hidden]')!);
        return {
          text: list.right,
          textLeft: list.left,
          count: count.getBoundingClientRect().right,
          left: box('[data-reading-width-handle="left"]'),
          right: box('[data-reading-width-handle="right"]'),
          arrow: Math.max(...[...document.querySelectorAll('[data-swipe-pages] button')].map((el) => el.getBoundingClientRect().right)),
          bar: scroller.getBoundingClientRect().left + scroller.clientWidth,
          edge: scroller.getBoundingClientRect().left,
          composer: box('[data-chat-composer]'),
        };
      });
      const where = `${reading} at ${width} px`;
      expect(Math.abs(at.composer.left - at.textLeft), where).toBeLessThan(1);
      expect(Math.abs(at.composer.right - at.text), where).toBeLessThan(1);
      expect(at.arrow, where).toBeGreaterThan(at.text);
      expect(at.right.left, where).toBeGreaterThanOrEqual(at.arrow);
      expect(at.right.left, where).toBeGreaterThanOrEqual(at.count);
      expect(at.right.right, where).toBeLessThanOrEqual(at.bar + 0.5);
      expect(at.left.right, where).toBeLessThanOrEqual(at.textLeft - 16);
      expect(at.left.left, where).toBeGreaterThanOrEqual(at.edge - 0.5);
    }).toPass({ timeout: 5000 });
  }
});

test('leaving Chat settings while a slow save runs waits for it, and only that chat changes', async ({ page, request }) => {
  await login(page);
  await openChat(page, 'c1');
  const turns = page.locator('[data-setting-input="history.main_turns"]');
  const pane = await openChatSettings(page);
  await pane.locator('[data-chat-settings-name]').fill('Slowly saved');
  await pane.getByRole('tab', { name: 'History' }).click();
  await holdSaves(request);
  await turns.fill('7');
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-draft-guard-mode]')).toHaveAttribute('data-draft-guard-mode', 'saving');
  await expect(page.getByRole('button', { name: /Discard/ })).toHaveCount(0);
  await expect(pane).toHaveCount(1);
  await releaseSaves(request);
  await expect(pane).toHaveCount(0);

  await openChat(page, 'c2');
  await openChatSettings(page);
  await pane.getByRole('tab', { name: 'History' }).click();
  await expect(turns).not.toHaveValue('7');
  await page.keyboard.press('Escape');
  await openChat(page, 'c1');
  await expect(page.locator('[data-chat-name]')).toHaveText('Slowly saved');
  await openChatSettings(page);
  await pane.getByRole('tab', { name: 'History' }).click();
  await expect(turns).toHaveValue('7');
});

test('promptbook entries of a chat are added and taken out in Chat settings and switched in the panel', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await login(page);
  await openChat(page, 'c1');
  await openChatSettings(page);
  const pane = page.locator('[data-chat-page-pane]');
  // A name just typed and a switch that saves at once do not get in each other's way.
  await pane.locator('[data-chat-settings-name]').fill('Prompt trial');
  await pane.getByRole('tab', { name: 'Prompts' }).click();
  const list = pane.locator('[data-chat-promptbook]');
  const rows = list.locator('[data-prompt-row]');
  await expect(list.locator('[data-prompts-add]')).toBeEnabled();
  const before = await rows.count();
  await list.locator('[data-prompts-add]').click();
  const option = page.getByRole('option').first();
  const label = (await option.innerText()).trim();
  await option.click();
  await expect(rows).toHaveCount(before + 1);
  await expect(page.getByRole('listbox')).toHaveCount(1);
  await expect(rows.last()).toContainText(label);
  await expect(page.locator('[data-chat-name]')).toHaveText('Prompt trial');
  // The first Escape closes the menu, which stays open to add more.
  await page.keyboard.press('Escape');
  await expect(page.getByRole('listbox')).toHaveCount(0);
  await expect(pane).toHaveCount(1);
  await page.keyboard.press('Escape');
  await expect(pane).toHaveCount(0);

  await openPanelTab(page, 'right', 'chat.prompts', 'Prompts');
  const row = page.locator('[data-prompts-panel] [data-prompt-row]', { hasText: label });
  await row.locator('[data-reading-switch]').click();
  await expect(row.locator('[data-reading-switch]')).toHaveAttribute('aria-checked', 'false');
  await page.locator('[data-prompts-panel] [data-prompts-settings]').click();
  await expect(rows.last()).toContainText('Changed');
  await list.locator('[data-prompt-remove]').last().click();
  await expect(rows).toHaveCount(before);
});

test('the tag menu counts records and shows grouped tags under one name', async ({ page }) => {
  await login(page);
  await page.goto('/library/universes');
  const option = (name: string) => page.getByRole('option').filter({ hasText: name });
  const dialog = page.locator('[data-tag-menu-dialog]');
  const rows = page.locator('[data-list-pane-rows]').first();
  await page.locator('[data-tag-filter]').click();
  await expect(option('fantasy').locator('[data-tag-filter-count]')).toHaveText('1');
  await page.locator('[data-tag-filter-choose]').click();
  await dialog.locator('[data-tag-group-new]').click();
  await dialog.locator('[data-tag-group-tags]').click();
  await option('fantasy').click();
  await option('sci-fi').click();
  await page.keyboard.press('Escape');
  await dialog.locator('[data-tag-group-name]').fill('Genre');
  await dialog.locator('[data-tag-group-save]').click();
  await expect(dialog.locator('[data-tag-group-members]')).toContainText('sci-fi');
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);

  // It is kept, found by one of its tags, and lists what carries any of them.
  await page.reload();
  await page.locator('[data-tag-filter]').click();
  await page.getByPlaceholder(/^Search \d+ tags$/).fill('sci-fi');
  await expect(page.getByRole('option')).toHaveCount(1);
  await expect(option('Genre').locator('[data-tag-filter-count]')).toHaveText('2');
  await option('Genre').click();
  await page.locator('[data-tag-filter-done]').click();
  await expect(page.locator('[data-tag-filter-label]')).toHaveText('Genre');
  await expect(rows.locator('[data-list-pane-row]')).toHaveCount(2);

  // Undone, nothing is filtered by it any more.
  await page.locator('[data-tag-filter]').click();
  await page.locator('[data-tag-filter-choose]').click();
  await dialog.locator('[data-tag-group-undo]').click();
  await expect(dialog.locator('[data-tag-menu-tag="fantasy"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-tag-filter-label]')).toHaveText('Tags');
});

test('every link of the guide leads to its place in the app', async ({ page }) => {
  test.slow(); // one after the other, and there are more with every topic
  const folder = 'src/guide/en';
  const links = new Map<string, [topic: string, part: string | undefined]>();
  for (const file of readdirSync(folder).filter((name) => name.endsWith('.md'))) {
    for (const [index, text] of readFileSync(`${folder}/${file}`, 'utf8').split(/^## /m).entries()) {
      const part = index > 0 ? slug(text.split('\n')[0]!) : undefined;
      for (const [, href] of text.matchAll(/\]\((app:[^)]+)\)/g)) links.set(href!, [file.replace('.md', ''), part]);
    }
  }
  expect(links.size).toBeGreaterThan(20);

  // From one place to the next without loading the page again; what opens a dialog comes last.
  await login(page);
  await openChat(page, 'c1');
  const inOrder = [...links].sort(([a], [b]) => Number(a.startsWith('app:do/')) - Number(b.startsWith('app:do/')));
  for (const [href, [topic, part]] of inOrder) {
    await test.step(href, async () => {
      await page.evaluate(
        async ([file, id, at]) => ((await import(/* @vite-ignore */ file!)) as typeof import('../src/guide/state')).openGuide(id, at),
        ['/src/guide/state.ts', topic, part] as const,
      );
      await page.locator(`[data-guide-jump][data-href="${href}"]:visible`).first().click();
      await expect(page.locator('[data-guide]')).toHaveCount(0);

      const jump = parseGuideLink(href);
      if (jump?.kind !== 'jump') throw new Error(`${href} is no link to a place`);
      const { jump: to } = jump;
      if (to.kind === 'do') {
        await expect(page.locator('[data-starter], [data-new-chat-form]')).toBeVisible();
        await page.keyboard.press('Escape');
        await expect(page.locator('[data-starter], [data-new-chat-form]')).toHaveCount(0);
        return;
      }
      let section = to.kind === 'panel' ? to.section : undefined;
      if (to.kind === 'panel') {
        await expect(page.locator(`[data-panel-tab-id="${to.surface}"] button[aria-pressed="true"]`)).toBeVisible();
      } else {
        const address = new URL(to.kind === 'page' ? to.path : `/chat/c1/${to.page}`, 'http://app');
        await expect(page).toHaveURL((url) => url.pathname === address.pathname);
        section = address.searchParams.get('section') ?? undefined;
        const tab = address.searchParams.get('tab');
        if (tab) await expect(page.getByRole('tab', { selected: true }).filter({ hasText: new RegExp(tab, 'i') })).toBeVisible();
      }
      if (section) {
        const card = page.locator('[data-form-section]').filter({ has: page.getByRole('heading', { name: section }) });
        const named = page.locator(`[data-form-section="${section}"]`).or(card).first();
        await expect(named).toHaveAttribute('data-open', 'true');
        await expect(named).toBeInViewport();
      }
    });
  }
});

test('the guide: search, a term in place, beside the chat, and an unsaved form is kept', async ({ page }) => {
  await login(page);
  await page.locator('[data-profile-trigger]').click();
  await page.getByRole('menuitem', { name: 'Help / Guide' }).click();
  const guide = page.locator('[data-guide]');
  await guide.locator('[data-guide-search]').fill('cooldown');
  await guide.locator('[data-guide-hit]').first().click();
  await expect(guide.locator('[data-guide-part][data-open="true"]')).toBeVisible();
  await guide.locator('[data-guide-term]:visible').first().click();
  await expect(page.locator('[data-guide-term-text]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-guide-term-text]')).toHaveCount(0);
  await expect(guide).toBeVisible();

  await openChat(page, 'c1');
  await page.evaluate(() => import('/src/guide/state.ts' as string).then((state) => state.openGuide('party')));
  await page.locator('[data-guide-beside]').click();
  await expect(page.locator('[data-panel-side] [data-guide-article="party"]')).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // A page with something unsaved asks before a link of the guide leaves it.
  await page.goto('/library/characters/ch1');
  const name = page.getByRole('textbox', { name: /^Name/ }).first();
  await name.fill('Changed and not saved');
  await page.evaluate(() => import('/src/guide/state.ts' as string).then((state) => state.openGuide('backup')));
  await page.locator('[data-guide-jump][data-href="app:/server/backup"]:visible').first().click();
  await expect(page).toHaveURL(/\/library\/characters\/ch1$/);
  await expect(page.getByRole('dialog').filter({ hasText: /unsaved/i })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-guide-article="backup"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(name).toHaveValue('Changed and not saved');
});

test('a look is saved, switched and read from a file that shows its CSS first', async ({ page }) => {
  await login(page);
  await page.goto('/settings/appearance');
  const section = page.locator('[data-saved-looks]');
  await section.locator('[data-section-toggle]').click();
  await expect(section.getByText('In use')).toHaveCount(1);
  const html = page.locator('html');
  const saved = (name: string) => section.locator(`[data-saved-look="${name}"]`);

  // From a file: named, its rules shown, and nothing of it applied yet.
  const chooser = page.waitForEvent('filechooser');
  await section.locator('[data-look-import]').click();
  const css = 'body { letter-spacing: 1px; } /* https://fonts.example.com */';
  const item = { name: 'Night', theme: 'dark', look: 'dusk', appearance: { chatSize: 20 }, customCss: css };
  const file = { format: 'chronicles-decree', version: 1, kind: 'look', items: [item] };
  await (await chooser).setFiles({ name: 'night.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) });
  const arrived = page.getByRole('dialog');
  await expect(arrived.locator('[data-look-css]')).toHaveValue(css);
  await expect(arrived.locator('[data-look-css-warning]')).toContainText('fonts.example.com');
  await expect(saved('Night')).toHaveCount(0);
  await expect(html).not.toHaveAttribute('data-look', 'dusk');
  await arrived.locator('[data-look-keep-use]').click();
  await expect(html).toHaveAttribute('data-look', 'dusk');
  await expect(html).toHaveClass(/dark/);
  await expect(page.locator('body')).toHaveCSS('letter-spacing', '1px');
  await expect(saved('Night').getByText('In use')).toBeVisible();

  // Changed since: leaving it asks first, and a name keeps it.
  await page.locator('[data-density]').getByText('Compact').click();
  await expect(section.getByText('In use')).toHaveCount(0);
  await section.locator('[data-look-original]').click();
  await expect(page.getByRole('dialog')).toContainText('not saved');
  await page.locator('[data-confirm-dialog-cancel]').click();
  await section.locator('[data-look-name]').fill('Night, compact');
  await section.locator('[data-look-save]').click();
  await expect(saved('Night, compact').getByText('In use')).toBeVisible();
  await section.locator('[data-look-original]').click();
  await expect(html).toHaveAttribute('data-look', 'paper');
  await expect(page.locator('body')).toHaveCSS('letter-spacing', 'normal');

  // Kept across a reload; deleting one leaves the other.
  await page.reload();
  await saved('Night').locator('[data-look-delete]').click();
  await page.locator('[data-confirm-dialog-confirm]').click();
  await expect(saved('Night')).toHaveCount(0);
  await saved('Night, compact').locator('[data-look-use]').click();
  await expect(html).toHaveAttribute('data-look', 'dusk');
});

test('music of a chat is picked by mood and pauses, and a track of the user can be renamed', async ({ page }) => {
  await login(page);
  await openChat(page, 'c1');
  await page.locator('[data-composer-overflow]').click();
  await page.getByRole('menuitem', { name: 'Music', exact: true }).click();
  await page.locator('[data-music-mood="calm"]').click();
  await expect(page.locator('[data-music-track]')).toHaveText('Hearth and rain');
  await expect(page.locator('[data-music-line]')).toHaveText('calm');
  await page.locator('[data-music-toggle]').click();
  await expect(page.locator('[data-music-line]')).toHaveText('Paused');

  await page.goto('/library/music');
  await page.locator('[data-track-edit="tr3"]').click();
  // Typed, because Firefox reports no change after fill().
  await page.locator('[data-track-name]').selectText();
  await page.keyboard.type('River at night');
  await page.keyboard.press('Tab');
  await expect(page.locator('[data-track="tr3"]')).toContainText('River at night');
});

test('tracks are made from prompts, and one made for a chat is kept', async ({ page }) => {
  await login(page);
  await page.goto('/library/music');
  await page.locator('[data-track-make]').click();
  await expect(page.locator('[data-make-tracks-no-connection]')).toBeVisible();
  await page.keyboard.press('Escape');

  const connection = await page.evaluate(async () => {
    const token = decodeURIComponent(document.cookie.match(/csrf[^=]*=([^;]+)/)?.[1] ?? '');
    const headers = { 'Content-Type': 'application/json', 'X-CSRF-Token': token };
    const made = await fetch('/connections', {
      method: 'POST',
      headers,
      body: JSON.stringify({
        name: 'Band', type: 'music', api_id: 'api1', model: 'mock-music', tokenizer: '', options: {},
        extra_headers: {}, provider_config: {}, context_size: 8192, max_concurrency: 0,
      }),
    });
    const id = (await made.json()).connection.id as string;
    const { settings } = await (await fetch('/chats/c1/settings')).json();
    const saved = await fetch('/chats/c1/settings', {
      method: 'PATCH',
      headers,
      body: JSON.stringify({ expected_revision: settings.revision, patch: { 'music.mode': 'create', 'music.connection_id': id } }),
    });
    return saved.ok;
  });
  expect(connection).toBe(true);

  await page.reload();
  await page.locator('[data-track-make]').click();
  await page.locator('[data-make-words] textarea, textarea[data-make-words]').first().fill('lute and flute');
  await page.locator('[data-make-write]').click();
  await expect(page.locator('[data-track-prompt="0"]')).toBeVisible();
  await page.locator('[data-make-send]').click();
  await expect(page.locator('[data-made-track="done"]').first()).toBeVisible();
  await page.locator('[data-made-keep]').first().click();
  await page.keyboard.press('Escape');
  await expect(page.locator('[data-track]').filter({ hasText: 'Mock track 1' })).toBeVisible();

  await openChat(page, 'c1');
  await page.locator('[data-composer-music]').click();
  await page.locator('[data-music-make-wanted]').click();
  await page.locator('[data-music-mood="triumphant"]').click();
  await page.locator('[data-music-keep]').click();
  await page.locator('[data-music-keep-save]').click();
  await expect(page.locator('[data-music-made]')).toHaveCount(0);
  await expect(page.locator('[data-music-line]')).toHaveText('triumphant');
});
