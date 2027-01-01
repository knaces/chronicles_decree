import { cpSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { saidByBrowser, stubBrowserVoices } from './browser-speech-stub';
import { chromium, expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import {
  apiExpect,
  apiOk,
  browserApi,
  clickStop,
  countLoads,
  createSmokeChat,
  expectCommittedRowText,
  expectLivePartial,
  getChatRows,
  getChatState,
  gotoChat,
  installInterfaceCopy,
  inSyncWorkers,
  loginViaUI,
  normalizeText,
  openChatFromList,
  openDeleteChatDialog,
  readJobEventFrames,
  replaceableTheme,
  seedStubWorld,
  sendChatMessage,
  setupAccountViaApi,
  setVisible,
  setupFirstAccountViaUI,
  SMOKE_NEW_PASSWORD,
  SMOKE_PASSWORD,
  SMOKE_USERNAME,
  snapshotFromFrames,
  STUB_MODEL,
  waitForActiveJob,
  waitForJobState,
  waitForRows,
  watchForBootScreens,
  withRealEnvironment,
} from './real-smoke-helpers';
import { openChatSettings, openPanelTab, popOutPanelTab } from './smoke-helpers';
import type { ChatRow, ChatStateResponse, ChatSummary, JobResponse } from './real-smoke-helpers';

// Real-server smoke gate: runs the production UI build
// against the built Go server with a fresh temp data dir per test and a local
// scripted OpenAI-compatible stub provider. Launch via `npm run smoke:real`
// from ui/nuxtui; not part of `npm run verify`. Predicate waits only, no fixed
// sleeps.

test('first-run setup, stub connection, new chat send streams and commits', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupFirstAccountViaUI(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue({
      paceMs: 10,
      steps: [
        { kind: 'text', text: 'Hello ' },
        { kind: 'text', text: 'from ' },
        { kind: 'text', text: 'the ' },
        { kind: 'text', text: 'smoke ' },
        { kind: 'text', text: 'stub.' },
        { kind: 'done' },
      ],
    });

    await openChatFromList(page, origin, world.chatId, 'Smoke Chat');
    await sendChatMessage(page, 'Hello real server');

    const rows: ChatRow[] = await waitForRows(page, world.chatId, 2);
    expect(rows[0]).toMatchObject({ role: 'user', text: 'Hello real server' });
    expect(rows[1]).toMatchObject({ role: 'assistant', text: 'Hello from the smoke stub.' });
    expect(rows[1].meta?.phase).toBe('reply');
    expect(rows[1].meta?.job_id).toBeTruthy();

    await expect(page.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    await expectCommittedRowText(page, rows[0].id, 'Hello real server');
    await expectCommittedRowText(page, rows[1].id, 'Hello from the smoke stub.');
    await expect(page.locator('[data-composer-primary]')).toHaveText('Send');

    expect(stub.requests).toHaveLength(1);
    const request = stub.requests[0];
    expect(request.body?.model).toBe(STUB_MODEL);
    expect(request.body?.stream).toBe(true);
    expect(request.headers.authorization).toBe('Bearer sk-prov');
    expect(JSON.stringify(request.body?.messages ?? [])).toContain('Hello real server');
  });
});

test('held stream Stop keeps written text without marker; reload resumes committed row', async ({
  page,
}) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue({
      paceMs: 5,
      steps: [
        { kind: 'text', text: 'Partial reply ' },
        { kind: 'text', text: 'kept' },
        { kind: 'hold' },
        { kind: 'done' },
      ],
    });

    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'Stop me');
    const job: JobResponse = await waitForActiveJob(page, world.chatId);
    await expectLivePartial(page, 'Partial reply kept');

    await clickStop(page);
    const cancelled: JobResponse = await waitForJobState(page, job.id, 'cancelled');
    expect(cancelled.state).toBe('cancelled');

    await expect(page.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    const log = page.getByRole('log', { name: 'Chat history' });
    await expect(log).not.toHaveAttribute('aria-busy');
    await expect(page.locator('[data-composer-primary]')).toHaveText('Send');

    const rows: ChatRow[] = await waitForRows(page, world.chatId, 2);
    expect(rows[0]).toMatchObject({ role: 'user', text: 'Stop me' });
    expect(rows[1]).toMatchObject({ role: 'assistant', text: 'Partial reply kept' });
    await expectCommittedRowText(page, rows[0].id, 'Stop me');
    await expectCommittedRowText(page, rows[1].id, 'Partial reply kept');

    const stoppedText = normalizeText(
      await page.locator(`[data-row-id="${rows[1].id}"] [data-markdown-prose]`).first().innerText(),
    );
    expect(stoppedText).toBe('Partial reply kept');
    expect(stoppedText.toLowerCase()).not.toContain('stop');
    expect(stoppedText.toLowerCase()).not.toContain('cancel');
    await expect.poll(() => stub.requests[0]?.aborted ?? false, { timeout: 10_000 }).toBe(true);

    // Reload resumes from canonical rows with no live generation/provisional.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('log', { name: 'Chat history' })).toBeVisible();
    await expect(page.getByRole('textbox', { name: 'Message text' })).toBeVisible();
    await expect(page.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    await expectCommittedRowText(page, rows[0].id, 'Stop me');
    await expectCommittedRowText(page, rows[1].id, 'Partial reply kept');

    const state: ChatStateResponse = await getChatState(page, world.chatId);
    expect(state.rows.map((row) => row.text)).toEqual(['Stop me', 'Partial reply kept']);
    expect(state.jobs).toHaveLength(0);
    expect(state.actions).toHaveLength(0);
  });
});

test('pre-delta 429 throttle retries and response-regex retract reparses', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue(
      {
        steps: [
          {
            kind: 'http',
            status: 429,
            headers: { 'Retry-After': '0' },
            body: { error: { message: 'slow down', type: 'rate_limit_error' } },
          },
        ],
      },
      {
        paceMs: 5,
        steps: [
          { kind: 'text', text: 'Hello <preplan' },
          { kind: 'text', text: '>go</preplan>Visible reply' },
          { kind: 'done' },
        ],
      },
    );

    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'Retry and retract');

    const rows: ChatRow[] = await waitForRows(page, world.chatId, 2);
    expect(rows[0]).toMatchObject({ role: 'user', text: 'Retry and retract' });
    expect(rows[1]).toMatchObject({ role: 'assistant', text: 'Hello Visible reply' });
    await expectCommittedRowText(page, rows[1].id, 'Hello Visible reply');
    const assistantText = normalizeText(
      await page.locator(`[data-row-id="${rows[1].id}"] [data-markdown-prose]`).first().innerText(),
    );
    expect(assistantText).toBe('Hello Visible reply');
    expect(assistantText).not.toContain('preplan');
    await expect(page.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    await expect(page.locator('[data-composer-primary]')).toHaveText('Send');

    await expect.poll(() => stub.requests.length, { timeout: 15_000 }).toBe(2);
    expect(stub.requests[0].httpStatus).toBe(429);
    expect(stub.requests[1].completed).toBe(true);
    expect(stub.requests[1].httpStatus).toBeUndefined();
  });
});

test('provider error text is shown; scenario switch previews and appends its greeting', async ({
  page,
}) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue(
      { steps: [{ kind: 'text', text: 'First reply.' }, { kind: 'done' }] },
      {
        steps: [
          {
            kind: 'http',
            status: 400,
            body: { error: { message: 'top_k is not supported (key sk-prov)', type: 'invalid_request_error' } },
          },
        ],
      },
    );

    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'Hello');
    await waitForRows(page, world.chatId, 2);
    await sendChatMessage(page, 'Hello again');
    const failure = page.locator('.turn-errors').getByRole('alert').first();
    await expect(failure).toContainText('Message not sent');
    await expect(failure).toContainText('top_k is not supported (key [redacted])');
    await expect(page.getByRole('textbox', { name: 'Message text' })).toHaveValue('Hello again');

    await page.locator('[data-chat-menu-trigger]').click();
    await page.getByRole('menuitem', { name: 'Change scenario' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change scenario' });
    await dialog.locator('[data-chat-scenario-select]').click();
    await page.getByRole('option', { name: 'Harbor' }).click();
    await expect(dialog.locator('[data-chat-scenario-effect]')).toContainText('added at the end');
    await expect(dialog.locator('[data-greeting-text]')).toHaveText('Gulls wake the pier.');
    await dialog.locator('[data-chat-scenario-apply]').click();
    await expect(dialog).toHaveCount(0);

    const rows: ChatRow[] = await waitForRows(page, world.chatId, 3);
    expect(rows[2]).toMatchObject({ role: 'assistant', text: 'Gulls wake the pier.' });
    await expectCommittedRowText(page, rows[2].id, 'Gulls wake the pier.');
  });
});

test('stage-terminal without commit omits provisional on terminal resume', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue({
      paceMs: 5,
      steps: [
        { kind: 'text', text: '<preplan' },
        { kind: 'text', text: '>internal note</preplan>' },
        { kind: 'hold' },
        { kind: 'error', message: 'stub fault after delta', type: 'server_error' },
      ],
    });

    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'Fail after hidden output');
    const job: JobResponse = await waitForActiveJob(page, world.chatId);
    stub.releaseAll();

    const failed: JobResponse = await waitForJobState(page, job.id, 'error');
    expect(failed.state).toBe('error');

    const state: ChatStateResponse = await getChatState(page, world.chatId);
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({ role: 'user', text: 'Fail after hidden output' });
    expect(state.rows.some((row) => row.role === 'assistant')).toBe(false);
    expect(state.jobs).toHaveLength(0);

    await expect(page.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    await expect(
      page.locator('[data-chat-timeline-scroller]').getByText('Generation failed', { exact: true }).first(),
    ).toBeVisible();
    await expectCommittedRowText(page, state.rows[0].id, 'Fail after hidden output');

    const frames = await readJobEventFrames(page, job.id);
    const snapshot = snapshotFromFrames(frames);
    expect(snapshot.state).toBe('error');
    expect('provisional' in snapshot).toBe(false);
    expect('reasoning' in snapshot).toBe(false);
    const stages = snapshot.stages as Array<{ stage?: string; state?: string }> | undefined;
    expect(Array.isArray(stages)).toBe(true);
    expect(stages?.some((stage) => stage.stage === 'main' && stage.state === 'error')).toBe(true);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('log', { name: 'Chat history' })).toBeVisible();
    await expect(page.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    await expectCommittedRowText(page, state.rows[0].id, 'Fail after hidden output');
    await expect(page.locator('[data-row-id][data-role="assistant"]')).toHaveCount(0);
    expect(stub.requests).toHaveLength(1);
  });
});

test('reasoning streams live precollapsed, clears at commit, never persists', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue({
      paceMs: 5,
      steps: [
        { kind: 'reasoning', text: 'Consider ' },
        { kind: 'reasoning', text: 'the smoke.' },
        { kind: 'hold' },
        { kind: 'text', text: 'Final answer ' },
        { kind: 'text', text: 'from stub.' },
        { kind: 'done' },
      ],
    });

    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'Think it through');
    const job: JobResponse = await waitForActiveJob(page, world.chatId);

    const reasoning = page.locator(
      '[role="group"][aria-label="Live generation"] [data-stage-id] [data-reasoning-state]',
    );
    await expect(reasoning).toBeVisible();
    const root = reasoning.locator('[data-slot="root"]').first();
    await expect(root).toHaveAttribute('data-state', 'closed');
    const trigger = reasoning.locator('button[data-slot="trigger"]').first();
    await expect(trigger).toHaveAttribute('aria-expanded', 'false');
    await expect(trigger).toContainText('Thinking');
    const content = reasoning.locator('[data-slot="content"]').first();
    await expect
      .poll(async () => content.evaluate((element) => element.hasAttribute('hidden')))
      .toBe(true);
    const body = reasoning.locator('[data-slot="body"]').first();
    await expect
      .poll(async () => normalizeText((await body.textContent()) ?? ''), { timeout: 10_000 })
      .toBe('Consider the smoke.');
    await expect
      .poll(async () => (await getChatState(page, world.chatId)).rows.length)
      .toBe(1);

    stub.releaseAll();
    const done: JobResponse = await waitForJobState(page, job.id, 'done');
    expect(done.state).toBe('done');

    const rows: ChatRow[] = await waitForRows(page, world.chatId, 2);
    expect(rows[0]).toMatchObject({ role: 'user', text: 'Think it through' });
    expect(rows[1]).toMatchObject({ role: 'assistant', text: 'Final answer from stub.' });
    await expect(page.locator('[role="group"][aria-label="Live generation"]')).toHaveCount(0);
    await expect(page.locator('[data-reasoning-state]')).toHaveCount(0);
    await expectCommittedRowText(page, rows[1].id, 'Final answer from stub.');

    const log = page.getByRole('log', { name: 'Chat history' });
    expect(await log.innerText()).not.toContain('Consider the smoke.');
    expect(await log.innerText()).not.toContain('Consider');

    const frames = await readJobEventFrames(page, job.id);
    const snapshot = snapshotFromFrames(frames);
    expect(snapshot.state).toBe('done');
    expect('provisional' in snapshot).toBe(false);
    expect('reasoning' in snapshot).toBe(false);

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('log', { name: 'Chat history' })).toBeVisible();
    await expectCommittedRowText(page, rows[1].id, 'Final answer from stub.');
    await expect(page.locator('[data-reasoning-state]')).toHaveCount(0);
    const reloadedLog = page.getByRole('log', { name: 'Chat history' });
    expect(await reloadedLog.innerText()).not.toContain('Consider');
    expect(
      await page
        .locator('[data-row-id] [data-markdown-prose]')
        .evaluateAll((elements) => elements.map((element) => element.textContent ?? '')),
    ).toEqual(['Think it through', 'Final answer from stub.']);
  });
});

