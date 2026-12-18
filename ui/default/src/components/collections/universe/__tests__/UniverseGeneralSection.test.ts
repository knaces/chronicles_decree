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

function scenarioToggle(wrapper: ReturnType<typeof mount>, name: string) {
  const found = wrapper
    .findAll('button[aria-expanded]')
    .find((button) => button.attributes('aria-label') === name);
  if (!found) throw new Error(`scenario toggle not found: ${name}`);
  return found;
}

function scenarioContent(wrapper: ReturnType<typeof mount>, name: string) {
  const toggle = scenarioToggle(wrapper, name);
  const id = toggle.attributes('aria-controls') ?? '';
  return wrapper.find(`[id="${id}"]`);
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
    expect(scenarioToggle(wrapper, 'A').attributes('aria-expanded')).toBe('true');
    expect(scenarioToggle(wrapper, 'B').attributes('aria-expanded')).toBe('false');
    expect(scenarioContent(wrapper, 'A').attributes('style') ?? '').not.toContain('display: none');
    expect(scenarioContent(wrapper, 'B').attributes('style') ?? '').toContain('display: none');

    const moveDown = wrapper.find('button[aria-label="Move scenario 1 down"]');
    expect(moveDown.exists()).toBe(true);
    await moveDown.trigger('click');
    await wrapper.vm.$nextTick();

    expect(scenarioToggle(wrapper, 'A').attributes('aria-expanded')).toBe('true');
    expect(scenarioToggle(wrapper, 'B').attributes('aria-expanded')).toBe('false');

    // Remove the non-expanded scenario B (now first); A stays expanded.
    const removeFirst = wrapper.find('button[aria-label="Remove scenario 1"]');
    await removeFirst.trigger('click');
    await wrapper.vm.$nextTick();

    const scenarioToggles = wrapper
      .findAll('button[aria-expanded]')
      .filter((button) => ['A', 'B'].includes(button.attributes('aria-label') ?? ''));
    expect(scenarioToggles).toHaveLength(1);
    expect(scenarioToggle(wrapper, 'A').attributes('aria-expanded')).toBe('true');
    expect(scenarioContent(wrapper, 'A').attributes('style') ?? '').not.toContain('display: none');
  });

  it('toggles all instruction set panels from the section header controls', async () => {
    const draft = h.draft as Record<string, unknown>;
    draft.data = {
      scenarios: [],
      instructions: [{ name: 'Set A', instructions: 'A instruction', scope: [] }],
      post_instructions: [{ name: 'Post A', instructions: 'Post instruction', scope: [] }],
    };
    const wrapper = mount(UniverseGeneralSection, {
      global: { plugins: [openVueTestPlugin] },
    });
    const panelToggle = (label: string) =>
      wrapper
        .findAll('button[aria-expanded]')
        .find((button) => button.attributes('aria-label') === label);
    expect(panelToggle('Set A')?.attributes('aria-expanded')).toBe('true');
    expect(panelToggle('Post A')?.attributes('aria-expanded')).toBe('true');

    const collapseSets = wrapper.find('button[aria-label="Collapse all instruction sets"]');
    expect(collapseSets.exists()).toBe(true);
    await collapseSets.trigger('click');
    await wrapper.vm.$nextTick();
    expect(panelToggle('Set A')?.attributes('aria-expanded')).toBe('false');
    expect(panelToggle('Post A')?.attributes('aria-expanded')).toBe('true');

    const expandSets = wrapper.find('button[aria-label="Expand all instruction sets"]');
    expect(expandSets.exists()).toBe(true);
    await expandSets.trigger('click');
    await wrapper.vm.$nextTick();
    expect(panelToggle('Set A')?.attributes('aria-expanded')).toBe('true');
  });
});
