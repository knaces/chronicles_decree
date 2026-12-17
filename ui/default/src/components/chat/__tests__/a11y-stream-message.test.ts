// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import LiveTurn from '../LiveTurn.vue';
import LiveStageRow from '../LiveStageRow.vue';
import MessageCard from '../MessageCard.vue';
import type { LiveStageVM } from '@/stores';
import {
  makeRow,
  makeStage,
  openVueTestPlugin,
} from './a11y-fixtures';

const h = vi.hoisted(() => ({
  chat: null as any,
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    party: null as { members: { id: string; name: string }[] } | null,
    saving: {} as Record<string, boolean>,
    isGenerating: false,
    rowErrors: {} as Record<string, string>,
  });
  h.chat = chat;
  return { useChatStore: () => chat };
});

vi.mock('@/components/chat/RowActions.vue', () => ({
  default: {
    name: 'RowActions',
    props: ['row', 'variantInfo'],
    emits: ['edit', 'step-variant'],
    template: '<div />',
  },
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  h.chat.party = null;
  h.chat.saving = {};
  h.chat.isGenerating = false;
  h.chat.rowErrors = {};
});

function mountLiveTurn(stages: LiveStageVM[], pending?: boolean) {
  return mount(LiveTurn, {
    props: { stages, pending },
    global: { plugins: [openVueTestPlugin] },
  });
}

function mountStageRow(stage: LiveStageVM) {
  return mount(LiveStageRow, {
    props: { stage },
    global: { plugins: [openVueTestPlugin] },
  });
}

function mountCard(
  row: ReturnType<typeof makeRow>,
  options: { selectionMode?: boolean; selected?: boolean } = {},
) {
  return mount(MessageCard, {
    props: {
      row,
      selectionMode: options.selectionMode ?? false,
      selected: options.selected ?? false,
    },
    attachTo: document.body,
    global: { plugins: [openVueTestPlugin] },
  });
}

describe('LiveTurn and LiveStageRow accessibility', () => {
  it('marks a pending live turn busy and exposes a waiting placeholder', () => {
    const wrapper = mountLiveTurn([], true);
    const section = wrapper.find('section[aria-label="Live generation"]');
    expect(section.exists()).toBe(true);
    expect(section.attributes('aria-busy')).toBe('true');
    const waiting = section.find('[aria-label="Waiting for generation"]');
    expect(waiting.exists()).toBe(true);
    expect(waiting.text()).toContain('Starting generation...');
  });

  it('reflects streaming and terminal stage state on the live turn and stage row', () => {
    const streaming = mountLiveTurn([
      makeStage({ id: 's1', state: 'streaming', text: 'Hello there' }),
    ]);
    const streamingSection = streaming.find('section[aria-label="Live generation"]');
    expect(streamingSection.attributes('aria-busy')).toBe('true');
    const streamingRow = streaming.find('article');
    expect(streamingRow.attributes('aria-busy')).toBe('true');
    expect(streamingRow.text()).toContain('Aria');
    expect(streamingRow.text()).toContain('Hello there');

    const done = mountLiveTurn([makeStage({ id: 's2', state: 'done', text: 'Finished reply' })]);
    expect(done.find('section[aria-label="Live generation"]').attributes('aria-busy')).toBe(
      'false',
    );
    const doneRow = done.find('article');
    expect(doneRow.attributes('aria-busy')).toBe('false');
    expect(doneRow.text()).toContain('Finished reply');
  });

  it('shows an accessible waiting placeholder on a started stage without text', () => {
    const wrapper = mountStageRow(makeStage({ id: 's-wait', state: 'start', text: '' }));
    const row = wrapper.find('article');
    expect(row.attributes('aria-busy')).toBe('true');
    const placeholder = row.find('[aria-label="Waiting for text"]');
    expect(placeholder.exists()).toBe(true);
    expect(placeholder.text()).toContain('Waiting to start...');

    const streaming = mountStageRow(makeStage({ id: 's-stream', state: 'streaming', text: '' }));
    expect(streaming.find('[aria-label="Waiting for text"]').text()).toContain('Generating...');
  });

  it('renders stage errors as an alert and clears busy state', () => {
    const wrapper = mountStageRow(
      makeStage({ id: 's-error', state: 'error', error: 'Connection lost', code: 'network' }),
    );
    const row = wrapper.find('article');
    expect(row.attributes('aria-busy')).toBe('false');
    const alert = wrapper.find('[role="alert"]');
    expect(alert.exists()).toBe(true);
    expect(alert.text()).toContain('Connection lost');
    expect(alert.text()).toContain('network');
  });
});

describe('MessageCard accessibility', () => {
  it('labels the message article and selection checkbox by speaker', async () => {
    const row = makeRow({ id: 'row-1', position: 1, author: 'Aria' });
    const wrapper = mountCard(row, { selectionMode: true });
    const article = wrapper.find('article');
    expect(article.attributes('aria-label')).toBe('Message from Aria');
    const checkbox = article.find('input[type="checkbox"]');
    expect(checkbox.exists()).toBe(true);
    expect(checkbox.attributes('aria-label')).toBe('Select message from Aria');
    expect((checkbox.element as HTMLInputElement).checked).toBe(false);
    await checkbox.setValue(true);
    expect(wrapper.emitted('toggle-select')).toHaveLength(1);

    const selected = mountCard(row, { selectionMode: true, selected: true });
    const selectedBox = selected.find('input[type="checkbox"]');
    expect((selectedBox.element as HTMLInputElement).checked).toBe(true);

    const readOnly = mountCard(row);
    expect(readOnly.find('article').find('input[type="checkbox"]').exists()).toBe(false);
  });

  it('shows real origin, role, and phase badges', () => {
    const row = makeRow({
      id: 'row-badges',
      position: 1,
      author: 'Aria',
      origin: 'universe',
      role: 'user',
      meta: { phase: 'continue' },
    });
    const wrapper = mountCard(row);
    const article = wrapper.find('article');
    expect(article.text()).toContain('Universe');
    expect(article.text()).toContain('User');
    expect(article.text()).toContain('Follow-up');
    expect(wrapper.find('button[aria-label^="Show "]').exists()).toBe(false);
  });
});
