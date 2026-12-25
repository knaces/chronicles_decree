// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import type { VueWrapper } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import EntryEditor from '../EntryEditor.vue';
import { previewCompression } from '@/stores/compressPreview';
import { variantDefaults } from '@/composables/entry-form';
import type { EntryEditorOutput, EntryEditorValue, EntryVariant } from '@/composables/entry-form';

const manual = vi.hoisted(() => ({
  method: 'preview' as 'preview' | 'browser' | null,
  hint: '',
}));
vi.mock('@/stores/compressPreview', () => ({
  previewCompression: vi.fn(),
  useManualCompression: () => manual,
}));

enableAutoUnmount(afterEach);

function baselineEntry(variant: EntryVariant = 'lorebook', spec?: Record<string, unknown>): EntryEditorValue {
  return {
    key: 'Entry',
    spec: spec ?? {
      ...variantDefaults(variant),
      description: 'Base description',
    },
    book_id: 'book-1',
    id: 'entry-1',
    revision: 3,
  };
}

function mountEditor(
  options: {
    value?: EntryEditorValue;
    variant?: EntryVariant;
    readonly?: boolean;
    footerTarget?: HTMLElement | null;
  } = {},
) {
  const variant = options.variant ?? 'lorebook';
  const value = options.value ?? baselineEntry(variant);
  const app = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(EntryEditor, {
          value,
          variant,
          readonly: options.readonly ?? false,
          footerTarget: options.footerTarget ?? null,
        }),
    },
    attachTo: document.body,
  });
  const editor = app.findComponent(EntryEditor);
  return { app, editor, value };
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

async function switchMode(editor: VueWrapper, label: 'Form' | 'JSON'): Promise<void> {
  const tab = editor.findAll('[role="tab"]').find((node) => node.text().trim() === label);
  expect(tab, `mode tab ${label}`).toBeDefined();
  await tab!.trigger('keydown', { key: 'Enter' });
  await flush();
}

async function toggle(editor: VueWrapper, selector: string): Promise<void> {
  const control = editor.find(selector);
  expect(control.exists(), selector).toBe(true);
  await control.trigger('click');
  await flush();
}

async function setValue(editor: VueWrapper, selector: string, value: string): Promise<void> {
  const input = editor.find(selector);
  expect(input.exists(), selector).toBe(true);
  await input.setValue(value);
  await flush();
}

function savePayload(editor: VueWrapper): EntryEditorOutput {
  const emitted = editor.emitted('save');
  expect(emitted, 'save emitted').toBeDefined();
  expect(emitted).toHaveLength(1);
  return emitted![0]![0] as EntryEditorOutput;
}