test('chat delete: idle peer/popout eviction and active-action cancel-then-delete', async ({
  page,
  context,
}) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);

    // --- Idle delete with peer page + popout eviction --------------------------
    await gotoChat(page, origin, world.chatId);
    const pageB = await context.newPage();
    await pageB.goto(`${origin}/chat/${world.chatId}`, { waitUntil: 'domcontentloaded' });
    await expect(pageB.getByRole('log', { name: 'Chat history' })).toBeVisible();

    const rightPanel = page.locator('[data-panel-side="right"]');
    await openPanelTab(page, 'right', 'chat.activity', 'Activity');
    await expect(rightPanel.locator('[data-activity-panel]')).toBeVisible();
    const popup = await popOutPanelTab(page, 'right');
    await popup.waitForLoadState('domcontentloaded');
    await expect(popup.locator('[data-view="popout"]').first()).toBeVisible();
    await expect(popup.locator('[data-popout-chat-deleted]')).toHaveCount(0);

    const dialog = await openDeleteChatDialog(page);
    await expect(dialog).toContainText('Delete "Smoke Chat"');
    await dialog.locator('[data-confirm-dialog-confirm]').click();
    await expect(page).toHaveURL(/\/$/, { timeout: 20_000 });
    await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
    await expect(page.getByText('Chat deleted', { exact: true }).first()).toBeVisible();

    await expect(pageB).toHaveURL(/\/$/, { timeout: 20_000 });
    await expect(pageB.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
    await expect(popup.locator('[data-view="popout"] [data-popout-chat-deleted]')).toBeVisible();
    await expect(popup.locator('[data-popout-chat-deleted-notice]')).toContainText(
      `Chat #${world.chatId} was deleted.`,
    );

    const list: { chats: ChatSummary[] } = await apiOk(page, 'GET', '/chats');
    expect(list.chats.some((chat) => chat.id === world.chatId)).toBe(false);
    await apiExpect(page, 'GET', `/chats/${encodeURIComponent(world.chatId)}`, 404);

    await popup.close();
    await pageB.close();

    // --- Active action delete: cancel then wait settled, then DELETE ----------
    const active: ChatSummary = await createSmokeChat(page, world, 'Active Delete Chat');
    stub.enqueue({
      paceMs: 5,
      steps: [
        { kind: 'text', text: 'Active partial ' },
        { kind: 'text', text: 'written' },
        { kind: 'hold' },
        { kind: 'done' },
      ],
    });
    await gotoChat(page, origin, active.id);
    await sendChatMessage(page, 'Delete while generating');
    const job: JobResponse = await waitForActiveJob(page, active.id);
    expect(job.id).toBeTruthy();
    await expectLivePartial(page, 'Active partial written');

    const activeDialog = await openDeleteChatDialog(page);
    await expect(activeDialog).toContainText(
      'A reply is being written. Deleting stops it first.',
    );
    await activeDialog.locator('[data-confirm-dialog-confirm]').click();
    await expect(page).toHaveURL(/\/$/, { timeout: 25_000 });
    await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();

    await expect.poll(() => stub.requests.length, { timeout: 15_000 }).toBe(1);
    await expect.poll(() => stub.requests[0]?.aborted ?? false, { timeout: 15_000 }).toBe(true);
    const after: { chats: ChatSummary[] } = await apiOk(page, 'GET', '/chats');
    expect(after.chats.some((chat) => chat.id === active.id)).toBe(false);
    await apiExpect(page, 'GET', `/chats/${encodeURIComponent(active.id)}`, 404);
  });
});

