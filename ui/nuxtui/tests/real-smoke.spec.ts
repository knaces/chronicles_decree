import { expect, test } from '@playwright/test';
import {
  apiExpect,
  apiOk,
  clickStop,
  countLoads,
  createSmokeChat,
  expectCommittedRowText,
  expectLivePartial,
  getChatState,
  gotoChat,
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
import type { ChatRow, ChatStateResponse, ChatSummary, JobResponse } from './real-smoke-helpers';

// Real-server cutover smoke gate (R3, D11): runs the production UI build
// against the built Go server with a fresh temp data dir per test and a local
// scripted OpenAI-compatible stub provider. Launch via `npm run smoke:real`
// from ui/nuxtui; not part of `npm run verify`. Predicate waits only, no fixed
// sleeps, one recorded run per cutover gate.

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
    await expect(dialog.locator('[data-chat-scenario-greeting]')).toHaveText('Gulls wake the pier.');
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

    await page.getByRole('button', { name: 'Expand right panel', exact: true }).click();
    const rightPanel = page.locator('[data-panel-side="right"]');
    await expect(rightPanel.locator('[data-context-panel]')).toBeVisible();
    const popupPromise = context.waitForEvent('page');
    // Compact panel chrome keeps Pop out inside the More-tabs menu.
    await rightPanel.locator('[data-panel-more]').click();
    await page.getByRole('menuitem', { name: 'Pop out', exact: true }).click();
    const popup = await popupPromise;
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
      'Generation is in progress. Deleting will stop the generation first.',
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
    await page.getByText('Smoke Chat', { exact: true }).click();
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
    await page.getByRole('link', { name: 'Library' }).first().click();
    await expect(page).toHaveURL(/\/library/);

    await startServer();
    for (const window of windows) {
      await expect(window.locator('[data-connection-bar]')).toHaveCount(0, { timeout: 40_000 });
    }
    for (const seen of bootScreens) expect(await seen()).toEqual([]);

    // Work resumes without a reload, with the draft intact.
    await page.getByRole('link', { name: 'Chats' }).first().click();
    await page.getByText('Smoke Chat', { exact: true }).click();
    await expect(page.locator('textarea').first()).toHaveValue('Unsent words');
    await sendChatMessage(page, 'Back again');
    await waitForRows(page, world.chatId, 2);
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
    const remote = origin.replace('127.0.0.1', 'chronicles.test');
    await loginViaUI(page, remote);
    expect(await page.evaluate(() => window.isSecureContext)).toBe(false);
    await gotoChat(page, remote, world.chatId);
    await sendChatMessage(page, 'Hello from another machine');
    await waitForRows(page, world.chatId, 2);
  });
});
