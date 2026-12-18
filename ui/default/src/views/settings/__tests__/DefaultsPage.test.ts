// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { reactive } from 'vue';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import DefaultsPage from '@/views/settings/pages/DefaultsPage.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  settings: null as any,
  collections: null as any,
}));

vi.mock('@/stores', () => ({
  useSettingsStore: () => h.settings,
  useCollectionsStore: () => h.collections,
}));

vi.mock('@/composables/useConfirmAction', () => ({
  useConfirmAction: () => vi.fn(),
}));

enableAutoUnmount(afterEach);

beforeEach(() => {
  h.settings = reactive({
    defaults: {
      catalog_hash: 'catalog-hash-123',
      skipped: false,
      configs: [{ id: 'base', version: '1', scope: 'profile' }],
      defines: [{ path: 'guided_character.jsonc', format: 'jsonc' }],
      provenance: [
        {
          leaf_hash: 'h',
          path: 'image.width',
          source_version: '4',
          status: 'edited',
          unit: 'image',
          updated_at: 1,
        },
      ],
    },
    loading: false,
    profileConfig: {},
    effective: { party: { user_character_id: '' } },
    guidedCatalog: {
      scopes: [],
      templates: {},
      schemas: {},
      overrides: {},
      catalog_version: '1',
    },
    errorFor: () => null,
    provenanceFor: () => undefined,
    ensureLoaded: vi.fn(),
    refreshDefaults: vi.fn(),
    refreshGuidedCatalog: vi.fn(),
    reapplyDefaults: vi.fn(async () => null),
    applyMissingSeeds: vi.fn(async () => null),
    skipDefaults: vi.fn(async () => null),
    patchConfig: vi.fn(async () => null),
  });
  h.collections = reactive({
    listFor: () => [],
    ensureLoaded: vi.fn(async () => undefined),
  });
});

describe('DefaultsPage layout order and catalog actions', () => {
  it('orders seeds/provenance, party persona, guided overrides, then catalog actions', () => {
    const wrapper = mount(DefaultsPage, {
      global: { plugins: [openVueTestPlugin], stubs: { teleport: true } },
    });
    const text = wrapper.text();
    const sections = [
      'Seeds and provenance',
      'Party persona default',
      'Guided guide overrides',
      'Catalog actions',
    ];
    const positions = sections.map((label) => text.indexOf(label));
    expect(positions.every((index) => index >= 0)).toBe(true);
    expect([...positions].sort((a, b) => a - b)).toEqual(positions);

    expect(text).toContain('catalog-hash-123');
    expect(text).toContain('image.width');
    expect(wrapper.find('button[aria-label="Reset image.width to default"]').exists()).toBe(true);

    const actionLabels = wrapper.findAll('button').map((button) => button.text());
    expect(actionLabels).toEqual(
      expect.arrayContaining(['Apply missing seeds', 'Skip this catalog version', 'Reapply all defaults']),
    );
    expect(text).toContain('Writes only seed leaves');
    expect(text).toContain('Suppresses seed update prompts');
    expect(text).toContain('cannot be recovered');
  });
});