test('password change transitions to login and accepts the new password', async ({ page }) => {
  await withRealEnvironment(async ({ origin }) => {
    await setupAccountViaApi(page, origin);
    await page.goto(`${origin}/settings/account`, { waitUntil: 'domcontentloaded' });
    await expect(page.locator('[data-settings-account]')).toBeVisible();
    const current = page.locator('[data-account-current-password]');
    await expect(current).toBeVisible();
    await current.fill(SMOKE_PASSWORD);
    await page.locator('[data-account-new-password]').fill(SMOKE_NEW_PASSWORD);
    await page.locator('[data-account-confirm-password]').fill(SMOKE_NEW_PASSWORD);
    await page.locator('[data-account-password-submit]').click();

    await expect(page).toHaveURL(/\/login(\?|$)/, { timeout: 20_000 });
    await expect(page.locator('[data-view="auth"]')).toBeVisible();
    await expect(page.locator('input[name="password"]')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();

    await loginViaUI(page, origin, SMOKE_NEW_PASSWORD);
  });
});

test('a server restart shows one connection bar over the open pages, then clears by itself', async ({
  context,
  page,
}) => {
  await withRealEnvironment(async ({ stub, origin, stopServer }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    // Library is visited first: its code is fetched on first use.
    await page.goto(`${origin}/library`);
    await expect(page.locator('#app-main')).toBeVisible();
    await page.getByRole('link', { name: 'Chats' }).first().click();
    await page.locator('[data-chats-list]').getByText('Smoke Chat', { exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/chat/${world.chatId}$`));
    const popup = await context.newPage();
    await popup.goto(`${origin}/popout/chat.settings?chat=${world.chatId}`);
    await expect(popup.locator('[data-view="popout"]').first()).toBeVisible();
    await page.locator('textarea').first().fill('Unsent words');

    const windows = [page, popup];
    const bootScreens = await Promise.all(windows.map(watchForBootScreens));
    const startServer = await stopServer();
    for (const window of windows) {
      await expect(window.locator('[data-connection-bar]')).toContainText("Can't reach the server", {
        timeout: 40_000,
      });
    }
    // The page under the bar still works on saved data.
    await page.locator('[data-close-chat]').click();
    await page.getByRole('link', { name: 'Library' }).first().click();
    await expect(page).toHaveURL(/\/library/);

    await startServer();
    for (const window of windows) {
      await expect(window.locator('[data-connection-bar]')).toHaveCount(0, { timeout: 40_000 });
    }
    for (const seen of bootScreens) expect(await seen()).toEqual([]);

    // Work resumes without a reload, with the draft intact.
    await page.getByRole('link', { name: 'Chats' }).first().click();
    await page.locator('[data-chats-list]').getByText('Smoke Chat', { exact: true }).click();
    await expect(page.locator('textarea').first()).toHaveValue('Unsent words');
    await sendChatMessage(page, 'Back again');
    await waitForRows(page, world.chatId, 2);
  });
});

/** A script that writes something and then waits for good. */
const unfinished = (text: string) => ({ steps: [{ kind: 'text' as const, text }, { kind: 'hold' as const }] });
const said = (text: string) => ({ steps: [{ kind: 'text' as const, text }, { kind: 'done' as const }] });
const rowTexts = async (page: Page, chatId: string): Promise<string[]> =>
  (await getChatRows(page, chatId)).map((row) => row.text);

async function setParty(page: Page, chatId: string, names: string[], triggers: string[]): Promise<void> {
  const members = [];
  for (const name of names) {
    const sheet = await apiOk<{ character: { id: string } }>(page, 'POST', '/characters', { body: { name } });
    members.push({
      id: '', name, character_id: sheet.character.id, enabled: true, present: true, trigger_mode: 'normal', triggers,
      overrides: {},
    });
  }
  const { party } = await apiOk<{ party: { revision: number } }>(page, 'GET', `/chats/${chatId}/party`);
  await apiOk(page, 'PUT', `/chats/${chatId}/party`, {
    body: {
      expected_revision: party.revision, user: { name: 'Tester', character_id: '' }, members,
      order: 'roster', response_mode: 'sequential', universe_reaction: 'off',
    },
  });
}

test('a server stopped in the middle of a reply leaves one note, and Retry asks for the rest', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin, stopServer }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const note = page.locator('[data-lost-reply]');
    const restart = async (): Promise<void> => {
      const startServer = await stopServer();
      await startServer();
      await expect(note).toHaveCount(1, { timeout: 40_000 });
      await expect(note).toContainText('interrupted because the server stopped');
      await expect(page.locator('.turn-errors [role="alert"]')).toHaveCount(0);
    };
    await gotoChat(page, origin, world.chatId);

    // The reply itself is lost, the message is not.
    stub.enqueue(unfinished('Half a'));
    await sendChatMessage(page, 'Tell me');
    await expect(page.getByRole('log')).toContainText('Half a');
    await restart();
    expect(await rowTexts(page, world.chatId)).toEqual(['Tell me']);
    stub.enqueue(said('A whole reply.'));
    await note.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('log')).toContainText('A whole reply.');
    await expect(note).toHaveCount(0);

    // The next message is not held up by a note nobody answered.
    stub.enqueue(unfinished('Lost'));
    await sendChatMessage(page, 'More');
    await expect(page.getByRole('log')).toContainText('Lost');
    await restart();
    stub.enqueue(said('Still here.'));
    await sendChatMessage(page, 'Never mind');
    await expect(page.getByRole('log')).toContainText('Still here.');
    await expect(note).toHaveCount(0);

    // A party reply is lost, the main reply and the first member stay.
    await setParty(page, world.chatId, ['Ana', 'Ben'], ['probability:1']);
    await page.reload();
    stub.enqueue(said('Main reply.'), said('Ana speaks.'), unfinished('Ben be'));
    await sendChatMessage(page, 'Everyone?');
    await expect(page.getByRole('log')).toContainText('Ben be');
    await restart();
    const before = await rowTexts(page, world.chatId);
    expect(before.slice(-3)).toEqual(['Everyone?', 'Main reply.', 'Ana speaks.']);
    stub.enqueue(said('Ben speaks.'));
    await note.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('log')).toContainText('Ben speaks.');
    await expect(note).toHaveCount(0);
    expect(await rowTexts(page, world.chatId)).toEqual([...before, 'Ben speaks.']);
  });
});

test('a free-form party goes on after a server restart in the middle of a reply', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin, stopServer }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const { chat } = await apiOk<{ chat: ChatSummary }>(page, 'POST', '/chats', {
      body: {
        type: 'party', name: 'Round table', universe_id: world.universeId, scenario: '',
        connection_id: world.connectionId, promptbook_refs: [],
      },
    });
    await setParty(page, chat.id, ['Ana', 'Ben'], ['turn:any:1']);
    const note = page.locator('[data-lost-reply]');
    const status = page.locator('[data-party-run-status]');
    const go = page.locator('[data-party-run-toggle]');
    /** Stop, start, and only then open the chat again. */
    const restartAndOpen = async (): Promise<void> => {
      await page.goto('about:blank');
      const startServer = await stopServer();
      await startServer();
      await gotoChat(page, origin, chat.id);
      await expect(note).toHaveCount(1, { timeout: 40_000 });
      await expect(status).toHaveText(/^Paused\. (Ana|Ben) would be next\.$/);
      await expect(page.locator('.turn-errors [role="alert"]')).toHaveCount(0);
    };

    await gotoChat(page, origin, chat.id);
    stub.enqueue(unfinished('Well, I'));
    await sendChatMessage(page, 'Hello you two');
    await expect(page.getByRole('log')).toContainText('Well, I');
    await restartAndOpen();
    expect(await rowTexts(page, chat.id)).toEqual(['Hello you two']);

    stub.enqueue(said('First.'), unfinished('Second, h'));
    await go.click();
    await expect(note).toHaveCount(0);
    await expect(page.getByRole('log')).toContainText('First.');
    // On a busy computer the break is over before the click lands.
    await page.locator('[data-party-run-now]').click({ timeout: 5_000 }).catch(() => undefined);
    await expect(page.getByRole('log')).toContainText('Second, h');
    await restartAndOpen();

    stub.enqueue(said('Second, whole.'));
    await note.getByRole('button', { name: 'Retry' }).click();
    await expect(page.getByRole('log')).toContainText('Second, whole.');
    await expect(note).toHaveCount(0);
    expect(await rowTexts(page, chat.id)).toEqual(['Hello you two', 'First.', 'Second, whole.']);
  });
});

for (const password of [SMOKE_PASSWORD, '']) {
  const how = password ? 'asks for the password' : 'signs in by itself without a password';
  test(`an update reloads every open window once, ${how} and keeps typed text`, async ({
    context,
    page,
  }) => {
    const theme = replaceableTheme();
    await withRealEnvironment(
      async ({ stub, origin, stopServer }) => {
        await setupAccountViaApi(page, origin, password);
        const world = await seedStubWorld(page, stub);
        await gotoChat(page, origin, world.chatId);
        await page.getByRole('textbox', { name: 'Message text' }).fill('Typed before the update');
        const other = await context.newPage();
        await other.goto(`${origin}/library`);
        await expect(other.locator('#app-main')).toBeVisible();
        const windows = [page, other];
        expect(await inSyncWorkers(page, 'self.name')).toEqual(['nuxtui-sync']);

        const loads = windows.map(countLoads);
        const startServer = await stopServer();
        theme.update();
        await startServer();
        for (const window of windows) {
          await expect(window.locator('meta[name="updated"]')).toHaveCount(1, { timeout: 40_000 });
        }
        if (password) {
          for (const window of windows) await expect(window).toHaveURL(/\/login/);
          await page.locator('input[name="username"]').fill(SMOKE_USERNAME);
          await page.locator('input[name="password"]').fill(password);
          await page.getByRole('button', { name: 'Log in', exact: true }).click();
        }
        // Every window is back where it was; one sign-in serves them all.
        await expect(other).toHaveURL(/\/library/);
        await expect(page).toHaveURL(new RegExp(`/chat/${world.chatId}$`));
        await expect(page.getByRole('textbox', { name: 'Message text' })).toHaveValue(
          'Typed before the update',
        );
        await sendChatMessage(page, 'After the update');
        await waitForRows(page, world.chatId, 2);
        expect(loads.map((count) => count())).toEqual([1, 1]);
        expect(await inSyncWorkers(page, 'self.name')).toEqual(['nuxtui-sync']);
      },
      { themes: theme.themes },
    );
  });
}

test('syncing pauses after long inactivity, not during a reply, and resumes on return', async ({
  page,
}) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    await gotoChat(page, origin, world.chatId);
    stub.enqueue({
      steps: [{ kind: 'text', text: 'Slow ' }, { kind: 'hold' }, { kind: 'text', text: 'reply.' }, { kind: 'done' }],
    });
    await sendChatMessage(page, 'Take your time');
    await expectLivePartial(page, 'Slow');

    const elevenMinutesLater = (): Promise<unknown[]> =>
      inSyncWorkers(page, '{ const now = Date.now; Date.now = () => now() + 11 * 60_000; } 1');
    const beat = (): Promise<number> =>
      page.evaluate(
        () =>
          new Promise<number>((resolve, reject) => {
            const open = indexedDB.open('nuxtui-ui-v3');
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
              const read = open.result.transaction('meta').objectStore('meta').get('worker_heartbeat');
              read.onsuccess = () => {
                open.result.close();
                resolve(read.result.value.lastActiveAt);
              };
            };
          }),
      );

    // Hidden for long, but a reply is running: the syncer keeps beating.
    await setVisible(page, false);
    await elevenMinutesLater();
    const during = await beat();
    await expect.poll(beat, { timeout: 20_000 }).toBeGreaterThan(during);
    stub.releaseAll();
    const rows = await waitForRows(page, world.chatId, 2);

    // Nothing runs any more: after the same time again it stops.
    await page.waitForTimeout(6_000);
    await elevenMinutesLater();
    await page.waitForTimeout(6_000);
    const stopped = await beat();
    await page.waitForTimeout(25_000);
    expect(await beat()).toBe(stopped);

    // Back: no bar, the syncer is awake at once, and the reply is there.
    const seen = await page.evaluateHandle(() => {
      const bars: number[] = [];
      new MutationObserver(() => {
        if (document.querySelector('[data-connection-bar]')) bars.push(1);
      }).observe(document.body, { childList: true, subtree: true });
      return bars;
    });
    const returned = Date.now();
    await setVisible(page, true);
    await expect.poll(beat, { intervals: [20] }).toBeGreaterThan(stopped);
    console.log(`awake ${Date.now() - returned}ms after the return`);
    await expectCommittedRowText(page, rows[1].id, 'Slow reply.');
    await page.waitForTimeout(3_000);
    expect(await seen.jsonValue()).toEqual([]);
  });
});

test('runs over plain HTTP on another host name', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    await stubBrowserVoices(page);
    const remote = origin.replace('127.0.0.1', 'chronicles.test');
    await loginViaUI(page, remote);
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    await gotoChat(page, remote, world.chatId);
    await sendChatMessage(page, 'Hello from another machine');
    await waitForRows(page, world.chatId, 2);
    await page.getByRole('button', { name: 'Read aloud' }).first().click();
    await expect.poll(() => saidByBrowser(page)).not.toHaveLength(0);
    // The microphone needs a secure page: dictation is not offered here.
    expect(await page.evaluate(() => 'webkitSpeechRecognition' in window)).toBe(true);
    await expect(page.getByRole('button', { name: 'Dictate', exact: true })).toHaveCount(0);
  });
});

test('continue keeps the original reply as its own swipe, live, committed, and reloaded', async ({
  page,
}) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue(
      { steps: [{ kind: 'text', text: 'First part.' }, { kind: 'done' }] },
      {
        paceMs: 5,
        steps: [{ kind: 'text', text: 'Stopped part' }, { kind: 'hold' }, { kind: 'done' }],
      },
      {
        paceMs: 5,
        steps: [{ kind: 'text', text: 'Second part.' }, { kind: 'hold' }, { kind: 'done' }],
      },
    );
    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'Tell me');
    const [, reply] = await waitForRows(page, world.chatId, 2);
    const row = page.locator(`[data-row-id="${reply.id}"]`);
    const pager = row.locator('[data-swipe-pages]');
    const picked = pager.locator('[data-swipe-count]');
    await expectCommittedRowText(page, reply.id, 'First part.');

    // A stopped continue keeps what was written as a swipe of its own.
    await page.getByRole('button', { name: /^Continue/ }).click();
    await expect.poll(async () => normalizeText(await row.innerText())).toContain('Stopped part');
    await clickStop(page);
    await expect(row.locator('[data-continuing]')).toHaveCount(0);
    await expect(picked).toContainText('2/2');
    await expectCommittedRowText(page, reply.id, 'First part. Stopped part');
    await pager.getByRole('button', { name: 'Previous swipe' }).click();
    await expect(picked).toContainText('1/2');
    await expectCommittedRowText(page, reply.id, 'First part.');

    // Continue from the original: it streams in place and the row is unchanged
    // until the commit.
    await page.getByRole('button', { name: /^Continue/ }).click();
    await expect(row.locator('[data-continuing]')).toBeVisible();
    await expect.poll(async () => normalizeText(await row.innerText())).toContain('Second part.');
    expect((await getChatState(page, world.chatId)).rows[1].text).toBe('First part.');

    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(row.locator('[data-continuing]')).toBeVisible();
    await expect.poll(async () => normalizeText(await row.innerText())).toContain('Second part.');
    stub.releaseAll();

    await expect(row.locator('[data-continuing]')).toHaveCount(0);
    await expect(picked).toContainText('3/3');
    await expectCommittedRowText(page, reply.id, 'First part. Second part.');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(picked).toContainText('3/3');
    await pager.getByRole('button', { name: 'Previous swipe' }).click();
    await expectCommittedRowText(page, reply.id, 'First part. Stopped part');
    await pager.getByRole('button', { name: 'Previous swipe' }).click();
    await expectCommittedRowText(page, reply.id, 'First part.');
    // The arrows wait until the choice is saved.
    await expect(pager.getByRole('button', { name: 'Next swipe' })).toBeEnabled();
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(picked).toContainText('1/3');
    await expectCommittedRowText(page, reply.id, 'First part.');
  });
});

test('versions of a reply and greetings are swiped by touch, and a swipe never writes a new one', async ({ page }, testInfo) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await page.setViewportSize({ width: 1000, height: 900 });
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const chat = await createSmokeChat(page, world, 'Swipes');
    await gotoChat(page, origin, chat.id);
    const reply = (text: string): void => stub.enqueue({ steps: [{ kind: 'text', text }, { kind: 'done' }] });
    const short = 'A short reply.';
    const long = Array.from({ length: 12 }, (_, i) => `Paragraph ${i + 1} of a longer reply.`).join('\n\n');
    reply(short);
    await sendChatMessage(page, 'Hello there.');
    await expect(page.locator('[data-composer-primary]')).toHaveText('Send');

    const message = page.locator('[data-role="assistant"]').last();
    const body = message.locator('[data-swipe-pages]');
    const shown = message.locator('[data-swipe-page="shown"]');
    const requests = () => stub.requests.length;
    reply(long);
    await message.getByRole('button', { name: /^Write another version/ }).click();
    await expect(shown).toContainText('Paragraph 12');
    const tall = (await body.boundingBox())!.height;

    const cdp = await page.context().newCDPSession(page);
    const swipe = async (dx: number, hold = 0): Promise<void> => {
      const box = (await body.boundingBox())!;
      const x = box.x + box.width / 2 - dx / 2;
      const y = box.y + 12;
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] });
      for (let i = 1; i <= 8; i += 1) {
        await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + (dx * i) / 8, y }] });
      }
      await page.waitForTimeout(hold);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
    };

    const written = requests();
    // Past the last version it only gives a little.
    await swipe(-320);
    await page.waitForTimeout(600);
    await expect(shown).toContainText('Paragraph 12');
    expect(requests()).toBe(written);

    // Held still before the release, so it is no flick.
    await swipe(60, 400);
    await page.waitForTimeout(600);
    await expect(shown).toContainText('Paragraph 12');
    await swipe(240, 400);
    await expect(shown).toContainText(short);
    await expect.poll(async () => (await body.boundingBox())!.height).toBeLessThan(tall / 3);
    await page.screenshot({ path: testInfo.outputPath('short.png') });
    await expect(message.getByRole('button', { name: 'Next swipe' })).toBeEnabled();
    await page.reload();
    await expect(shown).toContainText(short);

    // The mouse marks text here.
    const text = (await shown.getByText(short).boundingBox())!;
    await page.mouse.move(text.x + 2, text.y + text.height / 2);
    await page.mouse.down();
    await page.mouse.move(text.x + 80, text.y + text.height / 2, { steps: 6 });
    await page.mouse.up();
    expect(await page.evaluate(() => String(getSelection()))).not.toBe('');
    await expect(shown).toContainText(short);

    // An arrow only moves; the one after the last swipe writes another.
    const count = message.locator('[data-swipe-count]');
    await expect(message.getByRole('button', { name: /^Write another version/ })).toHaveCount(0);
    await message.getByRole('button', { name: 'Next swipe' }).click();
    await expect(shown).toContainText('Paragraph 12');
    await expect(count).toContainText('2/2');
    await expect(message.getByRole('button', { name: 'Next swipe' })).toHaveCount(0);
    await message.getByRole('button', { name: 'Previous swipe' }).click();
    await expect(shown).toContainText(short);
    expect(requests()).toBe(written);

    // Greetings go the same way, until the first message.
    const harbor = await apiOk<{ universe: { id: string } }>(page, 'POST', '/universes', {
      body: { name: 'Harbor', data: { scenarios: [{ name: 'Docks', greetings: ['First opening.', 'Second opening.'] }] } },
    });
    const opened = await apiOk<{ chat: { id: string } }>(page, 'POST', '/chats', {
      body: { name: 'Openings', universe_id: harbor.universe.id, scenario: 'Docks', connection_id: world.connectionId, promptbook_refs: [] },
    });
    await gotoChat(page, origin, opened.chat.id);
    await expect(shown).toContainText('First opening.');
    await swipe(-320);
    await expect(shown).toContainText('Second opening.');
    await expect(count).toContainText('2/2');
    // The page turns a moment before the choice is stored; the arrows wait until it is saved.
    await expect(message.getByRole('button', { name: 'Previous greeting' })).toBeEnabled();
    await page.reload();
    await expect(shown).toContainText('Second opening.');
  });
});

test('an exported chat imports as a new chat with the same messages', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue({ steps: [{ kind: 'text', text: 'Kept reply.' }, { kind: 'done' }] });
    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'Keep this');
    await waitForRows(page, world.chatId, 2);

    await page.keyboard.press('Control+k');
    await page.getByLabel('Command palette search').fill('Kept');
    await expect(page.locator('[data-command-palette] mark')).toHaveText('Kept');
    await page.keyboard.press('Escape');

    await page.locator('[data-chat-main-bar] [data-chat-menu-trigger]').click();
    await page.getByRole('menuitem', { name: 'Export chat' }).click();
    const download = page.waitForEvent('download');
    await page.locator('[data-confirm-dialog-confirm]').click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(/\.zip$/);
    const archive = await file.path();

    await page.goto(`${origin}/`);
    await page.locator('[data-view="chats"] input[type="file"]').setInputFiles(archive);
    await expect(page).toHaveURL(new RegExp(`/chat/(?!${world.chatId}$)[^/]+$`));
    const copy = page.url().split('/').pop()!;
    await expect(page.locator('[data-row-id]')).toHaveCount(2);
    await expect(page.getByRole('log', { name: 'Chat history' })).toContainText('Kept reply.');
    const rows = await getChatRows(page, copy);
    expect(rows.map((row) => row.text)).toEqual(['Keep this', 'Kept reply.']);
    const list = await apiOk<{ items?: ChatSummary[]; chats?: ChatSummary[] }>(page, 'GET', '/chats');
    expect((list.items ?? list.chats ?? []).length).toBe(2);

    // A file that is no archive is refused with a reason, and nothing is added.
    await page.goto(`${origin}/`);
    await page.locator('[data-view="chats"] input[type="file"]').setInputFiles({
      name: 'broken.zip',
      mimeType: 'application/zip',
      buffer: Buffer.from('not an archive'),
    });
    await expect(page.locator('[data-view="chats"] [role="alert"]')).toBeVisible();
  });
});

async function openBackupAdmin(page: Page, origin: string): Promise<void> {
  await page.goto(`${origin}/server/backup`);
  await expect(page.locator('[data-backup-create]')).toBeVisible();
}

async function stageNewestBackup(page: Page): Promise<void> {
  await page.locator('[data-backup-restore]').first().click();
  await page.locator('[data-confirm-dialog-confirm]').click();
  await expect(page.locator('[data-backup-pending-state]')).toHaveText('staged');
}

for (const password of [SMOKE_PASSWORD, '']) {
  const how = password ? 'with a password' : 'without a password';
  test(`a staged restore is cancelled, then applied in place ${how}`, async ({ page }) => {
    await withRealEnvironment(async ({ stub, origin }) => {
      await setupAccountViaApi(page, origin, password);
      const world = await seedStubWorld(page, stub);
      stub.enqueue(
        { steps: [{ kind: 'text', text: 'Before the backup.' }, { kind: 'done' }] },
        { steps: [{ kind: 'text', text: 'After the backup.' }, { kind: 'done' }] },
      );
      await gotoChat(page, origin, world.chatId);
      await sendChatMessage(page, 'one');
      await waitForRows(page, world.chatId, 2);

      await openBackupAdmin(page, origin);
      await page.locator('[data-backup-create]').click();
      await expect(page.locator('[data-backup-row]')).toHaveCount(1);

      // Change the data after the backup: more rows and a second chat.
      await gotoChat(page, origin, world.chatId);
      await sendChatMessage(page, 'two');
      await waitForRows(page, world.chatId, 4);
      const later = await createSmokeChat(page, world, 'Later Chat');

      await openBackupAdmin(page, origin);
      await stageNewestBackup(page);
      await page.locator('[data-backup-pending-cancel]').click();
      await expect(page.locator('[data-backup-pending-state]')).toHaveText('none');
      await expect(page.locator('[data-backup-pending-apply]')).toHaveCount(0);
      await expect(page.getByText('The staged restore was cancelled.', { exact: true }).first()).toBeVisible();
      await page.reload();
      await page.getByRole('tab', { name: 'Backup', exact: true }).click();
      await expect(page.locator('[data-backup-pending-state]')).toHaveText('none');
      expect((await getChatRows(page, world.chatId)).length).toBe(4);

      // A second window on the chat that the restore removes, with typed text.
      const peer = await page.context().newPage();
      await gotoChat(peer, origin, later.id);
      await peer.getByRole('textbox', { name: 'Message text' }).fill('typed, not sent');
      const other = await page.context().newPage();
      await gotoChat(other, origin, world.chatId);
      await other.getByRole('textbox', { name: 'Message text' }).fill('also typed');
      await expect(other.locator('[data-row-id]')).toHaveCount(4);

      await stageNewestBackup(page);
      const loads = [countLoads(page), countLoads(peer), countLoads(other)];
      await page.locator('[data-backup-pending-apply]').click();
      await page.locator('[data-confirm-dialog-confirm]').click();

      if (password) {
        await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
        await expect(peer).toHaveURL(/\/login/, { timeout: 30_000 });
        await expect(other).toHaveURL(/\/login/, { timeout: 30_000 });
        await page.locator('input[name="username"]').fill(SMOKE_USERNAME);
        await page.locator('input[name="password"]').fill(password);
        await page.getByRole('button', { name: 'Log in', exact: true }).click();
        await expect(page).not.toHaveURL(/\/login/);
      } else {
        for (const load of loads) await expect.poll(load, { timeout: 30_000 }).toBeGreaterThan(0);
      }

      await gotoChat(page, origin, world.chatId);
      await expect(page.locator('[data-row-id]')).toHaveCount(2);
      await expect(page.getByRole('log', { name: 'Chat history' })).toContainText('Before the backup.');
      expect((await getChatRows(page, world.chatId)).map((row) => row.text)).toEqual([
        'one',
        'Before the backup.',
      ]);
      await apiExpect(page, 'GET', `/chats/${later.id}`, 404);

      // The other open windows end up on restored data too.
      await gotoChat(other, origin, world.chatId);
      await expect(other.locator('[data-row-id]')).toHaveCount(2);
      // Typed text is not server data: it stays with the account.
      await expect(other.getByRole('textbox', { name: 'Message text' })).toHaveValue('also typed');
      await expect(page.getByRole('textbox', { name: 'Message text' })).toHaveValue('also typed');
      await peer.goto(`${origin}/`);
      const chats = peer.locator('[data-chats-list]');
      await expect(chats).toContainText('Smoke Chat');
      await expect(chats).not.toContainText('Later Chat');

      await openBackupAdmin(page, origin);
      await expect(page.locator('[data-backup-pending-state]')).toHaveText('none');
      await expect(page.locator('[data-backup-restore-error]')).toHaveCount(0);
    }, { fixedPort: true });
  });
}

/** Texts of the messages in this browser's queue. */
function waitingMessages(page: Page): Promise<unknown[]> {
  return page.evaluate(
    () =>
      new Promise<unknown[]>((resolve, reject) => {
        const open = indexedDB.open('nuxtui-ui-v3');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const read = open.result.transaction('outbox').objectStore('outbox').getAll();
          read.onsuccess = () => {
            open.result.close();
            resolve(
              read.result
                .filter((row) => row.actionType === 'send' && row.state !== 'done')
                .map((row) => row.payload.text),
            );
          };
        };
      }),
  );
}

test('a message waiting during a restore becomes text again and is not sent', async ({
  context,
  page,
}) => {
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await withRealEnvironment(async ({ stub, origin, stopServer }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    stub.enqueue({ steps: [{ kind: 'text', text: 'Before the backup.' }, { kind: 'done' }] });
    await gotoChat(page, origin, world.chatId);
    await sendChatMessage(page, 'one');
    await waitForRows(page, world.chatId, 2);
    await openBackupAdmin(page, origin);
    await page.locator('[data-backup-create]').click();
    await expect(page.locator('[data-backup-row]')).toHaveCount(1);
    const later = await createSmokeChat(page, world, 'Later Chat');
    await stageNewestBackup(page);

    await gotoChat(page, origin, world.chatId);
    const peer = await context.newPage();
    await gotoChat(peer, origin, later.id);
    const startServer = await stopServer();
    await sendChatMessage(page, 'waiting here');
    await expect.poll(() => waitingMessages(page)).toContain('waiting here');
    await page.getByRole('textbox', { name: 'Message text' }).fill('typed later');
    await sendChatMessage(peer, 'waiting there');
    await expect.poll(() => waitingMessages(peer)).toContain('waiting there');

    // The start applies the staged backup and ends the sessions.
    await startServer();
    for (const window of [page, peer]) {
      await expect(window).toHaveURL(/\/login/, { timeout: 40_000 });
    }
    await page.locator('input[name="username"]').fill(SMOKE_USERNAME);
    await page.locator('input[name="password"]').fill(SMOKE_PASSWORD);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/chat/${world.chatId}$`));

    // The chat still exists: both texts are in its composer, nothing was sent.
    const composer = page.getByRole('textbox', { name: 'Message text' });
    await expect(composer).toHaveValue('typed later\n\nwaiting here');
    // The chat is gone: its text is shown to copy.
    const notice = page.getByRole('listitem').filter({ hasText: 'waiting there' });
    await expect(notice).toBeVisible();
    await notice.getByRole('button', { name: 'Copy text' }).click();
    await expect(notice).toHaveCount(0);
    await expect(peer.getByRole('listitem').filter({ hasText: 'waiting there' })).toHaveCount(0);
    expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('waiting there');
    await page.reload();
    await expect(composer).toHaveValue('typed later\n\nwaiting here');
    await expect(notice).toHaveCount(0);
    expect((await getChatRows(page, world.chatId)).map((row) => row.text)).toEqual([
      'one',
      'Before the backup.',
    ]);

    // The user sends it when ready.
    stub.enqueue({ steps: [{ kind: 'text', text: 'Now sent.' }, { kind: 'done' }] });
    await page.locator('[data-composer-primary]').click();
    const rows = await waitForRows(page, world.chatId, 4);
    expect(rows[2].text).toBe('typed later\n\nwaiting here');
  }, { fixedPort: true });
});

for (const password of ['', SMOKE_PASSWORD]) {
  test(`a message waiting during an update is sent after it${password ? ' and a login' : ''}`, async ({ page }) => {
    const theme = replaceableTheme();
    await withRealEnvironment(
      async ({ stub, origin, stopServer }) => {
        await setupAccountViaApi(page, origin, password);
        const world = await seedStubWorld(page, stub);
        await gotoChat(page, origin, world.chatId);
        stub.enqueue({ steps: [{ kind: 'text', text: 'Got it.' }, { kind: 'done' }] });
        const startServer = await stopServer();
        await sendChatMessage(page, 'waiting');
        await expect.poll(() => waitingMessages(page)).toContain('waiting');
        theme.update();
        await startServer();
        await expect(page.locator('meta[name="updated"]')).toHaveCount(1, { timeout: 40_000 });
        if (password) {
          await expect(page).toHaveURL(/\/login/);
          await page.locator('input[name="username"]').fill(SMOKE_USERNAME);
          await page.locator('input[name="password"]').fill(password);
          await page.getByRole('button', { name: 'Log in', exact: true }).click();
          await expect(page).toHaveURL(`${origin}/nuxtui/chat/${world.chatId}`);
        }
        const rows = await waitForRows(page, world.chatId, 2);
        expect(rows.map((row) => row.text)).toEqual(['waiting', 'Got it.']);
        await expect(page.getByRole('textbox', { name: 'Message text' })).toHaveValue('');
      },
      { themes: theme.themes },
    );
  });
}

test('shared folder: upload, export into it, import, and delete', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    await seedStubWorld(page, stub);
    await page.goto(`${origin}/settings/shared`);
    const panel = page.locator('[data-settings-shared]');
    await expect(panel).toBeVisible();
    await expect(page.locator('[data-shared-empty]')).toBeVisible();
    const row = (name: string) => page.locator(`[data-shared-row][data-shared-name="${name}"]`);

    await panel.locator('input[type="file"]').setInputFiles({
      name: 'note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hello'),
    });
    await expect(row('note.txt')).toBeVisible();

    // The same name is replaced only after a yes.
    await panel.locator('input[type="file"]').setInputFiles({
      name: 'note.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('hello again'),
    });
    await page.locator('[data-confirm-dialog-confirm]').click();
    await expect(row('note.txt')).toContainText('11');

    await page.locator('[data-shared-export-open]').click();
    await page.locator('[data-shared-export-item]').click();
    await page.getByRole('option', { name: 'Smoke World' }).click();
    await page.locator('[data-shared-export]').click();
    const exported = page.locator('[data-shared-row]').filter({ hasText: '.json' });
    await expect(exported).toHaveCount(1);

    const universeNames = async () =>
      (await apiOk<{ universes: { name: string }[] }>(page, 'GET', '/universes')).universes.map(
        (universe) => universe.name,
      );
    const before = (await universeNames()).length;
    await page.locator('[data-shared-import-mode]').click();
    await page.getByRole('option', { name: /copy/i }).click();
    // The same card again is reported as a duplicate, not stored twice.
    await exported.locator('[data-shared-import]').click();
    const result = page.getByRole('dialog', { name: 'Import result' });
    await expect(result).toContainText('Duplicate: 1');
    await result.getByRole('button', { name: 'Close' }).click();
    expect(await universeNames()).toHaveLength(before);

    // A changed card from the folder is added.
    const bundleName = await exported.getAttribute('data-shared-name');
    const bundle = (
      await browserApi(page, 'GET', `/shared-files/${encodeURIComponent(bundleName!)}?root=public`)
    ).text;
    await panel.locator('input[type="file"]').setInputFiles({
      name: 'changed.json',
      mimeType: 'application/json',
      buffer: Buffer.from(bundle.replaceAll('Smoke World', 'Changed World')),
    });
    await row('changed.json').locator('[data-shared-import]').click();
    await expect.poll(universeNames).toHaveLength(before + 1);
    expect((await universeNames()).some((name) => name.includes('Changed World'))).toBe(true);

    await result.getByRole('button', { name: 'Close' }).click();
    const download = page.waitForEvent('download');
    await row('note.txt').locator('[data-shared-download]').click();
    expect((await download).suggestedFilename()).toBe('note.txt');

    await row('note.txt').locator('[data-shared-delete]').click();
    await page.locator('[data-confirm-dialog-confirm]').click();
    await expect(row('note.txt')).toHaveCount(0);
    await page.reload();
    await expect(row('changed.json')).toBeVisible();
    await expect(row('note.txt')).toHaveCount(0);
  });
});

