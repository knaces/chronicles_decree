import { expect } from '@playwright/test';
import type { APIRequestContext, Locator, Page } from '@playwright/test';
import {
  WHITE_CANVAS,
  contrastRatio,
  flattenBackground,
  parseCssColor,
  type Rgba,
} from '../src/design/contrast';

export const LOGIN_USERNAME = 'admin';
export const LOGIN_PASSWORD = 'admin';
export const FIRST_TEXT = 'Playwright smoke stop message';
export const SECOND_TEXT = 'Playwright smoke unpin message';
export const THIRD_TEXT = 'Playwright smoke reconnect message';
export const PEER_TEXT = 'Playwright smoke peer message';
export const SEED_ROW_TEXT = 'I shake the rain from my cloak and ask Mara about the silver key.';
export const PIN_THRESHOLD_PX = 48;
export const LONG_ARCHIVE_TOTAL_TURNS = 62;
export const LONG_ARCHIVE_LAST_ASK = 'Long archive turn 61: I open the ledger to entry 61.';
export const LONG_ARCHIVE_GREETING =
  'The long archive opens to a quiet reading room with rows of ledgers.';
export const LONG_ARCHIVE_LAST_REPLY =
  'The archivist turns to entry 61 and marks the margin with a careful stroke.';

export interface MockJob {
  id: string;
  actionId: string;
  actionType: string;
  kind: string;
  owner: { kind: string; id: string };
  state: string;
  lastSeq: number;
  terminalSeq: number;
  cancelRequested: boolean;
  provisional: string;
  committedRowId: string;
  subscribers: number[];
}

export interface MockStreamRequest {
  surface: string;
  owner?: { kind: string; id: string };
  actionId?: string;
  jobId: string;
  lastEventId: number;
  jobState: string;
  lastSeq: number;
  at: number;
}

export interface MockCacheIntentReport {
  window_id: string;
  visible: boolean;
  interaction: string;
  at: number;
}

export interface MockControlState {
  ok: boolean;
  hold: boolean;
  afterChunks: number;
  parkedJobs: string[];
  streams: MockStreamRequest[];
  jobs: MockJob[];
  cacheIntents?: Record<string, MockCacheIntentReport>;
}

/** Login against the seeded mock account and land on the Chats home. */
export async function login(page: Page): Promise<void> {
  await page.goto('/login');
  await page.locator('input[name="username"]').fill(LOGIN_USERNAME);
  await page.locator('input[name="password"]').fill(LOGIN_PASSWORD);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect(page.locator('[data-chats-body]')).toBeVisible();
}

