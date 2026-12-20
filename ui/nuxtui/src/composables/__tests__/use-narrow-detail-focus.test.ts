// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import type { EffectScope } from 'vue';
import {
  findElementByAttributes,
  useNarrowDetailFocus,
} from '../use-narrow-detail-focus';
import type {
  NarrowDetailFocusController,
  NarrowDetailFocusOptions,
} from '../use-narrow-detail-focus';

let scopes: EffectScope[] = [];

function makeElement<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attributes: Record<string, string> = {},
): HTMLElementTagNameMap[K] {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
  document.body.appendChild(element);
  return element;
}

function setup(
  initial: { narrow?: boolean; open?: boolean; detail?: HTMLElement | null } = {},
  extra: Partial<NarrowDetailFocusOptions> = {},
): {
  controller: NarrowDetailFocusController;
  narrow: ReturnType<typeof ref<boolean>>;
  open: ReturnType<typeof ref<boolean>>;
  detail: ReturnType<typeof ref<HTMLElement | null>>;
} {
  const narrow = ref(initial.narrow ?? true);
  const open = ref(initial.open ?? false);
  const detail = ref<HTMLElement | null>(initial.detail ?? null);
  let controller!: NarrowDetailFocusController;
  const scope = effectScope();
  scopes.push(scope);
  scope.run(() => {
    controller = useNarrowDetailFocus({
      narrow: () => narrow.value,
      open: () => open.value,
      detail,
      scope: () => document,
      ...extra,
    });
  });
  return { controller, narrow, open, detail };
}

async function flushUi(): Promise<void> {
  await nextTick();
  await nextTick();
}

afterEach(() => {
  for (const scope of scopes) scope.stop();
  scopes = [];
  document.body.innerHTML = '';
});