// A 1x1 PNG.
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

test('gallery bulk upload, tag sets, reorder, and a public link', async ({ page }) => {
  await withRealEnvironment(async ({ origin }) => {
    await setupAccountViaApi(page, origin);
    const created = await apiOk<{ id?: string; character?: { id: string } }>(page, 'POST', '/characters', {
      body: { name: 'Ada' },
    });
    const id = created.character?.id ?? created.id!;
    await page.goto(`${origin}/library/characters/${id}`);
    await page.getByRole('tab', { name: 'Gallery' }).click();

    await page.locator('[data-entity-gallery] input[type="file"]').setInputFiles(
      ['one', 'two'].map((name) => ({ name: `${name}.png`, mimeType: 'image/png', buffer: PIXEL })),
    );
    await page.getByLabel('Upload tags').fill('cast');
    await page.locator('[data-gallery-upload-submit]').click();
    const assets = page.locator('[data-gallery-asset-id]');
    await expect(assets).toHaveCount(2);
    const order = () => assets.evaluateAll((nodes) => nodes.map((n) => n.getAttribute('data-gallery-asset-id')));
    const before = await order();

    await page.locator(`[data-gallery-asset="${before[0]}"] [data-drag-grip]`).press('ArrowDown');
    await expect.poll(order).toEqual([before[1], before[0]]);

    await page.locator(`[data-gallery-asset-select="${before[0]}"]`).click();
    const bar = page.locator('[data-gallery-tag-bar]');
    await bar.getByLabel('Tags for selected pictures').pressSequentially('smile, warm');
    await bar.getByLabel('Tag set name').fill('Mood');
    await bar.locator('[data-tag-set-save]').click();
    await expect(bar.locator('[data-tag-set="Mood"]')).toBeVisible();
    await bar.locator('[data-gallery-bulk-add]').click();
    const listed = () =>
      apiOk<{ assets: { id: string; tags: string[] }[] }>(page, 'GET', `/characters/${id}/media`);
    await expect
      .poll(async () => (await listed()).assets.map((asset) => [asset.id, asset.tags]))
      .toEqual([
        [before[1], ['cast']],
        [before[0], ['cast', 'smile', 'warm']],
      ]);

    // Order and the saved set survive a reload.
    await page.reload();
    await page.getByRole('tab', { name: 'Gallery' }).click();
    await expect.poll(order).toEqual([before[1], before[0]]);
    await expect(page.locator('[data-gallery-upload] [data-tag-set="Mood"]')).toBeVisible();

    // No link is offered until the administrator switches them on.
    await expect(page.locator('[data-public-link]')).toHaveCount(0);
    await page.goto(`${origin}/server`);
    await page.locator('[data-system-input="sharing.public_links"]').click();
    await page.locator('[data-footer-save]').click();
    await expect
      .poll(async () => (await apiOk<{ allowed: boolean }>(page, 'GET', '/public-links')).allowed)
      .toBe(true);

    await page.goto(`${origin}/library/characters/${id}`);
    await page.getByRole('tab', { name: 'Gallery' }).click();
    await page.locator(`[data-gallery-asset-select="${before[0]}"]`).click();
    await page.locator('[data-public-link]').first().click();
    await page.locator('[data-public-link-create]').click();
    const link = page.getByLabel('Public link address');
    const address = await link.inputValue();
    // The address is shown only once: a resize keeps it and the selection.
    for (const [width, layout] of [[500, 'narrow'], [1280, 'split']] as const) {
      await page.setViewportSize({ width, height: 700 });
      await expect(page.locator('[data-view="library"]')).toHaveAttribute('data-library-layout', layout);
      await expect(link).toHaveValue(address);
      await expect(page.locator('[data-gallery-tag-bar]')).toBeVisible();
    }
    expect(address).toContain(`${origin}/public/media/`);
    expect((await page.request.get(address)).status()).toBe(200);

    await page.goto(`${origin}/settings/shared`);
    await page.locator('[data-public-links-open]').click();
    await page.locator('[data-public-link-revoke]').click();
    await expect(page.locator('[data-public-links-empty]')).toBeVisible();
    expect((await page.request.get(address)).status()).toBe(404);
  });
});

test('the automatic pictures setting, and usage outside chats', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    await seedStubWorld(page, stub);
    const usage = await apiOk<{ other: { calls: number; images: number } }>(page, 'GET', '/usage');
    expect(usage.other.calls).toBe(0);
    const other = await apiOk<{ calls: unknown[] }>(page, 'GET', '/usage/other');
    expect(other.calls).toEqual([]);

    await page.goto(`${origin}/connections/images`);
    const every = page.locator('[data-profile-input="image.auto_every"]');
    const input = every.locator('input').or(every.and(page.locator('input')));
    await input.fill('3');
    await input.blur();
    await page.locator('[data-footer-save]').click();
    await expect
      .poll(async () => {
        const config = await apiOk<{ values: { image?: { auto_every?: number } } }>(page, 'GET', '/profile/config');
        return config.values.image?.auto_every;
      })
      .toBe(3);
  });
});