/** Open a chat route and wait for the timeline log + composer to be ready. */
export async function openChat(page: Page, chatId: string): Promise<void> {
  await page.goto(`/chat/${chatId}`);
  await expect(page).toHaveURL(new RegExp(`/chat/${chatId}$`));
  await expect(page.getByRole('log', { name: 'Chat history' })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Message text' })).toBeVisible();
}

/** Mock-only reset: returns the dev mock server to its seeded baseline; `long` with long names, `pictures` with drawn pictures in two turns of c1, `fresh` before the choice of what a profile starts with. */
export async function resetMock(request: APIRequestContext, options: { long?: boolean; pictures?: boolean; fresh?: boolean } = {}): Promise<void> {
  const res = await request.post('/__mock/reset', { data: options });
  expect(res.ok(), `POST /__mock/reset -> ${res.status()}`).toBe(true);
  const body = (await res.json()) as { ok?: boolean };
  expect(body.ok).toBe(true);
}

/** Hold the next text stream after `afterChunks` visible delta chunks. */
export async function holdStream(request: APIRequestContext, afterChunks: number): Promise<void> {
  const res = await request.post('/__mock/stream', {
    data: { hold: true, afterChunks },
  });
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { ok?: boolean; hold?: boolean; afterChunks?: number };
  expect(body.ok).toBe(true);
  expect(body.hold).toBe(true);
  expect(body.afterChunks).toBe(afterChunks);
}

/** Release every parked text stream and clear the hold flag. */
export async function releaseStream(request: APIRequestContext): Promise<void> {
  const res = await request.post('/__mock/stream', { data: { release: true } });
  expect(res.ok()).toBe(true);
  const body = (await res.json()) as { ok?: boolean; hold?: boolean };
  expect(body.ok).toBe(true);
  expect(body.hold).toBe(false);
}

/** Keep record saves (PATCH/PUT except UI state) unanswered until `releaseSaves`. */
export async function holdSaves(request: APIRequestContext): Promise<void> {
  expect((await request.post('/__mock/saves', { data: { hold: true } })).ok()).toBe(true);
}

/** Answer the held saves; `fail` refuses them. */
export async function releaseSaves(request: APIRequestContext, fail = false): Promise<void> {
  expect((await request.post('/__mock/saves', { data: { release: true, fail } })).ok()).toBe(true);
}

export async function readMockState(request: APIRequestContext): Promise<MockControlState> {
  const res = await request.get('/__mock/state');
  expect(res.ok(), `GET /__mock/state -> ${res.status()}`).toBe(true);
  return (await res.json()) as MockControlState;
}

/**
 * Wait for a chat text job to reach the held partial state (running, non-empty
 * provisional text, continuation parked) and return its diagnostics.
 */
export async function waitForParkedJob(
  request: APIRequestContext,
  chatId: string,
  actionType = 'send',
): Promise<MockJob> {
  const match = (state: MockControlState): MockJob | undefined =>
    state.jobs.find(
      (job) =>
        job.owner.kind === 'chat' &&
        job.owner.id === chatId &&
        job.actionType === actionType &&
        job.state === 'running' &&
        job.provisional.trim().length > 0 &&
        state.parkedJobs.includes(job.id),
    );
  await expect
    .poll(
      async () => {
        const state = await readMockState(request);
        const job = match(state);
        return job ? `${job.id}:${job.provisional.length}` : '';
      },
      { timeout: 10_000 },
    )
    .not.toBe('');
  const state = await readMockState(request);
  const job = match(state);
  if (!job) throw new Error(`no parked ${actionType} job found for chat ${chatId}`);
  return job;
}

/** Wait for a parked job to settle after release/cancel and return its diagnostics. */
export async function waitForJobState(
  request: APIRequestContext,
  jobId: string,
  stateName: string,
): Promise<MockJob> {
  await expect
    .poll(
      async () => {
        const state = await readMockState(request);
        return state.jobs.find((job) => job.id === jobId)?.state ?? '';
      },
      { timeout: 10_000 },
    )
    .toBe(stateName);
  const state = await readMockState(request);
  const job = state.jobs.find((item) => item.id === jobId);
  if (!job) throw new Error(`job ${jobId} not found in mock diagnostics`);
  return job;
}

export function normalizeText(value: string): string {
  return value.replace(/\s+/g, ' ').trim();
}

export function liveStages(page: Page): Locator {
  return page.locator('[role="group"][aria-label="Live generation"] [data-stage-id]');
}

/**
 * Click the active Stop control: the plain Stop when it is
 * offered (Stop & Send / running-with-text) or the primary button when its
 * label is Stop (running with an empty draft).
 */
export async function clickStop(page: Page): Promise<'plain' | 'primary'> {
  const plain = page.locator('[data-composer-stop]');
  const primary = page.locator('[data-composer-primary]');
  await expect
    .poll(async () => {
      if ((await plain.isVisible()) && (await plain.isEnabled())) return 'plain';
      if (
        (await primary.isVisible()) &&
        (await primary.isEnabled()) &&
        normalizeText(await primary.innerText()) === 'Stop'
      ) {
        return 'primary';
      }
      return '';
    })
    .not.toBe('');
  if ((await plain.isVisible()) && (await plain.isEnabled())) {
    await plain.click();
    return 'plain';
  }
  await expect(primary).toHaveText('Stop');
  await primary.click();
  return 'primary';
}

export function liveProse(page: Page): Locator {
  return page.locator(
    '[role="group"][aria-label="Live generation"] [data-stage-id] [data-markdown-prose]',
  );
}

export async function livePartialText(page: Page): Promise<string> {
  return normalizeText(await liveProse(page).first().innerText());
}

export function rowMarkdown(row: Locator): Locator {
  return row.locator('[data-markdown-prose]');
}

export async function rowMarkdownText(row: Locator): Promise<string> {
  return normalizeText(await rowMarkdown(row).first().innerText());
}

/** Wait until the live stage prose equals `expected` (normalized whitespace). */
export async function expectLivePartial(page: Page, expected: string): Promise<void> {
  await expect
    .poll(async () => normalizeText(await liveProse(page).first().innerText()), {
      timeout: 10_000,
    })
    .toBe(expected);
}

export async function scrollMetrics(log: Locator): Promise<{
  scrollHeight: number;
  scrollTop: number;
  clientHeight: number;
  bottomGap: number;
}> {
  return log.evaluate((el) => ({
    scrollHeight: el.scrollHeight,
    scrollTop: el.scrollTop,
    clientHeight: el.clientHeight,
    bottomGap: el.scrollHeight - el.scrollTop - el.clientHeight,
  }));
}

export async function expectPinnedToBottom(log: Locator): Promise<void> {
  await expect
    .poll(async () => (await scrollMetrics(log)).bottomGap, { timeout: 10_000 })
    .toBeLessThanOrEqual(PIN_THRESHOLD_PX);
}

/** Visible row ids inside the chat log, de-duplicated check helper. */
export async function visibleRowIds(log: Locator): Promise<string[]> {
  return log
    .locator('[data-row-id]')
    .evaluateAll((els) => els.map((el) => el.getAttribute('data-row-id') ?? ''));
}

/** Document-level horizontal overflow probe (reflow checks). */
export async function horizontalOverflow(page: Page): Promise<{
  docOverflow: number;
  bodyOverflow: number;
  innerWidth: number;
}> {
  return page.evaluate(() => {
    const root = document.documentElement;
    const body = document.body;
    return {
      docOverflow: root.scrollWidth - root.clientWidth,
      bodyOverflow: body.scrollWidth - body.clientWidth,
      innerWidth: window.innerWidth,
    };
  });
}

// --- Rendered contrast usage check (docs/design-system.md) -------------------

export interface RenderedContrastProbe {
  /** Diagnostic label; unique within one probe list. */
  name: string;
  /** CSS selector resolved with document.querySelector. */
  selector?: string;
  /** Exact trimmed leaf text resolved inside `within` (default body). */
  text?: string;
  within?: string;
  /** Quietly skip an absent/hidden/unsupported probe instead of failing coverage. */
  optional?: boolean;
}

interface RawRenderedContrastProbe {
  name: string;
  dark: boolean;
  found: boolean;
  visible: boolean;
  color?: string;
  /** Ancestor background-color chain ordered from <html> down to the element. */
  backgrounds?: string[];
  fontSizePx?: number;
  fontWeight?: number;
  skippedReason?: string;
}

export interface RenderedContrastSample {
  name: string;
  checked: boolean;
  ratio?: number;
  threshold?: number;
  foreground?: string;
  background?: string;
  skipped?: string;
}

export interface RenderedContrastReport {
  dark: boolean;
  checked: number;
  skipped: string[];
  samples: RenderedContrastSample[];
}

/**
 * Runs inside the page: resolves probes and collects computed text color plus
 * the ancestor background-color chain (element -> html) and compositing inputs.
 * Color parsing/compositing/ratio math stays Node-side in src/design/contrast.
 */
function collectRenderedContrastInPage(probes: RenderedContrastProbe[]): RawRenderedContrastProbe[] {
  const root = document.documentElement;
  const dark = root.classList.contains('dark');
  const out: RawRenderedContrastProbe[] = [];
  const find = (probe: RenderedContrastProbe): Element | null => {
    if (probe.selector !== undefined) {
      try {
        return document.querySelector(probe.selector);
      } catch {
        return null;
      }
    }
    if (probe.text !== undefined) {
      const scope =
        (probe.within ? document.querySelector(probe.within) : document.body) ?? document.body;
      if (!scope) return null;
      for (const el of Array.from(scope.querySelectorAll('*'))) {
        if (el.children.length === 0 && (el.textContent ?? '').trim() === probe.text) return el;
      }
    }
    return null;
  };
  for (const probe of probes) {
    const el = find(probe);
    if (!el) {
      out.push({ name: probe.name, dark, found: false, visible: false });
      continue;
    }
    const style = getComputedStyle(el);
    const visible =
      style.display !== 'none' &&
      style.visibility !== 'hidden' &&
      style.visibility !== 'collapse' &&
      el.getClientRects().length > 0;
    let node: Element | null = el;
    let opacity = 1;
    let unsupported = '';
    const layers: string[] = [];
    while (node) {
      const cs = getComputedStyle(node);
      const backgroundImage = cs.getPropertyValue('background-image');
      // A scrollbar (design/theme.css) is drawn in the border, never behind text.
      const ownBar = cs.getPropertyValue('animation-name').startsWith('own-bar');
      if (!unsupported && !ownBar && backgroundImage && backgroundImage !== 'none') {
        unsupported = 'background-image';
      }
      const filter = cs.getPropertyValue('filter');
      if (!unsupported && filter && filter !== 'none') unsupported = 'filter';
      const backdrop =
        cs.getPropertyValue('backdrop-filter') ||
        cs.getPropertyValue('-webkit-backdrop-filter');
      if (!unsupported && backdrop && backdrop !== 'none') unsupported = 'backdrop-filter';
      const clip = cs.getPropertyValue('clip-path');
      if (!unsupported && clip && clip !== 'none') unsupported = 'clip-path';
      layers.push(cs.backgroundColor);
      const nodeOpacity = Number.parseFloat(cs.opacity);
      if (Number.isFinite(nodeOpacity)) opacity *= nodeOpacity;
      node = node.parentElement;
    }
    if (!unsupported && opacity < 1 - 1e-6) unsupported = 'opacity';
    layers.reverse();
    const weight = Number.parseInt(style.fontWeight, 10);
    out.push({
      name: probe.name,
      dark,
      found: true,
      visible,
      ...(unsupported ? { skippedReason: unsupported } : {}),
      color: style.color,
      backgrounds: layers,
      fontSizePx: Number.parseFloat(style.fontSize) || 0,
      fontWeight: Number.isFinite(weight) ? weight : style.fontWeight === 'bold' ? 700 : 400,
    });
  }
  return out;
}

/** WCAG AA: 4.5:1 for normal text, 3:1 for large text (>=24px or >=18.66px bold). */
export function wcagContrastThreshold(fontSizePx: number, fontWeight: number): number {
  const large = fontSizePx >= 24 || (fontWeight >= 700 && fontSizePx >= 18.66);
  return large ? 3 : 4.5;
}

function describeBackground(layers: string[]): string {
  const visible = layers.filter((layer) => layer !== 'rgba(0, 0, 0, 0)');
  return visible.length > 0 ? visible.join(' over ') : 'canvas';
}

/**
 * Assert rendered computed-style contrast for representative visible elements.
 * The browser only collects computed colors; this Node side parses them into
 * sRGB, composites ancestor background layers over the canvas in paint order,
 * composites translucent text over that background (src/design/contrast), and
 * checks WCAG AA thresholds. Required probes fail on missing/hidden/unsupported
 * elements; `optional` probes are reported as skipped.
 */
export async function assertRenderedContrast(
  page: Page,
  probes: readonly RenderedContrastProbe[],
  options: { dark?: boolean; label?: string } = {},
): Promise<RenderedContrastReport> {
  const label = options.label ?? 'rendered contrast';
  // Reduced motion makes theme/color transitions instant (theme.css) so computed
  // styles are read from settled values; two frames flush style/layout.
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
      }),
  );
  const raw = await page.evaluate(
    collectRenderedContrastInPage,
    probes.map((probe) => ({ ...probe })),
  );
  expect(raw.length, `${label}: collected probes`).toBe(probes.length);
  const byName = new Map(probes.map((probe) => [probe.name, probe]));
  const samples: RenderedContrastSample[] = [];
  const failures: string[] = [];
  const skipped: string[] = [];
  let checked = 0;
  for (const entry of raw) {
    const probe = byName.get(entry.name);
    if (!probe) continue;
    const modeName = entry.dark ? 'dark' : 'light';
    if (options.dark !== undefined && entry.dark !== options.dark) {
      failures.push(
        `${entry.name}: expected ${options.dark ? 'dark' : 'light'} theme, page is ${modeName}`,
      );
      samples.push({ name: entry.name, checked: false });
      continue;
    }
    const skipOrFail = (reason: string): void => {
      samples.push({ name: entry.name, checked: false, skipped: reason });
      if (probe.optional) skipped.push(entry.name);
      else failures.push(`${entry.name} (${modeName}): ${reason}`);
    };
    if (!entry.found) {
      skipOrFail('element not found');
      continue;
    }
    if (!entry.visible) {
      skipOrFail('element not visible');
      continue;
    }
    if (entry.skippedReason) {
      skipOrFail(`unsupported compositing: ${entry.skippedReason}`);
      continue;
    }
    if (!entry.color || !entry.backgrounds || entry.backgrounds.length === 0) {
      skipOrFail('missing computed color or background');
      continue;
    }
    try {
      const background: Rgba = flattenBackground(
        entry.backgrounds.map((value) => parseCssColor(value)),
        WHITE_CANVAS,
      );
      const foreground = parseCssColor(entry.color);
      const ratio = contrastRatio(foreground, background);
      const threshold = wcagContrastThreshold(entry.fontSizePx ?? 0, entry.fontWeight ?? 400);
      samples.push({
        name: entry.name,
        checked: true,
        ratio,
        threshold,
        foreground: entry.color,
        background: describeBackground(entry.backgrounds),
      });
      checked += 1;
      if (ratio + 1e-9 < threshold) {
        failures.push(
          `${entry.name} (${modeName}): ${ratio.toFixed(2)}:1 < ${threshold}:1 (${entry.color} on ${describeBackground(entry.backgrounds)})`,
        );
      }
    } catch (error) {
      skipOrFail(error instanceof Error ? error.message : String(error));
    }
  }
  expect(failures, `${label}: contrast failures\n${failures.join('\n')}`).toEqual([]);
  const required = probes.filter((probe) => !probe.optional).length;
  expect(checked, `${label}: checked probes`).toBeGreaterThanOrEqual(required);
  return { dark: options.dark ?? raw[0]?.dark ?? false, checked, skipped, samples };
}

