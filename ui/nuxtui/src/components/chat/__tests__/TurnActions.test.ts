// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import type { Component } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import type { ImageRow, Row, TurnVM } from '@/stores';

const mocks = vi.hoisted(() => ({
  chat: null as any,
  push: vi.fn(() => Promise.resolve()),
}));

vi.mock('vue-router', async () => {
  const { defineComponent } = await import('vue');
  const RouterLink = defineComponent({
    name: 'RouterLink',
    props: { to: { type: [String, Object], default: '' } },
    setup(_, { slots }) {
      return () => slots.default?.();
    },
  });
  return {
    useRouter: () => ({ push: mocks.push }),
    useRoute: () => ({ query: {} }),
    RouterLink,
  };
});

vi.mock('@/stores', async () => {
  const { reactive: makeReactive } = await import('vue');
  const chat = makeReactive({
    isGenerating: false,
    canContinue: true,
    canGenerateReply: true,
    turns: [] as TurnVM[],
    images: [] as ImageRow[],
    error: null as { message: string } | null,
    actionError: null as { message: string; code?: string } | null,
    activeChatId: 'c1' as string | null,
    regeneratePrimary: vi.fn(async () => ({ ok: true, value: 'mk' })),
    regenerateParty: vi.fn(async () => ({ ok: true, value: 'mk' })),
    regenerateTurn: vi.fn(async () => ({ ok: true, value: 'mk' })),
    generateReply: vi.fn(async () => ({ ok: true, value: 'mk' })),
    continueTail: vi.fn(async () => ({ ok: true, value: 'mk' })),
    deleteRowsRange: vi.fn(async () => true),
    branchFrom: vi.fn(async () => ({ id: 'c2' })),
  });
  mocks.chat = chat;
  const { useChatRowUiStore } = await import('@/stores/chatRowUi');
  return { useChatStore: () => chat, useChatRowUiStore };
});

import TurnActions from '../TurnActions.vue';