test('guided lorebook and character join a universe and save to the library', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const profile = await apiOk<{ revision: number }>(page, 'GET', '/profile/config');
    await apiOk(page, 'PATCH', '/profile/config', {
      body: { expected_revision: profile.revision, patch: { 'guided.connection_id': world.connectionId } },
    });
    const created = await apiOk<{ universe: { id: string } }>(page, 'POST', '/universes', {
      body: { name: 'Harbor', data: {} },
    });
    const id = created.universe.id;
    const tags = ['harbor', 'trade', 'fog'];
    const lorebook = {
      name: 'Harbor lore',
      tags,
      entries: [
        { key: 'Guild', spec: { description: 'The Guild runs the docks.', match: { keyword: { list: ['guild'] } } } },
      ],
    };
    const character = {
      name: 'Mara',
      note: 'harbormaster',
      tags,
      persona: false,
      appearance: 'Tall, grey coat.',
      personality: 'Dry.',
      example: '"No."',
      description: 'Keeps the ledger.',
    };

    await page.goto(`${origin}/library/universes/${id}`);
    const dialog = page.locator('[data-guided-dialog]');
    for (const [step, tab, label, artifact] of [
      ['Lorebook', 'Lorebook', 'Save as library lorebook', lorebook],
      ['Character', 'Characters', 'Save as library character', character],
    ] as const) {
      // The library has a tab with the name "Characters" too; the editor comes after it.
      await page.getByRole('tab', { name: tab, exact: true }).last().click();
      await page.locator(`section[data-universe-tab="${tab.toLowerCase()}"] [data-guided-add]`).click();
      stub.enqueue({ steps: [{ kind: 'text', text: JSON.stringify(artifact) }, { kind: 'done' }] });
      await page.locator('[data-guided-brief]').fill(`make the ${step}`);
      await expect(page.locator('[data-guided-sources]')).toHaveCount(step === 'Lorebook' ? 1 : 0);
      if (step === 'Lorebook') {
        // The app server never reads pages of its own machine.
        await page.locator('[data-guided-page-url]').fill(`${origin}/`);
        await page.locator('[data-guided-read-page]').click();
        await expect(page.locator('[data-guided-page-error]')).toContainText('only public web addresses');
        await page.locator('[data-guided-add-text]').click();
        await page.locator('[data-guided-source-text]').fill('The guild takes a tenth of every cargo.');
      }
      await page.locator('[data-guided-generate]').click();
      const card = page.locator(`[data-guided-request-kind="${step.toLowerCase()}"]`);
      await expect(card).toHaveAttribute('data-guided-request-state', 'done');
      const sent = JSON.stringify(stub.requests.at(-1)?.body);
      expect(sent.includes('The guild takes a tenth of every cargo.')).toBe(step === 'Lorebook');
      await card.locator('[data-guided-card-accept]').click();
      await card.getByRole('button', { name: label }).click();
      await expect(card.locator('[data-guided-card-saved]')).toBeVisible();
      await page.locator('[data-guided-finish]').click();
      await expect(dialog).toHaveCount(0);
    }
    await page.locator('[data-footer-save]').first().click();

    await expect
      .poll(async () => {
        const saved = await apiOk<{ universe: { data: { lorebook?: { key: string }[]; characters?: { name: string }[] } } }>(
          page,
          'GET',
          `/universes/${id}`,
        );
        return [saved.universe.data.lorebook?.map((entry) => entry.key), saved.universe.data.characters?.map((row) => row.name)];
      })
      .toEqual([['Guild'], ['Mara']]);
    const books = await apiOk<{ lorebooks: { id: string }[] }>(page, 'GET', '/lorebooks');
    expect(books.lorebooks).toHaveLength(1);
    const { entries } = await apiOk<{ entries: { key: string }[] }>(page, 'GET', `/lorebooks/${books.lorebooks[0]!.id}/entries`);
    expect(entries.map((entry) => entry.key)).toEqual(['Guild']);
    const { characters } = await apiOk<{ characters: { name: string }[] }>(page, 'GET', '/characters');
    expect(characters.some((sheet) => sheet.name.endsWith('Mara'))).toBe(true);
  });
});

test('a scenario renamed in the editor keeps its chats, also one that is open', async ({ page, context }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const { universe } = await apiOk<{ universe: { id: string } }>(page, 'POST', '/universes', {
      body: { name: 'Pier', data: { scenarios: [{ name: 'Docks', greetings: ['Gulls cry.'] }] } },
    });
    const { chat } = await apiOk<{ chat: ChatSummary }>(page, 'POST', '/chats', {
      body: { name: 'At the pier', universe_id: universe.id, scenario: 'Docks', connection_id: world.connectionId, promptbook_refs: [] },
    });
    await gotoChat(page, origin, chat.id);
    const editor = await context.newPage();
    await editor.goto(`${origin}/library/universes/${universe.id}`);
    await editor.getByRole('tab', { name: 'Scenarios', exact: true }).click();
    await editor.locator('[data-universe-scenario-name="0"]').fill('Old harbor');
    await editor.locator('[data-footer-save]').first().click();

    // The open chat learns of it by itself.
    await page.locator('[data-chat-menu-trigger]').click();
    await expect(page.getByRole('menu').getByText('Old harbor')).toBeVisible();
    await page.getByRole('menuitem', { name: 'Change scenario' }).click();
    const dialog = page.getByRole('dialog', { name: 'Change scenario' });
    await expect(dialog.locator('[data-chat-scenario-select]')).toContainText('Old harbor');
    await expect(dialog.locator('[data-chat-scenario-gone]')).toHaveCount(0);
    const state = await apiOk<{ rows: ChatRow[]; settings: { values: { scenario: string } } }>(page, 'GET', `/chats/${chat.id}/state`);
    expect(state.settings.values.scenario).toBe('Old harbor');
    expect(state.rows.map((row) => row.text)).toEqual(['Gulls cry.']);
    await editor.goto(`${origin}/`);
    await expect(editor.getByText('Old harbor').first()).toBeVisible();
    const card = await apiOk<{ universe: { data: unknown } }>(page, 'GET', `/universes/${universe.id}`);
    expect(card.universe.data).toMatchObject({ scenarios: [{ name: 'Old harbor', greetings: ['Gulls cry.'] }] });
  });
});

test('guided rewrite replaces one greeting, and a guided entry joins a library and a chat lorebook', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const profile = await apiOk<{ revision: number }>(page, 'GET', '/profile/config');
    await apiOk(page, 'PATCH', '/profile/config', {
      body: { expected_revision: profile.revision, patch: { 'guided.connection_id': world.connectionId } },
    });
    const dialog = page.locator('[data-guided-dialog]');
    const generate = async (brief: string, artifact: unknown): Promise<string> => {
      stub.enqueue({ steps: [{ kind: 'text', text: JSON.stringify(artifact) }, { kind: 'done' }] });
      await page.locator('[data-guided-brief]').fill(brief);
      await page.locator('[data-guided-generate]').click();
      await expect(page.locator('[data-guided-request]').last()).toHaveAttribute('data-guided-request-state', 'done');
      return JSON.stringify(stub.requests.at(-1)?.body);
    };

    // A greeting: the original stays until the draft is taken and the card saved.
    const created = await apiOk<{ universe: { id: string } }>(page, 'POST', '/universes', {
      body: {
        name: 'Harbor',
        data: { scenarios: [{ name: 'Docks', instruction: 'Night.', greetings: ['First opening.', 'Second opening.'] }] },
      },
    });
    const id = created.universe.id;
    await page.goto(`${origin}/library/universes/${id}`);
    await page.getByRole('tab', { name: 'Scenarios', exact: true }).click();
    await page.getByRole('button', { name: '2. Second opening.' }).click();
    await page.locator('[data-universe-greeting-rewrite="0:1"]').click();
    await expect(page.locator('[data-guided-rewrite-original]')).toHaveText('Second opening.');
    const sent = await generate('make it a storm', { greetings: ['The storm breaks.'] });
    expect(sent).toContain('rewrite_greeting');
    expect(sent).toContain('Second opening.');
    await page.locator('[data-guided-finish]').click();
    await expect(dialog).toHaveCount(0);
    const greetings = async () =>
      (
        await apiOk<{ universe: { data: { scenarios: { greetings: string[] }[] } } }>(page, 'GET', `/universes/${id}`)
      ).universe.data.scenarios[0]!.greetings;
    expect(await greetings()).toEqual(['First opening.', 'Second opening.']);
    await page.locator('[data-footer-save]').first().click();
    await expect.poll(greetings).toEqual(['First opening.', 'The storm breaks.']);

    // One entry, into a lorebook of the library and into one of a chat.
    const entry = (key: string) => ({ key, spec: { description: `${key} is old.`, match: { keyword: { list: [key] } } } });
    const book = await apiOk<{ lorebook: { id: string } }>(page, 'POST', '/lorebooks', { body: { name: 'Coast' } });
    const keys = async (path: string) =>
      (await apiOk<{ entries: { key: string }[] }>(page, 'GET', path)).entries.map((item) => item.key);
    await page.goto(`${origin}/library/lorebooks/${book.lorebook.id}`);
    await page.locator('[data-lorebook-entry-guided]').click();
    await generate('the lighthouse', entry('Lighthouse'));
    const bookPath = `/lorebooks/${book.lorebook.id}/entries`;
    expect(await keys(bookPath)).toEqual([]);
    await page.locator('[data-guided-finish]').click();
    await expect(dialog).toHaveCount(0);
    expect(await keys(bookPath)).toEqual(['Lighthouse']);
    await expect(page.getByText('Lighthouse', { exact: true }).first()).toBeVisible();

    await gotoChat(page, origin, world.chatId);
    await page.getByRole('button', { name: 'Open Lore' }).click();
    await page.locator('[data-lore-open-lorebooks]').click();
    await page.locator('[data-lorebooks-select="chat"]').click();
    await page.locator('[data-lorebooks-guided-add]').click();
    const chatSent = await generate('a drowned bell', entry('Drowned bell'));
    expect(chatSent).toContain('the lorebook of this chat');
    await page.locator('[data-guided-finish]').click();
    await expect(dialog).toHaveCount(0);
    await expect
      .poll(() => keys(`/chats/${world.chatId}/lorebook`))
      .toEqual(['Drowned bell']);
  });
});

test('a draft fills the box without sending, and a hidden message reaches no model', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const answer = (text: string) => stub.enqueue({ steps: [{ kind: 'text', text }, { kind: 'done' }] });
    const box = page.getByRole('textbox', { name: 'Message text' });
    const sent = () => JSON.stringify(stub.requests.at(-1)?.body?.messages ?? []);

    await gotoChat(page, origin, world.chatId);
    answer('The vault door stands open.');
    await sendChatMessage(page, 'I reach the vault.');
    await waitForRows(page, world.chatId, 2);
    const reply = page.locator('[data-row-id][data-role="assistant"]').last();
    await expect(reply.getByRole('button', { name: 'Edit message' })).toBeEnabled();

    // The typed words guide the draft and stay one click away.
    answer('"Careful," I whisper, and lift the lantern.');
    await box.fill('careful, lantern');
    await page.locator('[data-composer-draft]').click();
    await expect(box).toHaveValue('"Careful," I whisper, and lift the lantern.');
    expect(sent()).toContain('careful, lantern');
    expect(sent()).toContain('The vault door stands open.');
    await page.locator('[data-draft-swap]').click();
    await expect(box).toHaveValue('careful, lantern');
    await page.locator('[data-draft-swap]').click();
    await expect(box).toHaveValue('"Careful," I whisper, and lift the lantern.');
    expect(await getChatRows(page, world.chatId)).toHaveLength(2);

    // Hidden: marked on screen, gone from the next prompt.
    await reply.getByRole('button', { name: 'More message actions' }).click();
    await page.getByRole('menuitem', { name: 'Hide from prompt' }).click();
    await expect(reply.getByText('Hidden from prompt')).toBeVisible();
    await expect(page.getByRole('button', { name: 'Continue', exact: true })).toHaveCount(0);
    answer('Dust falls.');
    await page.locator('[data-composer-primary]').click();
    await waitForRows(page, world.chatId, 4);
    await expect(page.locator('[data-draft-notice]')).toHaveCount(0);
    expect(sent()).toContain('lift the lantern');
    expect(sent()).not.toContain('The vault door stands open.');

    // Shown again after a reload, and back in the prompt.
    await page.reload({ waitUntil: 'domcontentloaded' });
    const first = page.locator('[data-row-id][data-role="assistant"]').first();
    await expect(first.getByText('Hidden from prompt')).toBeVisible();
    await first.getByRole('button', { name: 'More message actions' }).click();
    await page.getByRole('menuitem', { name: 'Show to the model again' }).click();
    await expect(first.getByText('Hidden from prompt')).toHaveCount(0);
    answer('Silence.');
    await sendChatMessage(page, 'I wait.');
    await waitForRows(page, world.chatId, 6);
    expect(sent()).toContain('The vault door stands open.');
  });
});

test('deleting everything after a message takes the chat back to it', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const say = async (text: string, reply: string, rows: number) => {
      stub.enqueue({ steps: [{ kind: 'text', text: reply }, { kind: 'done' }] });
      await sendChatMessage(page, text);
      await waitForRows(page, world.chatId, rows);
    };
    await gotoChat(page, origin, world.chatId);
    await say('I reach the vault.', 'The vault door stands open.', 2);
    await say('I ring the bell.', 'The bell wakes the drowned.', 4);
    await say('I run.', 'The drowned follow.', 6);

    const replies = page.locator('[data-row-id][data-role="assistant"]');
    await expect(replies.last().getByRole('button', { name: 'Edit message' })).toBeEnabled();
    await replies.first().getByRole('button', { name: 'More message actions' }).click();
    await page.getByRole('menuitem', { name: 'Delete everything after this' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toContainText('Deletes the 4 messages after this one.');
    await dialog.locator('[data-confirm-dialog-confirm]').click();
    await expect(dialog).toHaveCount(0);
    await expect(page.locator('[data-row-id][data-role]')).toHaveCount(2);
    expect(await getChatRows(page, world.chatId)).toHaveLength(2);

    await say('I look inside.', 'Dust falls.', 4);
    const sent = JSON.stringify(stub.requests.at(-1)?.body?.messages ?? []);
    expect(sent).toContain('The vault door stands open.');
    expect(sent).not.toContain('drowned');
  });
});