describe('EntryEditor', () => {
  it('uses the supplied footer target and keeps editor shortcuts active from the teleported footer', async () => {
    const footerTarget = document.createElement('div');
    document.body.append(footerTarget);
    const { editor, app } = mountEditor({ footerTarget });
    await flush();

    expect(footerTarget.querySelector('[data-footer-save]')).not.toBeNull();
    await setValue(editor, '[data-entry-description]', 'Changed');
    footerTarget.querySelector<HTMLButtonElement>('[data-footer-cancel]')!.click();
    await flush();
    expect(footerTarget.querySelector('[data-entry-guard]')).not.toBeNull();
    footerTarget.querySelector<HTMLButtonElement>('[data-entry-guard-stay]')!.click();
    await flush();
    expect(footerTarget.querySelector('[data-entry-guard]')).toBeNull();
    const shortcut = new KeyboardEvent('keydown', {
      key: 's', ctrlKey: true, bubbles: true, cancelable: true,
    });
    footerTarget.querySelector('[data-entry-footer-host]')!.dispatchEvent(shortcut);
    await flush();
    expect(shortcut.defaultPrevented).toBe(true);
    expect(editor.emitted('save')).toHaveLength(1);

    app.unmount();
    footerTarget.remove();
  });

  it('renders the key, General/Triggers/Recursion sections, priority as the only order field, and display-only hard-insert info', async () => {
    const { editor } = mountEditor();
    await flush();

    expect(editor.find('[data-entry-editor]').exists()).toBe(true);
    const headings = editor.findAll('h3').map((heading) => heading.text());
    expect(headings).toEqual(['General', 'Triggers', 'Recursion']);

    const key = editor.find('[data-entry-key]');
    expect((key.element as HTMLInputElement).value).toBe('Entry');
    const priority = editor.find('[data-entry-priority]');
    expect((priority.element as HTMLInputElement).value).toBe('1000');
    const text = editor.text();
    expect(text).toContain('lower numbers run earlier');
    expect(text).not.toContain('Position');
    expect(text).toContain('Exempt from lore pool, append cap, and lore trimming; always counted in LB/MCW; display only, server enforces');
    const badge = editor.find('[data-entry-ignore-budget-badge]');
    expect(badge.exists()).toBe(true);
    expect(badge.text()).toContain('Hard insert');

    // Surfaces, scope, and transient controls are reachable in Form mode.
    expect(editor.find('[data-entry-surface="user"]').exists()).toBe(true);
    expect(editor.find('[data-entry-surface="party"]').exists()).toBe(true);
    expect(editor.find('[data-entry-surface="universe"]').exists()).toBe(true);
    expect(editor.find('[data-entry-transient]').exists()).toBe(true);
    expect(editor.find('[data-entry-scope="chat"]').exists()).toBe(true);
    expect(editor.find('[data-entry-scope="instructions"]').exists()).toBe(true);
    expect(editor.find('[data-entry-scope="active_party"]').exists()).toBe(true);
    expect(editor.find('[data-entry-scope="lorebooks"]').exists()).toBe(true);

    // Trigger groups and recursion fields are all reachable.
    expect(editor.find('[data-entry-turn-type]').exists()).toBe(true);
    expect(editor.find('[data-entry-turn-cadence-toggle]').exists()).toBe(true);
    expect(editor.find('[data-entry-keyword-input]').exists()).toBe(true);
    expect(editor.find('[data-entry-fuzzy]').exists()).toBe(true);
    expect(editor.find('[data-entry-match-turns]').exists()).toBe(true);
    expect(editor.find('[data-entry-match-token-window]').exists()).toBe(true);
    expect(editor.find('[data-entry-bm25-toggle]').exists()).toBe(true);
    expect(editor.find('[data-entry-probability-toggle]').exists()).toBe(true);
    expect(editor.find('[data-entry-recursion-max]').exists()).toBe(true);
    expect(editor.find('[data-entry-recursion-only]').exists()).toBe(true);

    // Clean footer: Save is muted/disabled, Cancel is present and enabled.
    const save = editor.find('[data-footer-save]');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(save.attributes('disabled')).toBeDefined();
    expect(editor.find('[data-footer-cancel]').exists()).toBe(true);
  });

  it('applies variant defaults: character-block notes and starred quick notes', async () => {
    const notes = mountEditor({
      variant: 'character-block',
      value: { key: 'notes', spec: { description: 'Secret' } },
    });
    await flush();
    expect(notes.editor.text()).toContain('Block content');
    expect(notes.editor.find('[data-entry-transient]').attributes('aria-checked')).toBe('true');
    expect(notes.editor.find('[data-entry-surface="user"]').attributes('aria-checked')).toBe('true');
    expect(notes.editor.find('[data-entry-surface="party"]').attributes('aria-checked')).toBe('false');
    expect(notes.editor.find('[data-entry-surface="universe"]').attributes('aria-checked')).toBe('false');
    expect(notes.editor.findAll('[data-entry-keyword-token]').map((item) => item.text())).toEqual([
      '{{self}}',
    ]);
    expect(notes.editor.find('[data-entry-scope="active_party"]').attributes('aria-checked')).toBe(
      'false',
    );
    expect(notes.editor.find('[data-entry-scope="chat"]').attributes('aria-checked')).toBe('true');

    const starred = mountEditor({
      variant: 'starred',
      value: { key: 'note', spec: { description: 'Scratchpad' } },
    });
    await flush();
    expect(starred.editor.find('[data-entry-transient]').attributes('aria-checked')).toBe('true');
    expect(starred.editor.find('[data-entry-ignore-budget]').attributes('aria-checked')).toBe('true');
    expect(starred.editor.find('[data-entry-ignore-budget-badge]').text()).toContain('Hard insert');
  });

  it('switches Form/JSON, serializes current form state, preserves unknown keys, and blocks invalid JSON', async () => {
    const { editor } = mountEditor({
      value: { key: 'Entry', spec: { description: 'Old text', future_flag: { nested: true } } },
    });
    await flush();

    await setValue(editor, '[data-entry-description]', 'Edited form text');
    await switchMode(editor, 'JSON');

    const jsonTextarea = editor.find('[data-entry-json]');
    expect(jsonTextarea.exists()).toBe(true);
    const initialJson = JSON.parse((jsonTextarea.element as HTMLTextAreaElement).value) as Record<
      string,
      unknown
    >;
    expect(initialJson.description).toBe('Edited form text');
    expect(initialJson.future_flag).toEqual({ nested: true });
    expect(initialJson.priority).toBe(1000);
    expect(initialJson.match).toMatchObject({ match_turns: 4, match_token_window: 2000 });

    await setValue(
      editor,
      '[data-entry-json]',
      JSON.stringify({
        description: 'From JSON',
        priority: 1200,
        future_flag: { nested: 'still here' },
      }),
    );
    expect(editor.find('[data-entry-json-errors]').exists()).toBe(false);

    await switchMode(editor, 'Form');
    expect(editor.find('[data-entry-description]').exists()).toBe(true);
    expect((editor.find('[data-entry-description]').element as HTMLTextAreaElement).value).toBe(
      'From JSON',
    );
    expect((editor.find('[data-entry-priority]').element as HTMLInputElement).value).toBe('1200');

    // Invalid JSON keeps the JSON text, shows inline errors, and refuses Form switch/save.
    await switchMode(editor, 'JSON');
    await setValue(editor, '[data-entry-json]', '{"description": "broken"');
    const jsonErrors = editor.find('[data-entry-json-errors]');
    expect(jsonErrors.exists()).toBe(true);
    expect(jsonErrors.text()).toContain('Invalid JSON');
    await switchMode(editor, 'Form');
    expect(editor.find('[data-entry-json]').exists()).toBe(true);
    expect((editor.find('[data-entry-json]').element as HTMLTextAreaElement).value).toBe(
      '{"description": "broken"',
    );
    expect(editor.find('[data-entry-description]').exists()).toBe(false);
    expect(editor.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    // JSON spec validation errors are inline too and block Form switch.
    await setValue(editor, '[data-entry-json]', JSON.stringify({ description: 'x', probability: 150 }));
    expect(editor.find('[data-entry-json-errors]').text()).toContain(
      'probability: Probability must be a number between 0 and 100',
    );
    await switchMode(editor, 'Form');
    expect(editor.find('[data-entry-json]').exists()).toBe(true);

    // Valid JSON allows the switch and the edits survive into the save payload.
    await setValue(
      editor,
      '[data-entry-json]',
      JSON.stringify({ description: 'JSON saved', priority: 900, future_flag: true }),
    );
    expect(editor.find('[data-entry-json-errors]').exists()).toBe(false);
    await switchMode(editor, 'Form');
    expect((editor.find('[data-entry-description]').element as HTMLTextAreaElement).value).toBe(
      'JSON saved',
    );
    const save = editor.find('[data-footer-save]');
    expect(save.attributes('disabled')).toBeUndefined();
    await save.trigger('click');
    await flush();
    const payload = savePayload(editor);
    expect(payload.spec.description).toBe('JSON saved');
    expect(payload.spec.priority).toBe(900);
    expect(payload.spec.future_flag).toBe(true);
  });

  it('configures Turn/Keyword/BM25/Probability trigger groups and saves the configured methods', async () => {
    const { editor } = mountEditor();
    await flush();

    // Turn type via the vendor select and turn cadence toggle.
    const turnSelect = editor.findComponent(USelect);
    expect(turnSelect.exists()).toBe(true);
    turnSelect.vm.$emit('update:modelValue', 'universe');
    await flush();
    await toggle(editor, '[data-entry-turn-cadence-toggle]');
    let cadence = editor.find('[data-entry-on-turn-count]');
    expect((cadence.element as HTMLInputElement).disabled).toBe(false);
    expect((cadence.element as HTMLInputElement).value).toBe('1');
    await setValue(editor, '[data-entry-on-turn-count]', '3');

    // Keyword tokens: add comma/newline separated, remove one.
    await setValue(editor, '[data-entry-keyword-input]', 'alpha, beta, gamma');
    await editor.find('[data-entry-keyword-add]').trigger('click');
    await flush();
    expect(editor.findAll('[data-entry-keyword-token]').map((item) => item.text())).toEqual([
      'alpha',
      'beta',
      'gamma',
    ]);
    await editor.find('[data-entry-keyword-remove="beta"]').trigger('click');
    await flush();
    expect(editor.findAll('[data-entry-keyword-token]').map((item) => item.text())).toEqual([
      'alpha',
      'gamma',
    ]);
    await toggle(editor, '[data-entry-fuzzy]');
    await setValue(editor, '[data-entry-match-turns]', '6');
    await setValue(editor, '[data-entry-match-token-window]', '1500');

    // BM25 collapsible starts collapsed; enabling exposes k/b/tk.
    expect(editor.find('[data-entry-bm25]').exists()).toBe(false);
    await toggle(editor, '[data-entry-bm25-toggle]');
    expect(editor.find('[data-entry-bm25]').exists()).toBe(true);
    const bm25K = editor.find('[data-entry-bm25-k]');
    expect((bm25K.element as HTMLInputElement).disabled).toBe(true);
    await toggle(editor, '[data-entry-bm25-enable]');
    expect((editor.find('[data-entry-bm25-k]').element as HTMLInputElement).disabled).toBe(false);
    await setValue(editor, '[data-entry-bm25-k]', '1.5');
    await setValue(editor, '[data-entry-bm25-b]', '0.75');
    await setValue(editor, '[data-entry-bm25-tk]', '5');

    // Probability enable sets a value; explicit 0 stays configured and shows the hint.
    await toggle(editor, '[data-entry-probability-toggle]');
    let probability = editor.find('[data-entry-probability]');
    expect((probability.element as HTMLInputElement).disabled).toBe(false);
    expect((probability.element as HTMLInputElement).value).toBe('50');
    await setValue(editor, '[data-entry-probability]', '0');
    expect(editor.find('[data-entry-probability-zero]').exists()).toBe(true);
    expect(editor.text()).toContain('Probability 0 explicitly disables');

    await setValue(editor, '[data-entry-probability]', '25');
    expect(editor.find('[data-entry-probability-zero]').exists()).toBe(false);

    const save = editor.find('[data-footer-save]');
    expect(save.attributes('data-dirty')).toBe('true');
    expect(save.attributes('disabled')).toBeUndefined();
    await save.trigger('click');
    await flush();

    const payload = savePayload(editor);
    expect(payload.spec.turn_type).toBe('universe');
    expect(payload.spec.on_turn_count).toBe(3);
    expect(payload.spec.match.keyword.list).toEqual(['alpha', 'gamma']);
    expect(payload.spec.match.keyword.fuzzy).toBe(false);
    expect(payload.spec.match.match_turns).toBe(6);
    expect(payload.spec.match.match_token_window).toBe(1500);
    expect(payload.spec.match.score_match).toEqual({
      enabled: true,
      BM25: { k: 1.5, b: 0.75, tk: 5 },
    });
    expect(payload.spec.probability).toBe(25);

    // Disabling cadence/probability clears their configured keys.
    await toggle(editor, '[data-entry-turn-cadence-toggle]');
    await toggle(editor, '[data-entry-probability-toggle]');
    await toggle(editor, '[data-entry-bm25-enable]');
    await editor.find('[data-footer-save]').trigger('click');
    await flush();
    const emitted = editor.emitted('save') ?? [];
    const second = emitted[emitted.length - 1]![0] as EntryEditorOutput;
    expect('on_turn_count' in second.spec).toBe(false);
    expect('probability' in second.spec).toBe(false);
    expect(second.spec.match.score_match).toEqual({ enabled: false, BM25: { k: 1.5, b: 0.75, tk: 5 } });
  });

  it('toggles surfaces, scope, transient, and ignore_budget with canonical surfaces', async () => {
    const { editor } = mountEditor();
    await flush();

    expect(editor.find('[data-entry-surface="user"]').attributes('aria-checked')).toBe('false');
    expect(editor.find('[data-entry-surface="party"]').attributes('aria-checked')).toBe('false');
    await toggle(editor, '[data-entry-surface="universe"]');
    await toggle(editor, '[data-entry-surface="user"]');
    await toggle(editor, '[data-entry-transient]');
    await toggle(editor, '[data-entry-ignore-budget]');
    await toggle(editor, '[data-entry-scope="instructions"]');
    await toggle(editor, '[data-entry-scope="lorebooks"]');
    await toggle(editor, '[data-entry-scope="chat"]');

    expect(editor.find('[data-entry-surface="universe"]').attributes('aria-checked')).toBe('true');
    expect(editor.find('[data-entry-surface="user"]').attributes('aria-checked')).toBe('true');
    expect(editor.find('[data-entry-scope="chat"]').attributes('aria-checked')).toBe('false');

    // Unchecking every surface returns to [] (all surfaces).
    await toggle(editor, '[data-entry-surface="universe"]');
    await toggle(editor, '[data-entry-surface="user"]');

    const save = editor.find('[data-footer-save]');
    await save.trigger('click');
    await flush();
    const payload = savePayload(editor);
    expect(payload.spec.surfaces).toEqual([]);
    expect(payload.spec.transient).toBe(true);
    expect(payload.spec.ignore_budget).toBe(true);
    expect(payload.spec.scope).toMatchObject({
      chat: false,
      instructions: true,
      lorebooks: true,
      active_party: true,
    });
  });

  it('keeps recursion in its own section and enforces recursion constraints inline', async () => {
    const { editor } = mountEditor();
    await flush();

    const recursionSection = editor.findAll('section').find((section) =>
      section.text().includes('Recursion only'),
    );
    expect(recursionSection).toBeDefined();
    expect(recursionSection!.text()).toContain('Recursion max');

    // recursion_only 2 with default recursion_max 1 errors inline and blocks save.
    await setValue(editor, '[data-entry-recursion-only]', '2');
    expect(editor.text()).toContain('Recursion only cannot exceed recursion max');
    expect(editor.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    // Raising recursion_max clears the bound error but recursion_only still needs keywords.
    await setValue(editor, '[data-entry-recursion-max]', '2');
    expect(editor.text()).not.toContain('Recursion only cannot exceed recursion max');
    expect(editor.text()).toContain('Recursion-only entries require at least one keyword');
    expect(editor.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    await setValue(editor, '[data-entry-keyword-input]', '{{self}}');
    await editor.find('[data-entry-keyword-add]').trigger('click');
    await flush();
    expect(editor.text()).not.toContain('Recursion-only entries require at least one keyword');

    // Adding probability forbids recursion_only.
    await toggle(editor, '[data-entry-probability-toggle]');
    expect(editor.text()).toContain(
      'Recursion-only entries cannot combine with probability (including 0)',
    );
    expect(editor.find('[data-footer-save]').attributes('disabled')).toBeDefined();
    await toggle(editor, '[data-entry-probability-toggle]');
    expect(editor.text()).not.toContain(
      'Recursion-only entries cannot combine with probability (including 0)',
    );

    const save = editor.find('[data-footer-save]');
    expect(save.attributes('disabled')).toBeUndefined();
    await save.trigger('click');
    await flush();
    const payload = savePayload(editor);
    expect(payload.spec.scope.recursion_max).toBe(2);
    expect(payload.spec.scope.recursion_only).toBe(2);
  });

  it('emits a normalized {key, spec} on save, preserves unknown keys, and never mutates the prop', async () => {
    const originalSpec = {
      description: 'Old body',
      future_flag: { nested: true },
      compressed: 'server summary',
      compressed_at: 123,
      compressed_model: 'model-x',
    };
    const snapshot = JSON.parse(JSON.stringify(originalSpec)) as Record<string, unknown>;
    const { editor, value } = mountEditor({
      value: {
        key: '  Entry  ',
        spec: originalSpec,
        book_id: 'book-9',
        id: 'entry-9',
        revision: 7,
        custom_passthrough: 'keep',
      } as EntryEditorValue,
    });
    await flush();

    await setValue(editor, '[data-entry-key]', '  New key  ');
    await setValue(editor, '[data-entry-description]', 'New body');
    const save = editor.find('[data-footer-save]');
    expect(save.attributes('data-dirty')).toBe('true');
    await save.trigger('click');
    await flush();

    const payload = savePayload(editor);
    expect(payload.key).toBe('New key');
    expect(payload.spec.description).toBe('New body');
    expect(payload.spec.future_flag).toEqual({ nested: true });
    expect(payload.spec.compressed).toBe('server summary');
    expect(payload.spec.compressed_at).toBe(123);
    expect(payload.spec.compressed_model).toBe('model-x');
    expect(payload.spec).toMatchObject({
      enabled: true,
      transient: false,
      priority: 1000,
      ignore_budget: false,
      surfaces: [],
      turn_type: 'user',
      scope: {
        chat: true,
        instructions: false,
        active_party: true,
        lorebooks: false,
        recursion_max: 1,
        recursion_only: 0,
      },
      match: { match_turns: 4, match_token_window: 2000 },
    });
    expect('on_turn_count' in payload.spec).toBe(false);
    expect('probability' in payload.spec).toBe(false);
    expect(editor.emitted('cancel')).toBeUndefined();

    // Prop value and passthrough fields were never mutated.
    expect(value.key).toBe('  Entry  ');
    expect(value.spec).toEqual(snapshot);
    expect(value.book_id).toBe('book-9');
    expect(value.revision).toBe(7);
    expect('priority' in (value.spec as Record<string, unknown>)).toBe(false);
  });

  it('blocks Save with inline errors while invalid and enables it once fixed', async () => {
    const { editor } = mountEditor({
      value: { key: '   ', spec: { description: '   ' } },
    });
    await flush();

    expect(editor.text()).toContain('Entry key is required');
    expect(editor.text()).toContain('Description is required');
    const save = editor.find('[data-footer-save]');
    expect(save.attributes('disabled')).toBeDefined();
    await save.trigger('click');
    await flush();
    expect(editor.emitted('save')).toBeUndefined();

    await setValue(editor, '[data-entry-key]', 'Entry');
    await setValue(editor, '[data-entry-description]', 'Body');
    expect(editor.text()).not.toContain('Entry key is required');
    expect(editor.text()).not.toContain('Description is required');
    expect(editor.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    await setValue(editor, '[data-entry-priority]', '1.5');
    expect(editor.text()).toContain('Priority must be a whole number');
    expect(editor.find('[data-footer-save]').attributes('disabled')).toBeDefined();
    await setValue(editor, '[data-entry-priority]', '100');
    expect(editor.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    await editor.find('[data-footer-save]').trigger('click');
    await flush();
    const payload = savePayload(editor);
    expect(payload.key).toBe('Entry');
    expect(payload.spec.priority).toBe(100);
    expect(payload.spec.description).toBe('Body');
  });

  it('implements the dirty Cancel guard with Save/Discard/Stay, while clean Cancel emits immediately', async () => {
    // Clean cancel emits cancel immediately.
    const clean = mountEditor();
    await flush();
    await clean.editor.find('[data-footer-cancel]').trigger('click');
    await flush();
    expect(clean.editor.emitted('cancel')).toHaveLength(1);
    expect(clean.editor.emitted('save')).toBeUndefined();
    expect(clean.editor.find('[data-entry-guard]').exists()).toBe(false);

    // Dirty Stay returns to the editor without saving or cancelling.
    const stay = mountEditor();
    await flush();
    await setValue(stay.editor, '[data-entry-description]', 'Changed');
    await stay.editor.find('[data-footer-cancel]').trigger('click');
    await flush();
    expect(stay.editor.find('[data-entry-guard]').exists()).toBe(true);
    expect(stay.editor.emitted('cancel')).toBeUndefined();
    await stay.editor.find('[data-entry-guard-stay]').trigger('click');
    await flush();
    expect(stay.editor.find('[data-entry-guard]').exists()).toBe(false);
    expect(stay.editor.emitted('cancel')).toBeUndefined();
    expect(stay.editor.emitted('save')).toBeUndefined();
    expect((stay.editor.find('[data-entry-description]').element as HTMLTextAreaElement).value).toBe(
      'Changed',
    );

    // Dirty Guard Save emits save when valid.
    await stay.editor.find('[data-footer-cancel]').trigger('click');
    await flush();
    await stay.editor.find('[data-entry-guard-save]').trigger('click');
    await flush();
    expect(stay.editor.find('[data-entry-guard]').exists()).toBe(false);
    const saved = savePayload(stay.editor);
    expect(saved.spec.description).toBe('Changed');
    expect(stay.editor.emitted('cancel')).toBeUndefined();

    // Dirty Discard emits cancel and never save.
    const discard = mountEditor();
    await flush();
    await setValue(discard.editor, '[data-entry-description]', 'Throw away');
    await discard.editor.find('[data-footer-cancel]').trigger('click');
    await flush();
    await discard.editor.find('[data-entry-guard-discard]').trigger('click');
    await flush();
    expect(discard.editor.emitted('cancel')).toHaveLength(1);
    expect(discard.editor.emitted('save')).toBeUndefined();
    expect(discard.editor.find('[data-entry-guard]').exists()).toBe(false);
  });

  it('handles registry save/escape keys with IME guards and an IME-guarded keyword Enter', async () => {
    const { editor } = mountEditor();
    await flush();
    await setValue(editor, '[data-entry-description]', 'Changed');
    const description = editor.find('[data-entry-description]').element as HTMLTextAreaElement;

    const ctrlS = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    description.dispatchEvent(ctrlS);
    await flush();
    expect(ctrlS.defaultPrevented).toBe(true);
    expect(editor.emitted('save')).toHaveLength(1);

    // Meta is not Mod on non-mac platforms.
    const metaS = new KeyboardEvent('keydown', {
      key: 's',
      metaKey: true,
      bubbles: true,
      cancelable: true,
    });
    description.dispatchEvent(metaS);
    await flush();
    expect(metaS.defaultPrevented).toBe(false);
    expect(editor.emitted('save')).toHaveLength(1);

    const imeS = new KeyboardEvent('keydown', {
      key: 's',
      ctrlKey: true,
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(imeS, 'keyCode', { value: 229 });
    description.dispatchEvent(imeS);
    await flush();
    expect(imeS.defaultPrevented).toBe(false);
    expect(editor.emitted('save')).toHaveLength(1);

    const imeEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    description.dispatchEvent(imeEsc);
    await flush();
    expect(imeEsc.defaultPrevented).toBe(false);
    expect(editor.find('[data-entry-guard]').exists()).toBe(false);

    const esc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    description.dispatchEvent(esc);
    await flush();
    expect(esc.defaultPrevented).toBe(true);
    expect(editor.find('[data-entry-guard]').exists()).toBe(true);

    // Escape while the guard is open stays (closes the guard) and is prevented.
    const guardEsc = new KeyboardEvent('keydown', {
      key: 'Escape',
      bubbles: true,
      cancelable: true,
    });
    description.dispatchEvent(guardEsc);
    await flush();
    expect(guardEsc.defaultPrevented).toBe(true);
    expect(editor.find('[data-entry-guard]').exists()).toBe(false);

    await setValue(editor, '[data-entry-keyword-input]', 'hero, king');
    const keywordInput = editor.find('[data-entry-keyword-input]').element as HTMLInputElement;
    const imeEnter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
      isComposing: true,
    });
    keywordInput.dispatchEvent(imeEnter);
    await flush();
    expect(imeEnter.defaultPrevented).toBe(false);
    expect(editor.findAll('[data-entry-keyword-token]')).toHaveLength(0);

    const enter = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    keywordInput.dispatchEvent(enter);
    await flush();
    expect(enter.defaultPrevented).toBe(true);
    expect(editor.findAll('[data-entry-keyword-token]')).toHaveLength(2);
  });

  it('stops propagation only for handled Escape and leaves unhandled, modified, prevented, and IME Escape bubbling', async () => {
    const { editor } = mountEditor();
    await flush();
    const bubbled = vi.fn();
    document.body.addEventListener('keydown', bubbled);
    try {
      const description = editor.find('[data-entry-description]').element as HTMLTextAreaElement;
      const keydown = (init: KeyboardEventInit): KeyboardEvent => {
        const event = new KeyboardEvent('keydown', {
          bubbles: true,
          cancelable: true,
          ...init,
        });
        description.dispatchEvent(event);
        return event;
      };

      const clean = keydown({ key: 'Escape' });
      await flush();
      expect(clean.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(editor.find('[data-entry-guard]').exists()).toBe(false);

      await setValue(editor, '[data-entry-description]', 'Changed');
      bubbled.mockClear();

      for (const init of [
        { key: 'Escape', ctrlKey: true },
        { key: 'Escape', metaKey: true },
        { key: 'Escape', altKey: true },
        { key: 'Escape', shiftKey: true },
        { key: 'Escape', isComposing: true },
      ]) {
        const event = keydown(init);
        await flush();
        expect(event.defaultPrevented).toBe(false);
        expect(bubbled).toHaveBeenCalledTimes(1);
        expect(editor.find('[data-entry-guard]').exists()).toBe(false);
        bubbled.mockClear();
      }

      const legacyIme = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      Object.defineProperty(legacyIme, 'keyCode', { value: 229 });
      description.dispatchEvent(legacyIme);
      await flush();
      expect(legacyIme.defaultPrevented).toBe(false);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(editor.find('[data-entry-guard]').exists()).toBe(false);
      bubbled.mockClear();

      const prevented = new KeyboardEvent('keydown', {
        key: 'Escape',
        bubbles: true,
        cancelable: true,
      });
      prevented.preventDefault();
      description.dispatchEvent(prevented);
      await flush();
      expect(prevented.defaultPrevented).toBe(true);
      expect(bubbled).toHaveBeenCalledTimes(1);
      expect(editor.find('[data-entry-guard]').exists()).toBe(false);
      bubbled.mockClear();

      // Handled Escape (legacy Esc alias) opens the guard and stops bubbling.
      const escAlias = keydown({ key: 'Esc' });
      await flush();
      expect(escAlias.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
      expect(editor.find('[data-entry-guard]').exists()).toBe(true);

      // Escape while the guard is open is handled and stopped as well.
      const closeGuard = keydown({ key: 'Escape' });
      await flush();
      expect(closeGuard.defaultPrevented).toBe(true);
      expect(bubbled).not.toHaveBeenCalled();
      expect(editor.find('[data-entry-guard]').exists()).toBe(false);
    } finally {
      document.body.removeEventListener('keydown', bubbled);
    }
  });

  it('guards keyword Enter with modifiers, IME, prevented events, and empty input', async () => {
    const { editor } = mountEditor();
    await flush();
    await setValue(editor, '[data-entry-keyword-input]', 'hero, king');
    const input = editor.find('[data-entry-keyword-input]').element as HTMLInputElement;
    const keydown = (init: KeyboardEventInit): KeyboardEvent => {
      const event = new KeyboardEvent('keydown', {
        bubbles: true,
        cancelable: true,
        ...init,
      });
      input.dispatchEvent(event);
      return event;
    };

    for (const init of [
      { key: 'Enter', ctrlKey: true },
      { key: 'Enter', metaKey: true },
      { key: 'Enter', altKey: true },
      { key: 'Enter', shiftKey: true },
      { key: 'Enter', isComposing: true },
    ]) {
      const event = keydown(init);
      await flush();
      expect(event.defaultPrevented).toBe(false);
      expect(editor.findAll('[data-entry-keyword-token]')).toHaveLength(0);
    }

    const legacy = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    Object.defineProperty(legacy, 'keyCode', { value: 229 });
    input.dispatchEvent(legacy);
    await flush();
    expect(legacy.defaultPrevented).toBe(false);

    const prevented = new KeyboardEvent('keydown', {
      key: 'Enter',
      bubbles: true,
      cancelable: true,
    });
    prevented.preventDefault();
    input.dispatchEvent(prevented);
    await flush();
    expect(prevented.defaultPrevented).toBe(true);
    expect(editor.findAll('[data-entry-keyword-token]')).toHaveLength(0);

    const escape = keydown({ key: 'Escape' });
    await flush();
    expect(escape.defaultPrevented).toBe(false);
    expect(editor.findAll('[data-entry-keyword-token]')).toHaveLength(0);

    // Empty input Enter is a no-op and stays unhandled.
    await setValue(editor, '[data-entry-keyword-input]', '   ');
    const empty = keydown({ key: 'Enter' });
    await flush();
    expect(empty.defaultPrevented).toBe(false);
    expect(editor.findAll('[data-entry-keyword-token]')).toHaveLength(0);

    await setValue(editor, '[data-entry-keyword-input]', 'hero, king');
    const enter = keydown({ key: 'Enter' });
    await flush();
    expect(enter.defaultPrevented).toBe(true);
    expect(editor.findAll('[data-entry-keyword-token]')).toHaveLength(2);
  });

  it('treats Mod+S as Meta+S on macOS', async () => {
    const original = Object.getOwnPropertyDescriptor(window.navigator, 'platform');
    Object.defineProperty(window.navigator, 'platform', {
      value: 'MacIntel',
      configurable: true,
    });
    try {
      const { editor } = mountEditor();
      await flush();
      await setValue(editor, '[data-entry-description]', 'Changed');
      const description = editor.find('[data-entry-description]').element as HTMLTextAreaElement;

      const ctrlS = new KeyboardEvent('keydown', {
        key: 's',
        ctrlKey: true,
        bubbles: true,
        cancelable: true,
      });
      description.dispatchEvent(ctrlS);
      await flush();
      expect(ctrlS.defaultPrevented).toBe(false);
      expect(editor.emitted('save')).toBeUndefined();

      const metaS = new KeyboardEvent('keydown', {
        key: 's',
        metaKey: true,
        bubbles: true,
        cancelable: true,
      });
      description.dispatchEvent(metaS);
      await flush();
      expect(metaS.defaultPrevented).toBe(true);
      expect(editor.emitted('save')).toHaveLength(1);
    } finally {
      if (original) Object.defineProperty(window.navigator, 'platform', original);
      else Reflect.deleteProperty(window.navigator, 'platform');
    }
  });

  it('disables editing, hides Save/Cancel, and disables JSON editing when readonly', async () => {
    const { editor, value } = mountEditor({ readonly: true });
    await flush();

    expect((editor.find('[data-entry-key]').element as HTMLInputElement).disabled).toBe(true);
    expect((editor.find('[data-entry-description]').element as HTMLTextAreaElement).disabled).toBe(
      true,
    );
    expect((editor.find('[data-entry-priority]').element as HTMLInputElement).disabled).toBe(true);
    expect(editor.find('[data-entry-transient]').attributes('disabled')).toBeDefined();
    expect(editor.find('[data-entry-ignore-budget]').attributes('disabled')).toBeDefined();
    expect(editor.find('[data-entry-surface="user"]').attributes('disabled')).toBeDefined();
    expect(editor.find('[data-entry-keyword-input]').attributes('disabled')).toBeDefined();
    expect(editor.find('[data-entry-keyword-add]').attributes('disabled')).toBeDefined();
    expect(editor.find('[data-footer-save]').exists()).toBe(false);
    expect(editor.find('[data-footer-cancel]').exists()).toBe(false);

    await switchMode(editor, 'JSON');
    const json = editor.find('[data-entry-json]');
    expect(json.exists()).toBe(true);
    expect((json.element as HTMLTextAreaElement).disabled).toBe(true);
    expect(editor.find('[data-footer-save]').exists()).toBe(false);
    expect(value.key).toBe('Entry');
  });
});

describe('EntryEditor draft flow', () => {
  function mountLive(props: { embedded?: boolean } = {}) {
    const value = ref<EntryEditorValue>(baselineEntry());
    const tick = ref(0);
    const changes: EntryEditorOutput[] = [];
    const app = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () => [
          h('span', String(tick.value)),
          h(EntryEditor, {
            // A fresh literal on every parent render, as the hosts do.
            value: { key: value.value.key, spec: value.value.spec },
            variant: 'lorebook',
            embedded: props.embedded ?? false,
            onChange: (output: EntryEditorOutput) => changes.push(output),
          }),
        ],
      },
      attachTo: document.body,
    });
    const keyInput = () => app.find<HTMLInputElement>('input[data-entry-key]');
    return { app, value, tick, changes, keyInput };
  }

  it('keeps typed text across an unrelated parent re-render and adopts real changes', async () => {
    const { value, tick, changes, keyInput } = mountLive();
    await keyInput().setValue('Typed ');
    expect(changes.at(-1)?.key).toBe('Typed');

    tick.value += 1;
    await flush();
    expect(keyInput().element.value).toBe('Typed ');

    value.value = { ...value.value, key: 'Server' };
    await flush();
    expect(keyInput().element.value).toBe('Server');
  });

  it('hides its own footer when embedded', async () => {
    mountLive({ embedded: true });
    await flush();
    expect(document.querySelector('[data-entry-footer-host]')).toBeNull();
  });
});

describe('manual compression', () => {
  const sync = () => vi.mocked(previewCompression);

  async function open(spec: Record<string, unknown>, options: { embedded?: boolean } = {}) {
    const value = baselineEntry('lorebook', { ...variantDefaults('lorebook'), ...spec });
    const app = mount(UApp, {
      props: { toaster: null },
      slots: { default: () => h(EntryEditor, { value, variant: 'lorebook', ...options }) },
      attachTo: document.body,
    });
    const editor = app.findComponent(EntryEditor);
    await editor.find('[data-entry-compress]').trigger('click');
    await flush();
    return { editor, value };
  }

  const textareaAt = (editor: VueWrapper, selector: string) => {
    const node = editor.find(selector);
    return node.element.tagName === 'TEXTAREA' ? node : node.find('textarea');
  };
  const resultBox = (editor: VueWrapper) => textareaAt(editor, '[data-compress-result]');

  it('shows the original beside an editable result and saves only on confirm', async () => {
    sync().mockResolvedValue({ ok: true, text: 'Short.', model: 'm' });
    const { editor, value } = await open({ description: 'A very long {{char}} description.' });
    expect(sync()).toHaveBeenCalledWith('A very long {{char}} description.');
    expect((textareaAt(editor, '[data-compress-original]').element as HTMLTextAreaElement).value)
      .toBe('A very long {{char}} description.');
    expect(editor.find('[data-compress-macros]').exists()).toBe(true);
    expect(editor.find('[data-compress-notice]').text()).toContain('no version history');
    await resultBox(editor).setValue('Short {{char}}.');
    expect(editor.emitted('save')).toBeUndefined();

    await editor.find('[data-compress-apply]').trigger('click');
    await flush();
    const saved = editor.emitted('save')?.[0]?.[0] as EntryEditorOutput;
    expect(saved.spec.description).toBe('Short {{char}}.');
    expect((value.spec as { description: string }).description).toBe('A very long {{char}} description.');
    expect(editor.find('[data-compress-review]').exists()).toBe(false);
  });

  it('keeps the original when dismissed', async () => {
    sync().mockResolvedValue({ ok: true, text: 'Short.', model: 'm' });
    const { editor } = await open({ description: 'Long description.' });
    expect(editor.find('[data-compress-macros]').exists()).toBe(false);
    await editor.find('[data-compress-dismiss]').trigger('click');
    await flush();
    expect(editor.emitted('save')).toBeUndefined();
    expect(editor.emitted('change')).toBeUndefined();
  });

  it('only updates the draft in an embedded editor', async () => {
    sync().mockResolvedValue({ ok: true, text: 'Short.', model: 'm' });
    const { editor } = await open({ description: 'Long description.' }, { embedded: true });
    expect(editor.find('[data-compress-apply]').text()).toContain('Use compressed text');
    await editor.find('[data-compress-apply]').trigger('click');
    await flush();
    expect(editor.emitted('save')).toBeUndefined();
    const changed = editor.emitted('change')?.at(-1)?.[0] as EntryEditorOutput;
    expect(changed.spec.description).toBe('Short.');
  });

  it.each([
    ['not_configured', 'Compression is not set up'],
    ['busy', 'The compression model is not ready yet'],
  ])('reports a %s error and retries', async (code, title) => {
    sync().mockResolvedValueOnce({ ok: false, error: { code, message: 'server says why' } });
    sync().mockResolvedValueOnce({ ok: true, text: 'Short.', model: 'm' });
    const { editor } = await open({ description: 'Long description.' });
    expect(editor.find('[data-compress-error]').text()).toContain(title);
    expect(editor.find('[data-compress-error]').text()).toContain('server says why');
    expect(editor.find('[data-compress-apply]').exists()).toBe(false);
    await editor.find('[data-compress-retry]').trigger('click');
    await flush();
    expect(resultBox(editor).exists()).toBe(true);
  });

  it('explains what to set up instead of offering the button', () => {
    manual.method = null;
    manual.hint = 'Turn a compression method on in Settings > Compression.';
    const { editor } = mountEditor();
    expect(editor.find('[data-entry-compress]').exists()).toBe(false);
    expect(editor.find('[data-compress-unavailable]').text()).toContain(manual.hint);
    manual.method = 'preview';
    manual.hint = '';
  });

  it('says that the browser engine may download its model first', async () => {
    manual.method = 'browser';
    sync().mockReturnValue(new Promise(() => undefined));
    const { editor } = await open({ description: 'Long description.' });
    expect(editor.find('[data-compress-loading]').text()).toContain('downloads the model');
    manual.method = 'preview';
  });

  it('refuses a result for text that changed in the meantime', async () => {
    sync().mockResolvedValue({ ok: true, text: 'Short.', model: 'm' });
    const { editor } = await open({ description: 'Long description.' });
    await setValue(editor, '[data-entry-description]', 'Another description.');
    expect(editor.find('[data-compress-changed]').exists()).toBe(true);
    expect(editor.find('[data-compress-apply]').exists()).toBe(false);
  });
});