enableAutoUnmount(afterEach);

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Message ${overrides.id}`,
    origin: '',
    meta: { phase: 'reply' },
    turn_ordinal: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    ...overrides,
  } as Row;
}

function makeTurn(overrides: Partial<TurnVM> & { key: string }): TurnVM {
  return {
    turnOrdinal: 1,
    boundary: null,
    rows: [],
    tailRows: [],
    isTail: true,
    orphan: false,
    liveStages: [],
    variantGroups: [],
    hasLive: false,
    ...overrides,
  };
}

function makeImage(overrides: Partial<ImageRow> & { id: string; position: number }): ImageRow {
  return {
    anchor_turn_id: null,
    cfg: 0,
    created_at: TIMESTAMP,
    error: '',
    focus: '',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: '',
    origin: 'scene',
    prompt: 'prompt',
    provider: '',
    revision: 1,
    seed: 0,
    status: 'ready',
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    width: 512,
    ...overrides,
  } as ImageRow;
}

function mountActions(turn: TurnVM, images: ImageRow[] = []) {
  const liveProps = reactive({ turn, images });
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [createPinia()] },
    slots: { default: () => h(TurnActions as Component, liveProps as never) },
    attachTo: document.body,
  });
  const child = app.findComponent(TurnActions);
  return { app, child, props: liveProps };
}

beforeEach(() => {
  vi.clearAllMocks();
  Object.assign(mocks.chat, {
    isGenerating: false,
    canContinue: true,
    canGenerateReply: true,
    turns: [],
    images: [],
    error: null,
    actionError: null,
    activeChatId: 'c1',
    regeneratePrimary: vi.fn(async () => ({ ok: true, value: 'mk' })),
    regenerateParty: vi.fn(async () => ({ ok: true, value: 'mk' })),
    regenerateTurn: vi.fn(async () => ({ ok: true, value: 'mk' })),
    generateReply: vi.fn(async () => ({ ok: true, value: 'mk' })),
    continueTail: vi.fn(async () => ({ ok: true, value: 'mk' })),
    deleteRowsRange: vi.fn(async () => true),
    branchFrom: vi.fn(async () => ({ id: 'c2' })),
  });
});

function buttonLabels(child: ReturnType<typeof mountActions>['child']): string[] {
  return child
    .findAll('button')
    .map((button) => button.attributes('aria-label') ?? button.text().trim());
}

describe('TurnActions eligibility and labels', () => {
  it('never offers or sends regenerate/generate-reply on a greeting turn', async () => {
    const boundary = makeRow({ id: 'greet-1', position: 1, origin: 'greeting' });
    const tail = makeRow({ id: 'greet-tail', position: 2 });
    const turn = makeTurn({
      key: 'turn-greeting',
      boundary,
      rows: [boundary, tail],
      tailRows: [tail],
    });
    mocks.chat.turns = [turn];
    const { child } = mountActions(turn);
    await flushPromises();

    expect(child.find('button[aria-label="Regenerate options"]').exists()).toBe(false);
    expect(child.find('button[aria-label="Generate a reply for this turn"]').exists()).toBe(false);
    expect(buttonLabels(child).some((label) => label.includes('Regenerate'))).toBe(false);
    expect(buttonLabels(child).some((label) => label.includes('Generate a reply'))).toBe(false);
    expect(mocks.chat.regeneratePrimary).not.toHaveBeenCalled();
    expect(mocks.chat.regenerateParty).not.toHaveBeenCalled();
    expect(mocks.chat.regenerateTurn).not.toHaveBeenCalled();
    expect(mocks.chat.generateReply).not.toHaveBeenCalled();

    // Greeting turns may still be deleted.
    expect(child.find('button[aria-label="Delete turn"]').exists()).toBe(true);
  });

  it('shows live counts in the regenerate/delete-response menu labels', async () => {
    const boundary = makeRow({ id: 'b1', position: 1, role: 'user' });
    const primary = makeRow({ id: 'p-main', position: 2 });
    const party1 = makeRow({ id: 'p-party-1', position: 3, origin: 'party' });
    const party2 = makeRow({ id: 'p-party-2', position: 4, origin: 'party' });
    const turn = makeTurn({
      key: 'turn-regen',
      boundary,
      rows: [boundary, primary, party1, party2],
      tailRows: [primary, party1, party2],
    });
    mocks.chat.turns = [turn];
    const { child } = mountActions(turn);
    await flushPromises();

    const trigger = child.find('button[aria-label="Regenerate options"]');
    expect(trigger.exists()).toBe(true);
    await trigger.trigger('click');
    await flushPromises();

    const text = document.body.textContent ?? '';
    expect(text).toContain('Regenerate primary reply (1)');
    expect(text).toContain('Regenerate party block (2)');
    expect(text).toContain('Regenerate whole turn (3)');
    expect(text).toContain('Delete response (3)');
  });

  it('opens a regenerate confirm with live counts and sends the live turn key', async () => {
    const boundary = makeRow({ id: 'b1', position: 1, role: 'user' });
    const primary = makeRow({ id: 'p-main', position: 2 });
    const party1 = makeRow({ id: 'p-party-1', position: 3, origin: 'party' });
    const party2 = makeRow({ id: 'p-party-2', position: 4, origin: 'party' });
    const turn = makeTurn({
      key: 'turn-regen',
      boundary,
      rows: [boundary, primary, party1, party2],
      tailRows: [primary, party1, party2],
    });
    mocks.chat.turns = [turn];
    const { child } = mountActions(turn);
    await flushPromises();

    await child.find('button[aria-label="Regenerate options"]').trigger('click');
    await flushPromises();
    const menuItems = Array.from(document.body.querySelectorAll('[role="menuitem"]'));
    const primaryItem = menuItems.find((item) =>
      (item.textContent ?? '').includes('Regenerate primary reply (1)'),
    );
    expect(primaryItem).toBeDefined();
    (primaryItem as HTMLElement).click();
    await flushPromises();
    await nextTick();

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(document.body.querySelector('[data-dialog-surface]')?.textContent).toContain(
      'Regenerate primary reply (Turn 1)',
    );
    expect(document.body.querySelector('[data-dialog-surface]')?.textContent).toContain(
      '3 rows will be replaced (1 primary rows, 2 party rows).',
    );

    const confirm = document.body.querySelector<HTMLButtonElement>('[data-confirm-dialog-confirm]');
    confirm!.click();
    await flushPromises();
    await nextTick();
    expect(mocks.chat.regeneratePrimary).toHaveBeenCalledWith('turn-regen');
  });
});

describe('TurnActions live confirm counts', () => {
  it('aborts with a diff message when live counts changed, then executes on reconfirm', async () => {
    const boundary = makeRow({ id: 'b1', position: 1, role: 'user' });
    const response = makeRow({ id: 'r1', position: 2 });
    const turn = makeTurn({
      key: 'turn-delete',
      boundary,
      rows: [boundary, response],
      tailRows: [response],
    });
    mocks.chat.turns = [turn];
    const { child } = mountActions(turn);
    await flushPromises();

    const deleteTurn = child.find('button[aria-label="Delete turn"]');
    expect(deleteTurn.exists()).toBe(true);
    await deleteTurn.trigger('click');
    await flushPromises();
    await nextTick();

    expect(document.body.querySelector('[data-container-header] [data-container-title]')?.textContent).toContain(
      'Delete turn (Turn 1)',
    );
    expect(document.body.querySelector('[data-dialog-surface]')?.textContent).toContain(
      'Delete this entire turn: 2 rows and 0 images. This cannot be undone.',
    );

    // The live turn grew before the user confirmed: counts are recomputed and
    // the dialog adopts fresh counts without sending anything.
    const extra = makeRow({ id: 'r2', position: 3 });
    const grown = makeTurn({
      key: 'turn-delete',
      boundary,
      rows: [boundary, response, extra],
      tailRows: [response, extra],
    });
    mocks.chat.turns = [grown];
    await nextTick();

    const firstConfirm = document.body.querySelector<HTMLButtonElement>(
      '[data-confirm-dialog-confirm]',
    );
    firstConfirm!.click();
    await flushPromises();
    await nextTick();

    const alertText = document.body.querySelector('[role="alert"]')?.textContent ?? '';
    expect(alertText).toContain('The turn changed since this dialog opened');
    expect(alertText).toContain('Nothing was sent');
    expect(alertText).toContain('rows 2 -> 3');
    expect(mocks.chat.deleteRowsRange).not.toHaveBeenCalled();
    expect(document.body.querySelector('[data-dialog-surface]')?.textContent).toContain(
      'Delete this entire turn: 3 rows and 0 images. This cannot be undone.',
    );

    const secondConfirm = document.body.querySelector<HTMLButtonElement>(
      '[data-confirm-dialog-confirm]',
    );
    expect(secondConfirm).not.toBeNull();
    secondConfirm!.click();
    await flushPromises();
    await nextTick();

    expect(mocks.chat.deleteRowsRange).toHaveBeenCalledTimes(1);
    expect(mocks.chat.deleteRowsRange).toHaveBeenCalledWith(['b1', 'r1', 'r2']);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
  });

  it('includes anchored images in delete-turn confirm counts', async () => {
    const boundary = makeRow({ id: 'b1', position: 1, role: 'user' });
    const response = makeRow({ id: 'r1', position: 2 });
    const turn = makeTurn({
      key: 'turn-media',
      boundary,
      rows: [boundary, response],
      tailRows: [response],
    });
    const image = makeImage({ id: 'img-1', position: 2, anchor_turn_id: 'r1' });
    mocks.chat.turns = [turn];
    const { child } = mountActions(turn, [image]);
    await flushPromises();

    await child.find('button[aria-label="Delete turn"]').trigger('click');
    await flushPromises();
    await nextTick();
    expect(document.body.querySelector('[data-dialog-surface]')?.textContent).toContain(
      'Delete this entire turn: 2 rows and 1 images.',
    );
  });
});