test('reading aloud: voices, parts in order, stop, and new replies only where they were sent', async ({
  page,
}) => {
  await stubBrowserVoices(page);
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    // An API of its own: the seeded one allows a single call at a time.
    const { api } = await apiOk<{ api: { id: string } }>(page, 'POST', '/apis', {
      body: {
        name: 'Voice API',
        protocol: 'openai',
        base_url: `${stub.url}/v1`,
        endpoint_mode: 'api',
        auth_mode: 'bearer',
        secret_name: 'skprov',
      },
    });
    const say = async (text: string): Promise<void> => {
      stub.enqueue({ steps: [{ kind: 'text', text }, { kind: 'done' }] });
      await sendChatMessage(page, 'Go on.');
    };
    const last = page.locator('[data-row-id][data-role="assistant"]').last();
    const inputs = () => stub.spoken.map(({ input, voice }) => [input, voice]);
    const readNewReplies = async (next: 'On' | 'Off'): Promise<void> => {
      const item = page.getByRole('menuitem', { name: 'Read new replies aloud' });
      await page.locator('[data-composer-overflow]').click();
      await item.click();
      // Leaving the page before the switch is stored would lose it.
      await page.locator('[data-composer-overflow]').click();
      await expect(item).toContainText(next);
      await page.keyboard.press('Escape');
      await expect(item).toHaveCount(0);
    };

    // Without a speech connection the browser reads, and the server hears nothing of it.
    await gotoChat(page, origin, world.chatId);
    await say('Before any voice.');
    await expect(last.getByRole('button', { name: 'Edit message' })).toBeEnabled();
    await last.getByRole('button', { name: 'Read aloud' }).click();
    await expect(last.locator('[data-reading="playing"]')).toBeVisible();
    await expect(last.locator('[data-reading]')).toHaveCount(0);
    expect(await saidByBrowser(page)).toEqual([['Before any voice.', 'Ada']]);
    // So does a new reply, once it is there in full.
    await readNewReplies('On');
    await say('A gull lands.');
    await expect.poll(async () => (await saidByBrowser(page)).at(-1)).toEqual(['A gull lands.', 'Ada']);
    await expect(last.locator('[data-reading]')).toHaveCount(0);
    await readNewReplies('Off');
    expect(stub.spoken).toHaveLength(0);

    // The connection, its voice, and the default role are set on screen.
    await page.goto(`${origin}/connections/connections`);
    await page.locator('[data-connections-create="connection"]').click();
    const editor = page.locator('[data-connection-editor]');
    await editor.locator('[data-connection-name]').fill('Voices');
    await editor.locator('[data-connection-type]').click();
    await page.getByRole('option', { name: 'Speech' }).click();
    await expect(editor.locator('[data-connection-context-size]')).toHaveCount(0);
    await editor.locator('[data-connection-api-id]').click();
    await page.getByRole('option', { name: 'Voice API' }).click();
    await editor.locator('[data-connection-model]').locator('input').or(editor.locator('input[data-connection-model]')).fill('kokoro');
    await editor.locator('[data-connection-voice]').fill('sky');
    const speed = editor.getByRole('spinbutton', { name: 'Speed' });
    await speed.fill('1.25');
    await speed.blur();
    await page.locator('[data-footer-save]').click();
    const speechConnection = async () =>
      (
        await apiOk<{ connections: { id: string; type: string; api_id: string; options: unknown }[] }>(page, 'GET', '/connections')
      ).connections.find((entry) => entry.type === 'tts');
    await expect.poll(speechConnection).toMatchObject({ api_id: api.id, options: { voice: 'sky', speed: 1.25 } });

    // Test speaks with the voice in the field; hearing it again is free.
    await editor.locator('[data-connection-voice]').fill('te');
    await page.getByRole('option', { name: 'teller' }).click();
    await editor.locator('[data-connection-test-sentence]').fill('Is this on?');
    await page.locator('[data-editor-test]').click();
    const again = editor.getByRole('button', { name: 'Hear this voice again' });
    await again.click();
    await expect(editor.locator('[data-voice-preview-status="playing"]')).toBeVisible();
    await expect(again).toBeVisible();
    expect(stub.spoken.splice(0)).toMatchObject([
      { model: 'kokoro', input: 'Is this on?', voice: 'teller', speed: 1.25 },
    ]);

    // Stopping one that is still being made ends the call.
    stub.limitSpeech(0);
    await editor.locator('[data-connection-voice]').fill('gull');
    await editor.getByRole('button', { name: /paid call/ }).click();
    await expect.poll(() => stub.spoken.length).toBe(1);
    await editor.getByRole('button', { name: 'Stop the voice' }).click();
    await expect.poll(() => stub.spoken[0]?.hungUp).toBe(true);
    stub.limitSpeech(99);
    stub.spoken.splice(0);
    await editor.locator('[data-connection-voice]').fill('sky');

    await page.goto(`${origin}/connections/defaults`);
    await page.locator('[data-profile-input="speech.connection_id"]').click();
    await page.getByRole('option', { name: /Voices/ }).click();
    await page.locator('[data-footer-save]').click();
    await expect(page.locator('[data-footer-save]')).toBeDisabled();
    await page.goto(`${origin}/settings/new-chats`);
    await page.locator('[data-profile-input="speech.narrator_voice"]').fill('teller');
    await page.locator('[data-footer-save]').click();
    await expect
      .poll(async () => (await apiOk<{ values: { speech?: unknown } }>(page, 'GET', '/profile/config')).values.speech)
      .toMatchObject({ connection_id: (await speechConnection())!.id, narrator_voice: 'teller' });

    // The card's own voice speaks the dialogue.
    await page.goto(`${origin}/library/universes/${world.universeId}`);
    await page.locator('[data-universe-voice]').fill('gull');
    await page.locator('[data-footer-save]').click();
    await expect(page.locator('[data-footer-save]')).toHaveAttribute('data-dirty', 'false');

    // The chat is older than the defaults and keeps what it holds until told otherwise.
    await gotoChat(page, origin, world.chatId);
    const chatSettings = await openChatSettings(page);
    await chatSettings.getByRole('button', { name: 'Use current defaults' }).click();
    await expect(chatSettings.locator('[data-chat-settings-defaults]')).toHaveCount(0);
    await expect(chatSettings.locator('[data-auto-save]')).toHaveAttribute('data-state', 'saved');
    await page.keyboard.press('Escape');
    await expect(chatSettings).toBeHidden();
    await say('She turns. "Stay close to me." Then she runs.');
    await expect(last).toContainText('she runs');
    expect(stub.spoken).toHaveLength(0);
    stub.limitSpeech(1);
    await last.getByRole('button', { name: 'Read aloud' }).click();
    await expect(last.locator('[data-reading="playing"]')).toBeVisible();
    // The second part is not made yet: it waits, then goes on by itself.
    await expect(last.locator('[data-reading="loading"]')).toBeVisible();
    stub.limitSpeech(99);
    await expect(last.locator('[data-reading]')).toHaveCount(0);
    expect(inputs()).toEqual([
      ['She turns.', 'teller'],
      ['"Stay close to me."', 'gull'],
      ['Then she runs.', 'teller'],
    ]);
    expect(stub.spoken[0]).toMatchObject({ model: 'kokoro', speed: 1.25 });

    // Again costs nothing.
    await last.getByRole('button', { name: 'Read aloud' }).click();
    await expect(last.locator('[data-reading="playing"]')).toBeVisible();
    await expect(last.locator('[data-reading]')).toHaveCount(0);
    expect(stub.spoken).toHaveLength(3);

    // Stop ends the making of more, and a reply does not wait for speech.
    await say('One goes first. "Two is next." Three follows. "Four ends it."');
    await expect(last).toContainText('Four ends it');
    stub.limitSpeech(4);
    await last.getByRole('button', { name: 'Read aloud' }).click();
    await expect.poll(() => stub.spoken.length).toBe(5);
    await say('A reply in the meantime.');
    await expect(last).toContainText('in the meantime');
    await page.getByRole('button', { name: 'Stop reading aloud' }).click();
    await expect(page.locator('[data-reading]')).toHaveCount(0);
    await expect
      .poll(async () => (await getChatState(page, world.chatId)).jobs.filter((job) => job.state === 'running').length)
      .toBe(0);
    stub.limitSpeech(99);
    expect(stub.spoken).toHaveLength(5);

    // New replies are read in the window that sent the message only.
    await readNewReplies('On');
    const peer = await page.context().newPage();
    await gotoChat(peer, origin, world.chatId);
    await peer.evaluate(() => {
      const seen = window as unknown as { read: number };
      seen.read = 0;
      new MutationObserver(() => {
        if (document.querySelector('[data-reading]')) seen.read += 1;
      }).observe(document.body, { subtree: true, childList: true, attributes: true });
    });
    await say('"The gulls are back."');
    await expect(last.locator('[data-reading="playing"]')).toBeVisible();
    await expect(last.locator('[data-reading]')).toHaveCount(0);
    expect(inputs().at(-1)).toEqual(['"The gulls are back."', 'gull']);
    await expect(peer.getByText('The gulls are back.')).toBeVisible();
    expect(await peer.evaluate(() => (window as unknown as { read: number }).read)).toBe(0);
  });
});

test('choices and tracked state: turned on in chat settings, answered by button, live in the State panel', async ({
  page,
}, testInfo) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await page.setViewportSize({ width: 1700, height: 950 });
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    type Universe = { id: string; name: string; revision: number; data: Record<string, any> };
    const templates = await apiOk<{ universes: { name: string }[] }>(page, 'GET', '/library/templates');
    const adventure = templates.universes.find((card) => card.name.includes('Adventure'))!.name;
    await apiOk(page, 'POST', '/library/templates/import', { body: { universes: [adventure], characters: [], mode: 'skip' } });
    const shipped = (await apiOk<{ universes: Universe[] }>(page, 'GET', '/universes')).universes.find(
      (card) => card.name.includes('Adventure'),
    )!;
    const { universe } = await apiOk<{ universe: Universe }>(page, 'GET', `/universes/${shipped.id}`);
    expect(universe.data.extensions).toHaveLength(1);
    // The smoke world keeps its own scene and takes over what the shipped card tracks.
    const own = (await apiOk<{ universe: Universe }>(page, 'GET', `/universes/${world.universeId}`)).universe;
    await apiOk(page, 'PUT', `/universes/${own.id}`, {
      body: {
        name: own.name,
        expected_revision: own.revision,
        data: { ...own.data, extensions: universe.data.extensions },
      },
    });

    await gotoChat(page, origin, world.chatId);
    await openChatSettings(page);
    await page.locator('[data-chat-settings-dialog]').getByRole('tab', { name: 'Prompts' }).click();
    await page.locator('[data-prompts-add]').click();
    await page.getByRole('option', { name: /Choices/ }).click();
    await expect
      .poll(async () => JSON.stringify(await apiOk(page, 'GET', `/chats/${world.chatId}/settings`)))
      .toContain('"choices"');
    await gotoChat(page, origin, world.chatId);

    const reply = (text: string): void =>
      stub.enqueue({ steps: [{ kind: 'text', text }, { kind: 'done' }] });
    const choices = page.locator('[data-turn-choice]');
    const composer = page.getByRole('textbox', { name: 'Message text' });
    // The card has an open display, so the panel is there without a click.
    const panel = page.locator('[data-state-panel]');
    await expect(panel.locator('[data-state-empty]')).toBeVisible();

    reply(
      'The pier creaks under you.\n<db>/status hero set {"health": 7, "place": "The old pier", "goal": "Find the smuggler", "items": ["lantern", "rope"]}</db>\n<choices>\n1. Follow the wet footprints\n2. Call out to the boat and offer the captain a fair price for passage before the tide turns\n3. Wait <img src=x onerror=alert(1)>\n</choices>',
    );
    await sendChatMessage(page, 'I look around.');
    await expect(choices).toHaveText([
      'Follow the wet footprints',
      /^Call out to the boat/,
      'Wait <img src=x onerror=alert(1)>',
    ]);
    await expect(page.locator('[data-row-id][data-role="assistant"]').last()).not.toContainText('health');
    await expect(panel.locator('[data-state-field="health"]')).toContainText('7 / 10');
    await expect(panel.locator('[data-state-field="items"]')).toContainText('lantern');
    await page.screenshot({ path: testInfo.outputPath('wide.png') });

    // A card's button and the pencil only write; the draft survives a choice.
    await panel.getByRole('button', { name: 'Check my things' }).click();
    await expect(composer).toHaveValue('I check what I carry: lantern, rope.');
    await page.locator('[data-turn-choice-edit]').first().click();
    await expect(composer).toHaveValue('I check what I carry: lantern, rope.\nFollow the wet footprints');
    reply('They end at a hatch.\n<db>/status hero set {"health": 4, "place": "The hatch"}</db>');
    await choices.first().click();
    await expect(page.getByText('They end at a hatch.')).toBeVisible();
    await expect(choices).toHaveCount(0);
    await expect(composer).toHaveValue(/lantern, rope/);
    await expect(panel.locator('[data-state-field="health"]')).toContainText('4 / 10');
    const rows = await getChatRows(page, world.chatId);
    expect(rows.at(-2)).toMatchObject({ role: 'user', text: 'Follow the wet footprints' });

    // A command changes both the same way, and a narrow screen keeps them.
    await composer.fill('/choices Lift the hatch | Listen first');
    await page.keyboard.press('Escape');
    await page.locator('[data-composer-primary]').click();
    await expect(choices).toHaveText(['Lift the hatch', 'Listen first']);
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(choices.first()).toBeInViewport();
    expect((await choices.first().boundingBox())!.height).toBeGreaterThanOrEqual(24);
    await page.screenshot({ path: testInfo.outputPath('narrow.png') });
    await page.reload();
    await expect(choices).toHaveCount(2);
  });
});