describe('useNarrowDetailFocus', () => {
  it('captures an explicit opener, focuses the detail root with tabindex=-1, and restores on close', async () => {
    const opener = makeElement('button');
    const detail = makeElement('div');
    const { controller, open } = setup({ detail });
    opener.focus();

    const token = controller.activate(opener);
    expect(token).toBeGreaterThan(0);
    open.value = true;
    await flushUi();

    expect(document.activeElement).toBe(detail);
    expect(detail.getAttribute('tabindex')).toBe('-1');
    expect(controller.activeToken.value).toBe(token);

    open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(opener);
    expect(controller.activeToken.value).toBe(0);
  });

  it('captures the activeElement when no explicit opener is passed and falls back when none is focused', async () => {
    const row = makeElement('button', { 'data-row': 'r1' });
    const detail = makeElement('div');
    const { controller, open } = setup({ detail });
    row.focus();

    controller.activate();
    open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(detail);

    open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(row);

    // Body active element is never captured; fallback resolves instead.
    const fallback = makeElement('button', { 'data-fallback': 'create' });
    const row2 = makeElement('button');
    const detail2 = makeElement('div');
    const second = setup({ detail: detail2 }, { fallback: '[data-fallback]' });
    row.focus();
    row.blur();
    second.controller.activate();
    second.open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(detail2);
    second.open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(fallback);
    expect(row2).not.toBe(document.activeElement);
  });

  it('uses a selector fallback when the opener disconnected and a callback fallback when supplied', async () => {
    const opener = makeElement('button');
    const fallback = makeElement('button', { 'data-fallback': 'row' });
    const detail = makeElement('div');
    const { controller, open } = setup({ detail }, { fallback: '[data-fallback]' });

    controller.activate(opener);
    open.value = true;
    await flushUi();
    opener.remove();
    open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(fallback);

    const callbackTarget = makeElement('button', { 'data-callback': 'create' });
    const callbackOpener = makeElement('button');
    const secondDetail = makeElement('div');
    const second = setup(
      { detail: secondDetail },
      {
        fallback: (context) => {
          expect(context.opener).toBe(callbackOpener);
          expect(context.opener?.isConnected).toBe(false);
          return callbackTarget;
        },
      },
    );
    second.controller.activate(callbackOpener);
    second.open.value = true;
    await flushUi();
    callbackOpener.remove();
    second.open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(callbackTarget);
  });

  it('keeps nested frames independent so inner close restores the inner layer and outer close restores the outer', async () => {
    const outerOpener = makeElement('button', { 'data-layer': 'outer-opener' });
    const outerDetail = makeElement('div', { 'data-layer': 'outer-detail' });
    const outer = setup({ detail: outerDetail });
    outer.controller.activate(outerOpener);
    outer.open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(outerDetail);

    const innerOpener = makeElement('button', { 'data-layer': 'inner-opener' });
    const innerDetail = makeElement('div', { 'data-layer': 'inner-detail' });
    const inner = setup({ detail: innerDetail });
    inner.controller.activate(innerOpener);
    inner.open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(innerDetail);
    expect(outer.controller.activeToken.value).toBeGreaterThan(0);
    expect(inner.controller.activeToken.value).toBeGreaterThan(0);

    // Inner close restores only the inner opener; the outer frame stays owned.
    inner.open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(innerOpener);
    expect(outer.controller.activeToken.value).toBeGreaterThan(0);
    expect(inner.controller.activeToken.value).toBe(0);

    // Outer close restores the outer opener (never the inner row).
    outer.open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(outerOpener);
  });

  it('keeps the latest activation token, cancels pending handoff on guarded abort, and ignores stale work', async () => {
    const firstOpener = makeElement('button');
    const secondOpener = makeElement('button');
    const detail = makeElement('div');
    const { controller, open } = setup({ detail });

    controller.activate(firstOpener);
    controller.activate(secondOpener);
    open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(detail);
    open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(secondOpener);

    // Cancelled activation (guarded navigation denied) never steals focus on a
    // later programmatic open.
    const outside = makeElement('button');
    outside.focus();
    controller.activate();
    controller.cancelPending();
    open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(outside);
    open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(outside);

    // Dispose while a pending open is queued suppresses focus entirely.
    detail.focus();
    controller.dispose();
    controller.activate(firstOpener);
    open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(detail);
  });

  it('is a wide-layout no-op and never focuses programmatic/pre-selected open detail', async () => {
    const opener = makeElement('button');
    const detail = makeElement('div');
    const wide = setup({ narrow: false, detail });
    opener.focus();
    expect(wide.controller.activate(opener)).toBe(0);
    wide.open.value = true;
    await flushUi();
    expect(document.activeElement).toBe(opener);
    wide.open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(opener);

    // Pre-selected mount: open is already true at setup; mounting and a
    // wide -> narrow transition must not steal focus.
    const preselectedOpener = makeElement('button');
    const preselectedDetail = makeElement('div');
    preselectedOpener.focus();
    const preselected = setup({ narrow: false, open: true, detail: preselectedDetail });
    await flushUi();
    preselected.narrow.value = true;
    await flushUi();
    expect(document.activeElement).toBe(preselectedOpener);
    preselected.open.value = false;
    await flushUi();
    expect(document.activeElement).toBe(preselectedOpener);
  });

  it('finds elements by attribute pairs without selector interpolation', () => {
    const root = makeElement('div');
    const row = document.createElement('button');
    row.setAttribute('data-row-kind', 'character');
    row.setAttribute('data-row-id', 'weird "id"');
    root.appendChild(row);
    expect(findElementByAttributes(root, '[data-row-id]', { 'data-row-kind': 'universe' })).toBeNull();
    expect(
      findElementByAttributes(root, '[data-row-id]', {
        'data-row-kind': 'character',
        'data-row-id': 'weird "id"',
      }),
    ).toBe(row);
    row.remove();
    expect(findElementByAttributes(root, '[data-row-id]', { 'data-row-id': 'weird "id"' })).toBeNull();
  });
});
