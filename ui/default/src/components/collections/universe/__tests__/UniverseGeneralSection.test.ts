// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { reactive } from 'vue';
import UniverseGeneralSection from '../UniverseGeneralSection.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  draft: null as Record<string, unknown> | null,
  setField: null as ReturnType<typeof vi.fn> | null,
  guided: null as { openDialog: ReturnType<typeof vi.fn> } | null,
}));

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

vi.mock('@/stores', () => {
  const draft = reactive<Record<string, unknown>>({
    name: 'Universe',
    data: {
      scenarios: [
        { name: 'A', instruction: 'A instruction', post_instruction: '', greeting: [] },
        { name: 'B', instruction: 'B instruction', post_instruction: '', greeting: [] },
      ],
    },
  });
  const setField = vi.fn((_kind: string, path: string, next: unknown) => {
    const parts = path.split('.');
    let cursor = draft as Record<string, unknown>;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const part = parts[i] as string;
      if (typeof cursor[part] !== 'object' || cursor[part] === null) cursor[part] = {};
      cursor = cursor[part] as Record<string, unknown>;
    }
    const last = parts[parts.length - 1] as string;
    cursor[last] = next === undefined ? undefined : clone(next);
  });
  const guided = { openDialog: vi.fn() };
  h.draft = draft;
  h.setField = setField;
  h.guided = guided;
  return {
    useCollectionsStore: () => ({
      workspace: () => ({ draft: { value: draft } }),
      setField,
    }),
    useGuidedStore: () => guided,
  };
});

function scenarioCards(wrapper: ReturnType<typeof mount>) {
  return wrapper
    .findAll('button')
    .filter((button) => ['Expand', 'Collapse'].includes(button.text().trim()))
    .map((button) => ({
      button,
      cardText: button.element.parentElement?.parentElement?.textContent ?? '',
    }));
}

describe('UniverseGeneralSection scenario expansion', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    const draft = h.draft as Record<string, unknown>;
    draft.name = 'Universe';
    draft.data = {
      scenarios: [
        { name: 'A', instruction: 'A instruction', post_instruction: '', greeting: [] },
        { name: 'B', instruction: 'B instruction', post_instruction: '', greeting: [] },
      ],
    };
  });

  it('keeps the expanded scenario open across reorder and non-expanded removal', async () => {
    const wrapper = mount(UniverseGeneralSection, {
      global: { plugins: [openVueTestPlugin] },
    });
    let cards = scenarioCards(wrapper);
    expect(cards).toHaveLength(2);
    const expandedBefore = cards.find((card) => card.button.text().trim() === 'Collapse');
    expect(expandedBefore?.cardText).toContain('A');

    const moveDown = wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-label') === 'Move scenario 1 down');
    expect(moveDown).toBeTruthy();
    await moveDown!.trigger('click');
    await wrapper.vm.$nextTick();

    cards = scenarioCards(wrapper);
    const expandedAfterMove = cards.find((card) => card.button.text().trim() === 'Collapse');
    expect(expandedAfterMove?.cardText).toContain('A');

    // Remove the non-expanded scenario B (now first); A stays expanded.
    const removeFirst = wrapper
      .findAll('button')
      .find((button) => button.attributes('aria-label') === 'Remove scenario 1');
    await removeFirst!.trigger('click');
    await wrapper.vm.$nextTick();

    cards = scenarioCards(wrapper);
    expect(cards).toHaveLength(1);
    expect(cards[0]?.button.text().trim()).toBe('Collapse');
    expect(cards[0]?.cardText).toContain('A');
  });
});