test('State displays: put in another order, and each in its own live window', async ({ page, context }, testInfo) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    const shot = (target: Page, name: string) => target.screenshot({ path: testInfo.outputPath(`${name}.png`) });
    await page.setViewportSize({ width: 1700, height: 950 });
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const card = readFileSync(join(process.env.SMOKE_REAL_DEFAULTS!, 'universe-custom-layout.jsonc'), 'utf8');
    const imported = await apiOk<{ results: { id: string }[] }>(page, 'POST', '/bundles/import', {
      body: { mode: 'skip', text: card },
    });
    const universeId = imported.results[0]!.id;
    const chat = await createSmokeChat(page, { ...world, universeId }, 'North to Vell');

    await gotoChat(page, origin, chat.id);
    const reply = (text: string): void => stub.enqueue({ steps: [{ kind: 'text', text }, { kind: 'done' }] });
    reply(
      'The gate shuts behind you.\n<log>\nroad | miles +6\nMira | hp -4\nMira | + lantern\njob | Find the ferryman | 1/3 | Nobody at the inn has seen him.\n</log>',
    );
    await sendChatMessage(page, 'We set out.');
    const panel = page.locator('[data-state-panel]');
    const titles = panel.locator('[data-state-toggle]');
    await expect(titles).toHaveText(['Journey', 'Travelers', 'Jobs']);
    await expect(page.locator('[data-composer-primary]')).toHaveText('Send');
    await shot(page, 'panel');

    // Dragged, then moved from the menu; a reload and another chat keep it.
    const items = panel.locator('[data-state-section]');
    const grip = (await items.nth(2).locator('[data-drag-grip]').boundingBox())!;
    const first = (await items.nth(0).boundingBox())!;
    await page.mouse.move(grip.x + 6, grip.y + 10);
    await page.mouse.down();
    await page.mouse.move(grip.x + 20, grip.y - 20, { steps: 4 });
    await page.mouse.move(first.x + 60, first.y + 8, { steps: 6 });
    await page.mouse.move(first.x + 62, first.y + 8);
    await expect(panel.locator('[data-drop]')).toBeVisible();
    await shot(page, 'dragging');
    await page.mouse.up();
    await expect(titles).toHaveText(['Jobs', 'Journey', 'Travelers']);
    await items.nth(2).locator('[data-state-menu]').click();
    await expect(page.getByRole('menuitem', { name: "Use the card's order" })).toBeEnabled();
    await shot(page, 'menu');
    await page.keyboard.press('Escape');
    await items.nth(2).locator('[data-drag-grip]').click();
    await page.getByRole('menuitem', { name: 'Move up' }).click();
    await expect(titles).toHaveText(['Jobs', 'Travelers', 'Journey']);
    await page.reload();
    await expect(titles).toHaveText(['Jobs', 'Travelers', 'Journey']);

    const popOut = async (title: string): Promise<Page> => {
      const opened = context.waitForEvent('page');
      await panel.getByRole('button', { name: `Pop out ${title}` }).click();
      return opened;
    };
    const travelers = await popOut('Travelers');
    const journey = await popOut('Journey');
    await expect(travelers.getByRole('heading', { level: 1 })).toHaveText('Travelers - North to Vell');
    await expect(travelers).toHaveTitle('Travelers - North to Vell');
    await expect(journey.locator('[data-state-panel]')).toContainText('6 of 40 miles');
    await expect(travelers.locator('[data-state-panel]')).not.toContainText('miles');
    await expect(panel.locator('[data-state-popped]')).toHaveCount(2);
    await expect(titles).toHaveText(['Jobs']);
    await shot(page, 'popped');
    await shot(travelers, 'window-travelers');
    await shot(journey, 'window-journey');

    // A reply shows in the windows, and an edit in a window reaches the server.
    reply('Rain comes in.\n<log>\nroad | miles +5\nMira | hp -3\n</log>');
    await sendChatMessage(page, 'On we go.');
    await expect(journey.locator('[data-state-panel]')).toContainText('11 of 40 miles');
    await expect(travelers.locator('[data-state-field="hp"]')).toContainText('13');
    await travelers.locator('[data-state-field="hp"] [data-state-edit]').click();
    await travelers.locator('[data-state-field="hp"] input').fill('5');
    await travelers.keyboard.press('Enter');
    await expect(travelers.locator('[data-state-field="hp"]')).toContainText('5');
    await expect(travelers.locator('[data-state-save-error]')).toHaveCount(0);
    await page.locator('[data-theme-toggle]').click();
    await page.locator('[data-themes]').getByText('Dark', { exact: true }).click();
    await page.keyboard.press('Escape');
    await expect(travelers.locator('html')).toHaveClass(/dark/);
    await shot(page, 'dark');
    await shot(travelers, 'window-dark');

    // Both ways back: from the panel, and from the window itself.
    const closed = travelers.waitForEvent('close');
    await items.filter({ hasText: 'Travelers' }).locator('[data-state-dock]').click();
    await closed;
    await expect(titles).toHaveText(['Jobs', 'Travelers']);
    await expect(panel.locator('[data-state-field="hp"]')).toContainText('5');
    const docked = journey.waitForEvent('close');
    await journey.locator('[data-window-dock]').click();
    await docked;
    await expect(titles).toHaveText(['Jobs', 'Travelers', 'Journey']);

    // The window stays with its chat when the page leaves it, and says when it is deleted.
    const kept = await popOut('Journey');
    await expect(kept.locator('[data-state-panel]')).toContainText('11 of 40 miles');
    await page.goto(`${origin}/`);
    await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
    await expect(kept.locator('[data-state-panel]')).toContainText('11 of 40 miles');
    const { chat: now } = await apiOk<{ chat: ChatSummary }>(page, 'GET', `/chats/${chat.id}`);
    await apiOk(page, 'DELETE', `/chats/${chat.id}`, { body: { expected_revision: now.revision } });
    await expect(kept.locator('[data-popout-chat-deleted-notice]')).toBeVisible();
  });
});

test('pop-out windows open where they were left, on another screen once the browser allows it', async () => {
  test.skip(process.platform === 'linux', 'Chrome without a display has no second screen there and places windows lower');
  const browser = await chromium.launch({
    channel: 'chromium',
    args: ['--screen-info={0,0 1600x900}{1600,0 1600x900}'],
  });
  try {
    await withRealEnvironment(async ({ stub, origin }) => {
      const context = await browser.newContext({ viewport: null });
      context.setDefaultTimeout(15_000);
      const page = await context.newPage();
      await setupAccountViaApi(page, origin);
      const world = await seedStubWorld(page, stub);
      await gotoChat(page, origin, world.chatId);
      const popOut = async (): Promise<Page> => {
        const popup = await popOutPanelTab(page, 'left');
        await expect(popup.getByRole('button', { name: 'Close', exact: true })).toBeVisible();
        return popup;
      };
      const place = (popup: Page) => popup.evaluate(() => [window.screenX, window.screenY]);
      const spot = () => page.evaluate(() => localStorage.getItem('chronicles-window-spots') ?? '');
      const close = async (popup: Page): Promise<void> => {
        const closed = popup.waitForEvent('close');
        await popup.getByRole('button', { name: 'Close', exact: true }).click();
        await closed;
      };

      await openPanelTab(page, 'left', 'chat.lore', 'Lore');
      let popup = await popOut();
      await popup.evaluate(() => {
        window.resizeTo(700, 600);
        window.moveTo(240, 130);
      });
      await expect.poll(spot).toContain('"left":240,"top":130');
      const width = await popup.evaluate(() => window.innerWidth);
      await expect.poll(spot).toContain(`"width":${width}`);
      await close(popup);
      popup = await popOut();
      expect(await place(popup)).toEqual([240, 130]);
      expect(await popup.evaluate(() => window.innerWidth)).toBe(width);
      await close(popup);

      // A spot on the second screen: in view on this one until it is allowed.
      await page.evaluate(() =>
        localStorage.setItem('chronicles-window-spots', '{"chat.lore":{"left":1900,"top":150,"width":600,"height":500}}'),
      );
      popup = await popOut();
      expect((await place(popup))[0]).toBeLessThan(1600);
      const offer = page.getByRole('button', { name: 'Allow', exact: true });
      await expect(offer).toBeVisible();
      const cdp = await browser.newBrowserCDPSession();
      const { browserContextIds } = await cdp.send('Target.getBrowserContexts');
      for (const browserContextId of browserContextIds) {
        await cdp.send('Browser.grantPermissions', { origin, browserContextId, permissions: ['windowManagement'] });
      }
      await offer.click();
      await expect.poll(() => place(popup)).toEqual([1900, 150]);
      await close(popup);
      popup = await popOut();
      expect(await place(popup)).toEqual([1900, 150]);
      await close(popup);

      // That screen is gone: the window is in view, and the spot is kept for later.
      await page.evaluate(() =>
        localStorage.setItem('chronicles-window-spots', '{"chat.lore":{"left":9000,"top":150,"width":600,"height":500}}'),
      );
      popup = await popOut();
      expect((await place(popup))[0]).toBeLessThan(1600);
      await popup.waitForTimeout(1500);
      expect(await spot()).toContain('"left":9000');
    });
  } finally {
    await browser.close();
  }
});

test('someone alone copies the interface, opens it from then on, and gets back', async ({ page, browserName }) => {
  const { themes } = replaceableTheme();
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const choice = page.locator('[data-interface-choice]');

    // One interface: nothing to choose, and the bare address opens it.
    await page.goto(`${origin}/settings/appearance`);
    await expect(page).toHaveURL(`${origin}/nuxtui/settings/appearance`);
    await expect(page.locator('[data-appearance-text]')).toBeVisible();
    await expect(choice).toHaveCount(0);
    await page.locator('[data-density]').getByText('Compact').click();
    await expect.poll(() => page.evaluate(() => document.documentElement.style.getPropertyValue('--spacing'))).not.toBe('');

    // A copied folder can be chosen without a restart.
    const folder = installInterfaceCopy(themes, 'my-ui');
    await page.reload();
    await choice.locator('[data-interface-select]').click();
    await page.getByRole('option', { name: 'my-ui' }).click();
    await choice.locator('[data-interface-open]').click();
    await expect(page).toHaveURL(`${origin}/my-ui/`);
    await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
    // It has settings, a database and a sync worker of its own.
    expect(await page.evaluate(() => document.documentElement.style.getPropertyValue('--spacing'))).toBe('');
    const names = await page.evaluate(async () => (await indexedDB.databases()).map(({ name }) => name));
    expect(names).toEqual(expect.arrayContaining(['nuxtui-ui-v3', 'my-ui-ui-v3']));
    if (browserName === 'chromium') expect(await inSyncWorkers(page, 'self.name')).toContain('my-ui-sync');

    // Every address without an interface leads there, chats included.
    await page.goto(`${origin}/chat/${world.chatId}?turn=1`);
    await expect(page).toHaveURL(new RegExp(`^${origin}/my-ui/chat/${world.chatId}`));
    // The one that came with the app is always at its address.
    await page.goto(`${origin}/nuxtui/`);
    await expect(page.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
    await expect(page).toHaveURL(`${origin}/nuxtui/`);

    // The log in page is the chosen one's too, and logging out empties both.
    await page.getByRole('button', { name: 'Profile' }).click();
    await page.getByRole('menuitem', { name: 'Log out' }).click();
    await expect(page).toHaveURL(`${origin}/my-ui/login`);
    const left = await page.evaluate(
      () =>
        new Promise<number>((resolve, reject) => {
          const open = indexedDB.open('nuxtui-ui-v3');
          open.onerror = () => reject(open.error);
          open.onsuccess = () => {
            const count = open.result.transaction('chats').objectStore('chats').count();
            count.onsuccess = () => {
              open.result.close();
              resolve(count.result);
            };
          };
        }),
    );
    expect(left).toBe(0);
    await page.locator('input[name="username"]').fill(SMOKE_USERNAME);
    await page.locator('input[name="password"]').fill(SMOKE_PASSWORD);
    await page.getByRole('button', { name: 'Log in', exact: true }).click();
    await expect(page).toHaveURL(`${origin}/my-ui/`);

    // Its folder is gone: the shipped one opens and says so; a wrong build is named.
    rmSync(folder, { recursive: true });
    cpSync(join(themes, 'nuxtui'), join(themes, 'renamed'), { recursive: true });
    await page.goto(`${origin}/`);
    await expect(page).toHaveURL(`${origin}/nuxtui/`);
    await expect(page.getByText('Your interface "my-ui" is not available', { exact: true })).toBeVisible();
    await page.getByRole('button', { name: 'Keep this one' }).click();
    await expect.poll(async () => (await apiOk<{ chosen: string }>(page, 'GET', '/uis')).chosen).toBe('nuxtui');
    await page.goto(`${origin}/settings/appearance`);
    await expect(choice.locator('[data-interface-problem]')).toContainText('"renamed" cannot be used');
  }, { themes });
});

test('accounts land in their own interface; an administrator decides which there are', async ({ page, browser }) => {
  const { themes } = replaceableTheme();
  installInterfaceCopy(themes, 'my-ui');
  await withRealEnvironment(async ({ origin }) => {
    await setupAccountViaApi(page, origin);
    await apiOk(page, 'POST', '/admin/accounts', { body: { username: 'mara', password: SMOKE_PASSWORD } });
    const context = await browser.newContext();
    const other = await context.newPage();
    const signIn = async (): Promise<void> => {
      await other.locator('input[name="username"]').fill('mara');
      await other.locator('input[name="password"]').fill(SMOKE_PASSWORD);
      await other.getByRole('button', { name: 'Log in', exact: true }).click();
    };
    const logOut = async (): Promise<void> => {
      await other.getByRole('button', { name: 'Profile' }).click();
      await other.getByRole('menuitem', { name: 'Log out' }).click();
      await expect(other).toHaveURL(/\/login$/);
    };
    try {
      await other.goto(`${origin}/settings/appearance`);
      await expect(other).toHaveURL(/\/nuxtui\/login/);
      await signIn();
      await expect(other).toHaveURL(`${origin}/nuxtui/settings/appearance`);
      await apiOk(other, 'POST', '/library/templates/import', { body: { universes: [], characters: [], mode: 'skip' } });
      await other.reload();
      await other.locator('[data-interface-select]').click();
      await other.getByRole('option', { name: 'my-ui' }).click();
      await expect(other.locator('[data-interface-open]')).toBeVisible();
      await logOut();

      // The login page stays the administrator's; after it, each goes on to its own.
      await expect(other).toHaveURL(`${origin}/nuxtui/login`);
      await signIn();
      await expect(other).toHaveURL(`${origin}/my-ui/`);
      await logOut();
      // Opened at its own address, the shipped one stays: the way out of a broken one.
      await other.goto(`${origin}/nuxtui/`);
      await signIn();
      await expect(other.getByRole('heading', { name: 'Chats', exact: true })).toBeVisible();
      await expect(other).toHaveURL(`${origin}/nuxtui/`);

      await page.goto(`${origin}/server/system`);
      const section = page.locator('[data-admin-interfaces]');
      await section.locator('[data-interface="my-ui"]').getByRole('switch').click();
      await page.getByRole('button', { name: 'Save system settings' }).click();
      await expect(section).toContainText('Not offered');
      await expect.poll(async () => (await apiOk<{ uis: { id: string }[] }>(other, 'GET', '/uis')).uis.map(({ id }) => id)).toEqual(['nuxtui']);
      await other.goto(`${origin}/`);
      await expect(other).toHaveURL(`${origin}/nuxtui/`);
      await expect(other.getByText('Your interface "my-ui" is not available', { exact: true })).toBeVisible();
    } finally {
      await context.close();
    }
  }, { themes });
});