/** Chat settings from the chat name menu: a dialog of its own over the chat. */
export async function openChatSettings(page: Page): Promise<Locator> {
  await page.locator('[data-chat-menu-trigger]').click();
  await page.getByRole('menuitem', { name: 'Chat settings', exact: true }).click();
  const settings = page.locator('[data-chat-page-pane]');
  await expect(settings.locator('[data-chat-settings-dialog]')).toBeVisible();
  return settings;
}

/** Pop the shown tab of a chat side panel out into its own window. */
export async function popOutPanelTab(page: Page, side: 'left' | 'right'): Promise<Page> {
  const opened = page.context().waitForEvent('page');
  await page.locator(`[data-panel-side="${side}"] [data-tab-menu]`).click();
  await page.getByRole('menuitem', { name: 'Pop out', exact: true }).click();
  return opened;
}

/**
 * Open a chat side-panel surface: click its rendered tab when present,
 * otherwise add it from the + menu.
 */
export async function openPanelTab(
  page: Page,
  side: 'left' | 'right',
  surfaceId: string,
  label: string,
): Promise<void> {
  const region = page.locator(`[data-panel-side="${side}"]`);
  // Narrower windows start with the sides as rails.
  const expand = page.getByRole('button', { name: `Expand ${side} panel`, exact: true });
  if (await expand.isVisible()) await expand.click();
  const tabButton = region
    .locator(`[data-panel-tab-id="${surfaceId}"] button[aria-pressed]`)
    .first();
  if (await tabButton.isVisible()) {
    await tabButton.click();
    return;
  }
  await region.locator('[data-panel-add-tab]').click();
  // The entry also says where the tab is open now.
  await page.getByRole('menuitem', { name: new RegExp(`^${label}\\b`) }).click();
}

/** Open every section of a form, so its fields can be reached. */
export async function expandSections(scope: Locator): Promise<void> {
  // A form puts the button into the page's tab row, an editor into its own bar.
  const button = '[data-section-toggles]';
  const own = scope.locator(button).first();
  const toggle = (await own.isVisible()) ? own : scope.page().locator(`[data-container-tabs] ${button}`);
  await expect(toggle).toBeVisible();
  if ((await toggle.getAttribute('data-section-toggles')) === 'expand') await toggle.click();
}

