// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import RegexPage from '@/views/settings/pages/RegexPage.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  settings: null as any,
}));

vi.mock('@/stores', () => ({
  useSettingsStore: () => h.settings,
  normalizeRuleSet: (rules: { request?: unknown[]; response?: unknown[] } | null | undefined) => ({
    request: rules?.request ?? [],
    response: rules?.response ?? [],
  }),
}));

vi.mock('@/composables/useConfirmAction', () => ({
  useConfirmAction: () => vi.fn(),
}));

vi.mock('@/composables/useSettingsDraftGuard', () => ({
  useSettingsDraftGuard: () => undefined,
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  h.settings = reactive({
    regexRuleSet: {
      request: [
        {
          id: 'r1',
          name: 'Alpha',
          find: 'foo',
          replace: '',
          note: 'note text',
          targets: ['user_message'],
          enabled: true,
        },
      ],
      response: [
        {
          id: 'r2',
          name: 'Beta',
          find: 'bar',
          replace: '',
          targets: ['to_user_response'],
          enabled: false,
        },
      ],
    },
    regexRevision: 7,
    loaded: true,
    loading: false,
    errorFor: () => null,
    ensureLoaded: vi.fn(async () => undefined),
    saveRegex: vi.fn(),
    refreshRegex: vi.fn(async () => undefined),
    exportRegexRules: vi.fn(() => ({ request: [], response: [] })),
    importRegexRules: vi.fn(async () => null),
  });
});

function mountPage() {
  return mount(RegexPage, {
    global: { plugins: [openVueTestPlugin], stubs: { teleport: true } },
  });
}

describe('RegexPage rebuild', () => {
  it('shows tab counts, no revision label, compact collapsed rows, and search', async () => {
    const wrapper = mountPage();
    await wrapper.vm.$nextTick();
    const text = wrapper.text();
    expect(text).toContain('Request rules (1)');
    expect(text).toContain('Response rules (1)');
    expect(text).not.toContain('Revision 7');
    expect(text).toContain('Alpha');
    expect(text).toContain('user_message');
    expect(wrapper.find('input[aria-label="Search rules"]').exists()).toBe(true);

    const search = wrapper.find('input[aria-label="Search rules"]');
    await search.setValue('nomatch');
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('No matches');

    await search.setValue('note text');
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('Alpha');
  });

  it('expands inline rule details and selects a rule row', async () => {
    const wrapper = mountPage();
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).not.toContain('/foo/ - note text');
    const details = wrapper.find('button[aria-label="Expand details for Alpha"]');
    expect(details.exists()).toBe(true);
    await details.trigger('click');
    await wrapper.vm.$nextTick();
    expect(wrapper.text()).toContain('/foo/ - note text');
    expect(wrapper.find('button[aria-label="Collapse details for Alpha"]').exists()).toBe(true);
  });
});