test('an administrator invites, watches, signs out, deactivates and deletes an account', async ({ page, browser }) => {
  // PICTURES=<folder> keeps a picture of each step.
  const picture = async (of: Page, name: string): Promise<void> => {
    if (!process.env.PICTURES) return;
    await of.waitForTimeout(500);
    await of.screenshot({ path: join(process.env.PICTURES, `${name}.png`) });
  };
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const other = await (await browser.newContext()).newPage();
    try {
      const openUsers = async (): Promise<void> => {
        await page.goto(`${origin}/server/users`);
        await expect(page.locator('[data-user-row]').first()).toBeVisible();
      };
      const row = page.locator('[data-user-row][data-username="mara"]');
      const dialog = page.getByRole('dialog');
      const confirm = dialog.locator('[data-confirm-dialog-confirm]');
      const signIn = async (password: string): Promise<void> => {
        await other.goto(`${origin}/login`);
        await other.locator('input[name="username"]').fill('mara');
        await other.locator('input[name="password"]').fill(password);
        await other.getByRole('button', { name: 'Log in', exact: true }).click();
      };
      const home = other.getByRole('heading', { name: 'Chats', exact: true });

      // Invite, and accept in another browser.
      await openUsers();
      await page.locator('[data-user-create]').click();
      await dialog.locator('[data-user-create-username]').fill('mara');
      await dialog.locator('[data-user-create-invite]').click();
      await picture(page, 'create');
      await dialog.locator('[data-user-create-submit]').click();
      const link = page.locator('[data-invite-url]');
      await expect(link).toHaveValue(new RegExp(`^${origin}/invite/`));
      await expect(page.locator('[data-invite-local]')).toBeVisible();
      await picture(page, 'invite');
      const invitation = await link.inputValue();
      await page.locator('[data-invite-close]').click();
      await expect(row.locator('[data-user-state="pending-invite"]')).toBeVisible();
      await other.goto(invitation);
      await other.locator('input[name="password"]').fill(SMOKE_PASSWORD);
      await other.locator('input[name="confirm-password"]').fill(SMOKE_PASSWORD);
      await other.locator('button[type="submit"]').click();
      // The new account is guided: who it plays, a connection that works, what it starts with.
      const forward = other.locator('[data-starter-submit]');
      await other.locator('[data-starter-persona-name]').fill('Mara');
      await other.getByRole('textbox', { name: 'Description' }).fill('A lighthouse keeper.');
      await forward.click();
      await other.locator('[data-api-provider]').click();
      await other.getByRole('option', { name: 'Other (OpenAI-compatible)' }).click();
      await other.locator('[data-starter-key]').fill('sk-prov');
      await other.locator('[data-api-base-url]').fill(`${stub.url}/v1`);
      await forward.click();
      await expect(forward).toHaveText('Save and test');
      await other.locator('input[data-connection-model], [data-connection-model] input').click();
      await other.getByRole('option').first().click();
      await forward.click();
      await expect(other.locator('[data-starter-library]')).toBeVisible();
      const config = await apiOk<{ values: { party: { user_character_id: string }; chat: { connection_id: string } } }>(
        other, 'GET', '/profile/config',
      );
      expect(config.values.party.user_character_id).not.toBe('');
      expect(config.values.chat.connection_id).not.toBe('');
      await other.locator('[data-starter]').getByRole('radio', { name: /^Nothing/ }).click();
      await forward.click();
      await expect(home).toBeVisible();

      // A reply under way shows as work of that account, without a word of it.
      const world = await seedStubWorld(other, stub);
      stub.enqueue({
        steps: [{ kind: 'text', text: 'Dark.' }, { kind: 'usage', prompt_tokens: 1200, completion_tokens: 300 }, { kind: 'done' }],
      });
      stub.enqueue({ steps: [{ kind: 'text', text: 'The lamp' }, { kind: 'hold' }] });
      await gotoChat(other, origin, world.chatId);
      await sendChatMessage(other, 'I look around.');
      await waitForRows(other, world.chatId, 2);
      await sendChatMessage(other, 'Light it.');
      await openUsers();
      await expect(row.locator('[data-user-figure="work"]')).toContainText('1 running');
      await expect(row.locator('[data-user-figure="active"]')).toContainText('Online now');
      await expect(row.locator('[data-user-figure="chats"]')).toContainText('1');
      await expect(row.locator('[data-user-figure="usage"]')).toContainText('1.5K tokens');
      await expect(page.locator('[data-load-figure="processor"]')).toContainText('%');
      await expect(page.locator('[data-admin-section="users"]')).not.toContainText('Smoke');
      await picture(page, 'users');

      // Signed out: the open window goes to the sign-in page by itself.
      await row.locator('[data-user-sign-out]').click();
      await picture(page, 'sign-out');
      await confirm.click();
      await expect(other).toHaveURL(/\/login/);
      await signIn(SMOKE_PASSWORD);
      await expect(home).toBeVisible();

      // A new password ends the sessions too, and the old one no longer works.
      await row.locator('[data-user-reset-action]').click();
      await dialog.locator('[data-user-reset-password]').fill(SMOKE_NEW_PASSWORD);
      await dialog.locator('[data-user-reset-submit]').click();
      await expect(dialog).toHaveCount(0);
      await expect(other).toHaveURL(/\/login/);
      await signIn(SMOKE_NEW_PASSWORD);
      await expect(home).toBeVisible();

      // Deactivated: signed out, nothing running, and no way in.
      await row.locator('[data-user-edit-action]').click();
      await picture(page, 'edit');
      await dialog.locator('[data-user-edit-active]').click();
      await dialog.locator('[data-user-edit-submit]').click();
      await expect(row.locator('[data-user-state="inactive"]')).toBeVisible();
      await expect(row.locator('[data-user-figure="work"]')).toHaveCount(0);
      await expect(other).toHaveURL(/\/login/);
      await signIn(SMOKE_NEW_PASSWORD);
      await expect(other.getByRole('alert').first()).toBeVisible();

      // Active again, with a window open, and deleted with everything.
      await row.locator('[data-user-edit-action]').click();
      await dialog.locator('[data-user-edit-active]').click();
      await dialog.locator('[data-user-edit-submit]').click();
      await expect(row.locator('[data-user-state="active"]')).toBeVisible();
      await signIn(SMOKE_NEW_PASSWORD);
      await expect(home).toBeVisible();
      await expect(row.locator('[data-user-sign-out]')).toBeVisible();
      await row.locator('[data-user-delete]').click();
      await expect(dialog).toContainText('1 chat');
      await picture(page, 'delete');
      await confirm.click();
      await expect(row).toHaveCount(0);
      await expect(other).toHaveURL(/\/login/);
      await page.getByRole('tab', { name: 'Audit', exact: true }).click();
      await expect(page.locator('[data-admin-section="audit"]')).toContainText('account_deleted');
      await picture(page, 'audit');
    } finally {
      await other.context().close();
    }
  });
});

test('the status button counts a running and a failed guided add until Activity was opened', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const profile = await apiOk<{ revision: number }>(page, 'GET', '/profile/config');
    await apiOk(page, 'PATCH', '/profile/config', {
      body: { expected_revision: profile.revision, patch: { 'guided.connection_id': world.connectionId } },
    });
    const ask = async (brief: string): Promise<void> => {
      await page.goto(`${origin}/library/universes/${world.universeId}`);
      await page.getByRole('tab', { name: 'Lorebook', exact: true }).last().click();
      await page.locator('section[data-universe-tab="lorebook"] [data-guided-add]').click();
      await page.locator('[data-guided-brief]').fill(brief);
      await page.locator('[data-guided-generate]').click();
    };
    const failed = page.locator('[data-status-failed]');
    const running = page.locator('[data-status-running]');

    stub.enqueue({ steps: [{ kind: 'http', status: 400, body: { error: { message: 'no' } } }] });
    await ask('a harbor');
    await expect(page.locator('[data-guided-request-state="error"]')).toBeVisible();
    stub.enqueue({ steps: [{ kind: 'text', text: '{' }, { kind: 'hold' }] });
    await ask('a market');
    await expect(page.locator('[data-guided-request-state="running"]')).toBeVisible();

    await page.goto(`${origin}/`);
    await expect(running).toContainText('1');
    await expect(failed).toContainText('1');
    if (process.env.PICTURES) await page.screenshot({ path: join(process.env.PICTURES, 'landing.png') });
    await page.goto(`${origin}/activity`);
    await expect(failed).toHaveCount(0);
    await expect(running).toContainText('1');
  });
});

test('a second model rewords each reply after it was shown, and compressed text is editable', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    const picture = async (name: string): Promise<void> => {
      if (process.env.PICTURES) await page.screenshot({ path: join(process.env.PICTURES, `${name}.png`) });
    };
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    const profile = await apiOk<{ revision: number }>(page, 'GET', '/profile/config');
    await apiOk(page, 'PATCH', '/profile/config', {
      body: { expected_revision: profile.revision, patch: { 'reword.connection_id': world.connectionId } },
    });
    const regex = await apiOk<{ revision: number; rules: { response: Array<{ id: string; enabled?: boolean }> } }>(
      page, 'GET', '/profile/regex',
    );
    for (const rule of regex.rules.response) if (rule.id === 'reword_replies') rule.enabled = true;
    await apiOk(page, 'PUT', '/profile/regex', { body: { expected_revision: regex.revision, rules: regex.rules } });

    const log = page.getByRole('log', { name: 'Chat history' });
    await gotoChat(page, origin, world.chatId);
    stub.enqueue(
      { steps: [{ kind: 'text', text: 'A shiver ran down her spine as the door creaked open.' }, { kind: 'done' }] },
      { steps: [{ kind: 'text', text: 'Her neck' }, { kind: 'hold' }, { kind: 'text', text: ' prickled. The door swung open.' }, { kind: 'done' }] },
    );
    await sendChatMessage(page, 'I open the door.');
    await expect(page.locator('[data-rewording]')).toBeVisible();
    await expect(log).toContainText('A shiver ran down her spine');
    await picture('rewording');
    stub.releaseAll();
    await expect(log).toContainText('Her neck prickled. The door swung open.');
    await expect(page.locator('[data-rewording]')).toHaveCount(0);
    await picture('reworded');

    // By hand, with a direction; the reply was reworded already, so this is a third text.
    stub.enqueue({ steps: [{ kind: 'text', text: 'The door opened.' }, { kind: 'done' }] });
    const reply = page.locator('[data-row-id]').last();
    await reply.getByRole('button', { name: 'More message actions' }).click();
    await picture('menu');
    await page.getByRole('menuitem', { name: 'Reword this reply' }).click();
    await page.locator('[data-reword-direction]').fill('Shorter');
    await picture('dialog');
    await page.getByRole('button', { name: 'Reword', exact: true }).click();
    await expect(log).toContainText('The door opened.');
    expect(JSON.stringify(stub.requests.at(-1)?.body?.messages)).toContain('goes against a rule above: Shorter');

    await reply.getByRole('button', { name: 'More message actions' }).click();
    await page.getByRole('menuitem', { name: 'Message info' }).click();
    const compressed = page.locator('[data-compressed-text]').last();
    await compressed.getByRole('button', { name: 'Write one' }).click();
    await compressed.locator('textarea').fill('Door open.');
    await compressed.getByRole('button', { name: 'Save' }).click();
    await expect(compressed.locator('[data-compressed-value]')).toHaveText('Door open.');
    await picture('compressed');
    if (process.env.PICTURES) {
      await page.goto(`${origin}/connections/defaults`);
      await page.getByText('Rewording', { exact: true }).first().scrollIntoViewIfNeeded();
      await picture('defaults');
    }
  });
});

/** Seconds of a quiet tone as a WAV file, the last of them silent. */
function toneWav(seconds: number, hertz: number): Buffer {
  const rate = 8000;
  const samples = Buffer.alloc(seconds * rate * 2);
  for (let i = 0; i < (seconds - 1) * rate; i += 1) samples.writeInt16LE(Math.round(6000 * Math.sin((i * hertz * 2 * Math.PI) / rate)), i * 2);
  const head = Buffer.alloc(44);
  head.write('RIFF', 0);
  head.writeUInt32LE(36 + samples.length, 4);
  head.write('WAVEfmt ', 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(rate, 24);
  head.writeUInt32LE(rate * 2, 28);
  head.writeUInt16LE(2, 32);
  head.writeUInt16LE(16, 34);
  head.write('data', 36);
  head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}

test('own tracks are measured, played by mood, and chosen by the reply', async ({ page }) => {
  await withRealEnvironment(async ({ stub, origin }) => {
    await setupAccountViaApi(page, origin);
    const world = await seedStubWorld(page, stub);
    await page.goto(`${origin}/library/music`);
    await page.locator('[data-own-music] input[type=file]').setInputFiles([
      { name: 'mood calm, Slow river.wav', mimeType: 'audio/wav', buffer: toneWav(6, 220) },
      { name: 'mood tense, Low strings.wav', mimeType: 'audio/wav', buffer: toneWav(6, 110) },
    ]);
    await expect(page.locator('[data-track]')).toHaveCount(2);
    // Measured as they are added: the tone ends a second before the file does.
    await expect
      .poll(async () => {
        const list = await apiOk<{ assets: { sound?: { seconds: number; ends: number } }[] }>(page, 'GET', '/music');
        return list.assets.map((asset) => asset.sound && Math.round(asset.sound.ends));
      })
      .toEqual([5, 5]);

    await gotoChat(page, origin, world.chatId);
    await page.locator('[data-composer-overflow]').click();
    await page.getByRole('menuitem', { name: 'Music', exact: true }).click();
    await page.locator('[data-music-mood="calm"]').click();
    await expect(page.locator('[data-music-track]')).toHaveText('Slow river');

    await page.getByRole('combobox', { name: 'Who chooses the music' }).click();
    await page.getByRole('option', { name: 'The story', exact: true }).click();
    await page.getByRole('button', { name: 'Close the player' }).click();
    stub.enqueue({ paceMs: 5, steps: [{ kind: 'text', text: 'Steps in the dark.<music>tense</music>' }, { kind: 'done' }] });
    await sendChatMessage(page, 'I listen.');
    const rows: ChatRow[] = await waitForRows(page, world.chatId, 2);
    expect(rows[1].text).toBe('Steps in the dark.');
    await page.locator('[data-composer-music]').click();
    await expect(page.locator('[data-music-track]')).toHaveText('Low strings');
  });
});
