// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount } from '@vue/test-utils';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useDraftsStore, useSettingsStore } from '@/stores';
import type { ProfileRegexResponse, Rule } from '@/contracts/wire.generated';
import { toRuleSetPayload } from '../regex-core';
import SettingsRegexTab from '../SettingsRegexTab.vue';
import {
  emitProfileRegex,
  mountRegexComponent,
  regexHarness,
  resetRegexHarness,
  settleRegex,
} from './regex-test-utils';

vi.mock('@/sync', async () => (await import('./regex-test-utils')).createRegexSyncModule());

enableAutoUnmount(afterEach);

function makeRequestRule(id: string, overrides: Partial<Rule> = {}): Rule {
  return {
    id,
    name: `Request ${id}`,
    find: `foo-${id}`,
    replace: '',
    targets: ['user_message'],
    instruction: true,
    ...overrides,
  };
}

function makeResponseRule(id: string, overrides: Partial<Rule> = {}): Rule {
  return {
    id,
    name: `Response ${id}`,
    find: `bar-${id}`,
    replace: '',
    targets: ['to_user_response'],
    ...overrides,
  };
}

function makeResponse(rules: RuleSetLike, revision = 2): ProfileRegexResponse {
  return {
    rules: { request: rules.request ?? [], response: rules.response ?? [] },
    revision,
  };
}

interface RuleSetLike {
  request?: Rule[];
  response?: Rule[];
}

function makeManyRequestRules(count: number): Rule[] {
  return Array.from({ length: count }, (_value, index) => {
    const id = `r${index}`;
    return makeRequestRule(id, { name: `Rule ${String(index).padStart(2, '0')} ${id}` });
  });
}

function drafts(): any {
  return useDraftsStore().drafts['profile_regex:profile'];
}

function row(app: ReturnType<typeof mountRegexComponent>['app'], id: string) {
  return app.find(`[data-regex-row-id="${id}"]`);
}

function editor(app: ReturnType<typeof mountRegexComponent>['app'], id: string) {
  return row(app, id).find('[data-regex-row-editor]');
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function bodyButton(selector: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(selector);
}

async function selectTab(
  app: ReturnType<typeof mountRegexComponent>['app'],
  label: string,
): Promise<void> {
  const tab = app.findAll('[role="tab"]').find((node) => node.text().trim() === label);
  expect(tab, `tab ${label}`).toBeDefined();
  await tab!.trigger('keydown', { key: 'Enter' });
  await settleRegex();
}

async function clickSave(app: ReturnType<typeof mountRegexComponent>['app']): Promise<void> {
  await app.find('[data-footer-save]').trigger('click');
  await settleRegex();
}

beforeEach(() => {
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('SettingsRegexTab', () => {
  it('loads rules, shows section counts, status, collapsed chips/preview, and a clean footer', async () => {
    resetRegexHarness(
      makeResponse(
        {
          request: [
            makeRequestRule('req-1', {
              name: 'Alpha',
              find: 'foo',
              flags: 'i',
              note: 'remove tags',
              targets: ['user_message', 'party_generation_request'],
            }),
          ],
          response: [makeResponseRule('res-1', { name: 'Beta', find: 'bar' })],
        },
        2,
      ),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();

    expect(app.find('[data-settings-regex]').exists()).toBe(true);
    expect(app.find('[data-regex-editor]').exists()).toBe(true);
    expect(regexHarness.get).toHaveBeenCalledTimes(1);
    expect(app.findAll('[data-footer-save]')).toHaveLength(1);
    const save = app.find('[data-footer-save]');
    expect(save.text()).toContain('Save regex rules');
    expect(save.attributes('data-dirty')).toBe('false');
    expect(save.attributes('disabled')).toBeDefined();
    expect(app.find('[data-footer-cancel]').exists()).toBe(false);

    const tabs = app.findAll('[role="tab"]').map((node) => node.text().trim());
    expect(tabs).toContain('Request rules (1)');
    expect(tabs).toContain('Response rules (1)');
    expect(app.find('[data-regex-status]').text().trim()).toBe('1 of 1 rules');
    expect(app.find('[data-regex-tabs]').exists()).toBe(true);

    const reqRow = row(app, 'req-1');
    expect(reqRow.exists()).toBe(true);
    expect(reqRow.find('[data-regex-row-name]').text()).toBe('Alpha');
    // The switch is in the list itself, without opening the rule.
    expect(reqRow.findComponent(USwitch).text()).toBe('On');
    const chips = reqRow.findAll('[data-regex-target-chip]').map((node) => node.attributes('title'));
    expect(chips).toEqual(['user_message', 'party_generation_request']);
    expect(reqRow.find('[data-regex-target-chip]').text().trim()).toBe('Main reply: prompt to the AI');
    expect(reqRow.find('[data-regex-preview]').text()).toBe('/foo/i - remove tags');
    expect(reqRow.find('[data-regex-row-editor]').exists()).toBe(false);
    expect(reqRow.find('[data-regex-row-error]').exists()).toBe(false);

    expect(drafts().revision).toBe(2);
    expect(drafts().baseline.request[0].name).toBe('Alpha');
    expect(drafts().baseline.response[0].name).toBe('Beta');

    await selectTab(app, 'Response rules (1)');
    expect(row(app, 'req-1').exists()).toBe(false);
    const resRow = row(app, 'res-1');
    expect(resRow.exists()).toBe(true);
    expect(resRow.find('[data-regex-row-name]').text()).toBe('Beta');
    expect(resRow.findAll('[data-regex-target-chip]').map((node) => node.attributes('title'))).toEqual([
      'to_user_response',
    ]);
    expect(resRow.find('[data-regex-preview]').text()).toBe('/bar/');
  });

  it('search filters with tokens, sort reorders, and no matches offers clear', async () => {
    resetRegexHarness(
      makeResponse(
        {
          request: [
            makeRequestRule('r1', { name: 'Zeta strip', find: 'foo(\\d+)', note: 'remove tags' }),
            makeRequestRule('r2', { name: 'alpha clean', find: '\\s+$', note: 'trim spaces' }),
            makeRequestRule('r3', { name: 'Beta', find: 'bar', targets: ['party_generation_request'] }),
          ],
        },
        2,
      ),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();

    expect(app.find('[data-regex-status]').text().trim()).toBe('3 of 3 rules');
    const rowNames = () =>
      app.findAll('[data-regex-row-name]').map((node) => node.text().trim());
    expect(rowNames()).toEqual(['Zeta strip', 'alpha clean', 'Beta']);

    const search = app.find('[data-regex-search]');
    await search.setValue('alpha');
    await settleRegex();
    expect(rowNames()).toEqual(['alpha clean']);
    expect(app.find('[data-regex-status]').text().trim()).toBe('1 of 3 rules');

    await search.setValue('SPACES');
    await settleRegex();
    expect(rowNames()).toEqual(['alpha clean']);

    await search.setValue('nomatch');
    await settleRegex();
    expect(app.find('[data-regex-no-matches]').exists()).toBe(true);
    expect(app.find('[data-regex-no-matches]').text()).toContain('No matches');
    expect(app.find('[data-regex-status]').text().trim()).toBe('0 of 3 rules');

    await app.find('[data-regex-no-matches-clear]').trigger('click');
    await settleRegex();
    expect(rowNames()).toEqual(['Zeta strip', 'alpha clean', 'Beta']);

    const select = app.findComponent(USelect);
    await select.vm.$emit('update:modelValue', 'name');
    await settleRegex();
    expect(rowNames()).toEqual(['alpha clean', 'Beta', 'Zeta strip']);
  });

  it('expands a row to edit fields, toggles enabled, targets, duplicate, and block history validation', async () => {
    resetRegexHarness(
      makeResponse({ request: [makeRequestRule('req-1', { name: 'Alpha' })], response: [] }, 2),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();

    const reqRow = row(app, 'req-1');
    await reqRow.find('[data-regex-row-toggle]').trigger('click');
    await settleRegex();
    const edit = editor(app, 'req-1');
    expect(edit.exists()).toBe(true);
    expect(edit.find('[data-regex-row-name-input]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-note-input]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-find]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-replace]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-flags]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-request-fields]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-response-fields]').exists()).toBe(false);
    expect(edit.findAll('[data-regex-row-group]')).toHaveLength(4);

    await edit.find('[data-regex-row-name-input]').setValue('Renamed');
    await edit.find('[data-regex-row-note-input]').setValue('note text');
    await edit.find('[data-regex-row-find]').setValue('new(foo');
    await edit.find('[data-regex-row-replace]').setValue('$1');
    await edit.find('[data-regex-row-flags]').setValue('iz');
    await settleRegex();

    const edited = drafts().value.request[0];
    expect(edited.name).toBe('Renamed');
    expect(edited.note).toBe('note text');
    expect(edited.find).toBe('new(foo');
    expect(edited.replace).toBe('$1');
    expect(edited.flags).toBe('iz');
    const warnings = reqRow.find('[data-regex-row-warning]');
    expect(warnings.exists()).toBe(true);
    expect(warnings.text()).toContain('Unknown regex flags');
    expect(warnings.text()).toContain('does not compile');
    expect(reqRow.find('[data-regex-row-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    // Valid find/flags clear warnings.
    await edit.find('[data-regex-row-find]').setValue('foo');
    await edit.find('[data-regex-row-flags]').setValue('i');
    await settleRegex();
    expect(reqRow.find('[data-regex-row-warning]').exists()).toBe(false);

    // Clearing the optional note removes the field from the draft.
    await edit.find('[data-regex-row-note-input]').setValue('');
    await settleRegex();
    expect('note' in drafts().value.request[0]).toBe(false);

    // Older_than requires the history group on the request side.
    await edit.find('[data-regex-row-older-than]').setValue('5');
    await settleRegex();
    expect(reqRow.find('[data-regex-row-error]').text()).toContain(
      'older_than requires the history group',
    );
    expect(app.find('[data-footer-error]').text()).toContain(
      'Fix 1 validation issue before saving',
    );
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();

    // Blank older_than is unset and clears the error.
    await edit.find('[data-regex-row-older-than]').setValue('');
    await settleRegex();
    expect('older_than' in drafts().value.request[0]).toBe(false);
    expect(reqRow.find('[data-regex-row-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);

    await edit.find('[data-regex-row-older-than]').setValue('5');
    await settleRegex();
    const historyCheckbox = (edit.findAllComponents(UCheckbox) as any[]).find(
      (component) => component.props('label') === 'history',
    );
    expect(historyCheckbox).toBeDefined();
    await historyCheckbox.vm.$emit('update:modelValue', true);
    await settleRegex();
    expect(reqRow.find('[data-regex-row-error]').exists()).toBe(false);
    expect(drafts().value.request[0].history).toBe(true);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    // Targets are restricted to the section side.
    const targets = edit.findComponent(USelectMenu) as any;
    expect(targets.exists()).toBe(true);
    await targets.vm.$emit('update:modelValue', ['party_generation_request', 'user_message']);
    await settleRegex();
    expect(drafts().value.request[0].targets).toEqual([
      'party_generation_request',
      'user_message',
    ]);
    expect(reqRow.findAll('[data-regex-target-chip]').map((node) => node.attributes('title'))).toEqual([
      'party_generation_request',
      'user_message',
    ]);

    const enabledSwitch = reqRow.findComponent(USwitch) as any;
    await enabledSwitch.vm.$emit('update:modelValue', false);
    await settleRegex();
    expect(drafts().value.request[0].enabled).toBe(false);
    expect(reqRow.findComponent(USwitch).text()).toBe('Off');

    await edit.find('[data-regex-row-duplicate]').trigger('click');
    await settleRegex();
    expect(drafts().value.request).toHaveLength(2);
    expect(drafts().value.request[0].id).toBe('req-1');
    expect(drafts().value.request[1].name).toBe('Renamed copy');
    expect(drafts().value.request[1].id).not.toBe('req-1');
    expect(drafts().value.request[1].id).toMatch(/^rule-/);
    expect(app.findAll('[data-regex-row]')).toHaveLength(2);
  });

  it('shows response-only editor fields without request block groups', async () => {
    resetRegexHarness(
      makeResponse(
        { request: [], response: [makeResponseRule('res-1', { name: 'Beta', find: 'bar' })] },
        2,
      ),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    await selectTab(app, 'Response rules (1)');

    await row(app, 'res-1').find('[data-regex-row-toggle]').trigger('click');
    await settleRegex();
    const edit = editor(app, 'res-1');
    expect(edit.find('[data-regex-row-request-fields]').exists()).toBe(false);
    expect(edit.find('[data-regex-row-response-fields]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-boundary-begin]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-boundary-end]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-command]').exists()).toBe(true);
    expect(edit.find('[data-regex-row-capture-once]').exists()).toBe(true);

    await edit.find('[data-regex-row-boundary-begin]').setValue('^<');
    await edit.find('[data-regex-row-boundary-end]').setValue('>$');
    await edit.find('[data-regex-row-command]').setValue('/image $1');
    await settleRegex();
    expect(drafts().value.response[0]).toMatchObject({
      boundary_begin: '^<',
      boundary_end: '>$',
      command: '/image $1',
    });

    const capture = edit.findComponent(UCheckbox) as any;
    await capture.vm.$emit('update:modelValue', true);
    await settleRegex();
    expect(drafts().value.response[0].capture_once).toBe(true);
    await capture.vm.$emit('update:modelValue', false);
    await settleRegex();
    expect('capture_once' in drafts().value.response[0]).toBe(false);
    expect(drafts().value.response[0].instruction).toBeUndefined();
  });

  it('takes the rules of a file into the draft, and asks before one replaces a rule here', async () => {
    resetRegexHarness(makeResponse({ request: [makeRequestRule('a')], response: [makeResponseRule('b')] }, 2));
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    const choose = async (rules: RuleSetLike): Promise<void> => {
      const text = JSON.stringify({ format: 'chronicles-decree', version: 1, kind: 'regex', items: [rules] });
      app.findComponent(UFileUpload).vm.$emit('update:modelValue', new File([text], 'rules.json'));
      await settleRegex();
    };

    await choose({ request: [makeRequestRule('new')], response: [makeResponseRule('b')] });
    await vi.waitFor(() =>
      expect(drafts().value.request.map((rule: Rule) => rule.id)).toEqual(['a', 'new']),
    );
    expect(drafts().value.response).toHaveLength(1);

    await choose({ request: [makeRequestRule('a', { find: 'other' })] });
    await vi.waitFor(() => expect(app.findAllComponents(ConfirmDialog).some((dialog) => dialog.props('open'))).toBe(true));
    expect(drafts().value.request[0].find).toBe('foo-a');
    app.findAllComponents(ConfirmDialog).find((dialog) => dialog.props('open'))!.vm.$emit('confirm');
    await settleRegex();
    expect(drafts().value.request[0].find).toBe('other');
    expect(regexHarness.put).not.toHaveBeenCalled();
  });

  it('adds a default rule, blocks Save on validation, saves strict payload with CAS, and adopts echo', async () => {
    resetRegexHarness(makeResponse({ request: [], response: [] }, 2));
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();

    expect(app.find('[data-regex-empty]').text()).toContain('No request rules yet');
    await app.find('[data-regex-add]').trigger('click');
    await settleRegex();

    expect(app.find('[data-regex-status]').text().trim()).toBe('1 of 1 rules');
    expect(app.findAll('[role="tab"]').map((node) => node.text().trim())).toContain(
      'Request rules (1)',
    );
    const added = drafts().value.request[0];
    expect(added).toMatchObject({
      name: 'New request rule',
      find: '',
      replace: '',
      enabled: true,
      targets: ['user_message'],
      instruction: true,
    });
    expect(added.id).toMatch(/^rule-/);
    const reqRow = row(app, added.id);
    expect(reqRow.exists()).toBe(true);
    expect(reqRow.find('[data-regex-row-editor]').exists()).toBe(true);
    expect(reqRow.find('[data-regex-row-error]').text()).toContain('Find pattern is required');
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();
    expect(app.find('[data-footer-error]').text()).toContain(
      'Fix 1 validation issue before saving',
    );
    expect(app.find('[data-footer-cancel]').exists()).toBe(true);

    const edit = editor(app, added.id);
    await edit.find('[data-regex-row-name-input]').setValue('Greeting strip');
    await edit.find('[data-regex-row-find]').setValue('foo');
    await edit.find('[data-regex-row-flags]').setValue('i');
    await settleRegex();
    expect(reqRow.find('[data-regex-row-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();

    regexHarness.put.mockResolvedValueOnce({
      rules: {
        request: [
          {
            id: added.id,
            name: 'Greeting strip',
            find: 'foo',
            replace: '',
            targets: ['user_message'],
            instruction: true,
            flags: 'i',
            enabled: true,
          },
        ],
        response: [],
      } as any,
      revision: 5,
    });
    await clickSave(app);

    expect(regexHarness.put).toHaveBeenCalledTimes(1);
    expect(regexHarness.put).toHaveBeenCalledWith({
      expected_revision: 2,
      rules: {
        request: [
          {
            id: added.id,
            name: 'Greeting strip',
            find: 'foo',
            replace: '',
            targets: ['user_message'],
            flags: 'i',
            enabled: true,
            instruction: true,
          },
        ],
        response: [],
        display: [],
      },
    });
    expect(drafts().revision).toBe(5);
    expect(drafts().baseline.request[0].name).toBe('Greeting strip');
    expect(drafts().baseline.request[0].instruction).toBe(true);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(app.find('[data-footer-cancel]').exists()).toBe(false);
    expect(useSettingsStore().profileRegex?.revision).toBe(5);
  });

  it('counts multiple validation issues and blocks Save until fixed', async () => {
    resetRegexHarness(
      makeResponse({ request: [makeRequestRule('req-1', { find: 'foo' })], response: [] }, 2),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    const reqRow = row(app, 'req-1');
    await reqRow.find('[data-regex-row-toggle]').trigger('click');
    await settleRegex();
    const edit = editor(app, 'req-1');

    await edit.find('[data-regex-row-name-input]').setValue('');
    await edit.find('[data-regex-row-find]').setValue('');
    await settleRegex();
    expect(app.find('[data-regex-status]').text().trim()).toBe('1 of 1 rules');
    expect(reqRow.find('[data-regex-row-warning]').text()).toContain('This rule has no name');
    expect(reqRow.find('[data-regex-row-error]').text()).toContain('Find pattern is required');
    expect(app.find('[data-footer-error]').text()).toContain(
      'Fix 1 validation issue before saving',
    );
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeDefined();
    await clickSave(app);
    expect(regexHarness.put).not.toHaveBeenCalled();

    await edit.find('[data-regex-row-name-input]').setValue('Alpha');
    await settleRegex();
    expect(app.find('[data-footer-error]').text()).toContain(
      'Fix 1 validation issue before saving',
    );
    await edit.find('[data-regex-row-find]').setValue('foo');
    await settleRegex();
    expect(reqRow.find('[data-regex-row-error]').exists()).toBe(false);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('disabled')).toBeUndefined();
  });

  it('moves a rule with its open editor, and only in the list order', async () => {
    resetRegexHarness(
      makeResponse({ request: [makeRequestRule('req-1'), makeRequestRule('req-2')], response: [] }, 2),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    await row(app, 'req-2').find('[data-regex-row-toggle]').trigger('click');
    await row(app, 'req-2').find('[data-drag-grip]').trigger('keydown', { key: 'ArrowUp' });
    await settleRegex();
    expect(drafts().value.request.map((rule: { id: string }) => rule.id)).toEqual(['req-2', 'req-1']);
    expect(row(app, 'req-2').attributes('data-regex-expanded')).toBe('true');
    expect(row(app, 'req-1').attributes('data-regex-expanded')).toBe('false');
    await app.find('[data-regex-search]').setValue('foo');
    await settleRegex();
    expect(app.find('[data-drag-grip]').exists()).toBe(false);
  });

  it('deletes through ConfirmDialog and persists removal only on Save', async () => {
    resetRegexHarness(
      makeResponse(
        {
          request: [
            makeRequestRule('req-1', { name: 'Alpha' }),
            makeRequestRule('req-2', { name: 'Beta' }),
          ],
          response: [],
        },
        2,
      ),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();

    await row(app, 'req-1').find('[data-regex-row-toggle]').trigger('click');
    await settleRegex();
    await editor(app, 'req-1').find('[data-regex-row-delete]').trigger('click');
    await settleRegex();
    await nextTick();

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Delete regex rule');
    expect(dialog?.textContent).toContain(
      'Remove regex rule "Alpha" from the request rules? It is gone once you save.',
    );
    const confirmButton = bodyButton('[data-confirm-dialog-confirm]');
    expect(confirmButton?.textContent).toContain('Remove rule');

    bodyButton('[data-confirm-dialog-cancel]')!.click();
    await settleRegex();
    expect(drafts().value.request).toHaveLength(2);
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    await editor(app, 'req-1').find('[data-regex-row-delete]').trigger('click');
    await settleRegex();
    await nextTick();
    bodyButton('[data-confirm-dialog-confirm]')!.click();
    await settleRegex();
    await nextTick();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(drafts().value.request.map((rule: Rule) => rule.id)).toEqual(['req-2']);
    expect(row(app, 'req-1').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');
    expect(regexHarness.put).not.toHaveBeenCalled();

    regexHarness.put.mockResolvedValueOnce(
      makeResponse({ request: [makeRequestRule('req-2', { name: 'Beta' })], response: [] }, 3),
    );
    await clickSave(app);
    expect(regexHarness.put).toHaveBeenCalledWith({
      expected_revision: 2,
      rules: {
        request: [
          {
            id: 'req-2',
            name: 'Beta',
            find: 'foo-req-2',
            replace: '',
            targets: ['user_message'],
            instruction: true,
          },
        ],
        response: [],
        display: [],
      },
    });
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
  });

  it('handles 409 conflict Overwrite with the conflicted revision and unchanged local draft', async () => {
    resetRegexHarness(
      makeResponse({ request: [makeRequestRule('req-1', { name: 'Alpha', find: 'foo' })], response: [] }, 2),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    await row(app, 'req-1').find('[data-regex-row-toggle]').trigger('click');
    await settleRegex();
    await editor(app, 'req-1').find('[data-regex-row-find]').setValue('changed');
    await settleRegex();

    regexHarness.put.mockRejectedValueOnce({
      message: 'Regex rules changed elsewhere',
      code: 'conflict',
      status: 409,
      current: {
        values: {
          prompting: {
            regex: {
              request: [
                {
                  id: 'req-1',
                  name: 'Server Alpha',
                  find: 'server',
                  replace: '',
                  targets: ['user_message'],
                  instruction: true,
                },
              ],
              response: [],
            },
          },
        },
        revision: 9,
        updated_at: 1,
      },
    });
    await clickSave(app);

    const conflict = app.find('[data-footer-conflict]');
    expect(conflict.exists()).toBe(true);
    expect(conflict.text()).toContain('Regex rules changed elsewhere');
    expect(app.find('[data-footer-reload]').exists()).toBe(true);
    expect(app.find('[data-footer-overwrite]').exists()).toBe(true);
    expect(app.find('[data-footer-error]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    regexHarness.put.mockResolvedValueOnce({
      rules: {
        request: [
          {
            id: 'req-1',
            name: 'Alpha',
            find: 'changed',
            replace: '',
            targets: ['user_message'],
            instruction: true,
          },
        ],
        response: [],
      } as any,
      revision: 10,
    });
    await app.find('[data-footer-overwrite]').trigger('click');
    await settleRegex();
    expect(regexHarness.put).toHaveBeenLastCalledWith({
      expected_revision: 9,
      rules: toRuleSetPayload(drafts().baseline),
    });
    const overwriteCall = regexHarness.put.mock.calls.at(-1)?.[0];
    expect(overwriteCall?.rules.request[0].find).toBe('changed');
    expect(app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(drafts().revision).toBe(10);
  });

  it('handles 409 conflict Reload by adopting the conflict current snapshot', async () => {
    resetRegexHarness(
      makeResponse({ request: [makeRequestRule('req-1', { name: 'Alpha', find: 'foo' })], response: [] }, 2),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    await row(app, 'req-1').find('[data-regex-row-toggle]').trigger('click');
    await settleRegex();
    await editor(app, 'req-1').find('[data-regex-row-find]').setValue('changed');
    await settleRegex();

    regexHarness.put.mockRejectedValueOnce({
      message: 'Regex rules changed elsewhere',
      code: 'conflict',
      status: 409,
      current: {
        rules: {
          request: [
            {
              id: 'req-1',
              name: 'Server Alpha',
              find: 'server',
              replace: '',
              targets: ['user_message'],
              instruction: true,
            },
          ],
          response: [],
        },
        revision: 9,
      },
    });
    await clickSave(app);
    expect(app.find('[data-footer-conflict]').exists()).toBe(true);
    const getCalls = regexHarness.get.mock.calls.length;

    await app.find('[data-footer-reload]').trigger('click');
    await settleRegex();
    expect(regexHarness.get.mock.calls.length).toBe(getCalls);
    expect(app.find('[data-footer-conflict]').exists()).toBe(false);
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('false');
    expect(drafts().revision).toBe(9);
    expect(drafts().value.request[0].name).toBe('Server Alpha');
    expect(drafts().value.request[0].find).toBe('server');
    const findInput = editor(app, 'req-1').find('[data-regex-row-find]');
    expect((findInput.element as HTMLTextAreaElement).value).toBe('server');
    expect(row(app, 'req-1').find('[data-regex-row-name]').text()).toBe('Server Alpha');
  });

  it('adopts external store updates while clean and keeps dirty local edits', async () => {
    resetRegexHarness(
      makeResponse({ request: [makeRequestRule('req-1', { name: 'Alpha' })], response: [] }, 2),
    );
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    expect(row(app, 'req-1').find('[data-regex-row-name]').text()).toBe('Alpha');

    emitProfileRegex(
      makeResponse(
        { request: [makeRequestRule('req-1', { name: 'External', find: 'ext' })], response: [] },
      3,
      ),
    );
    await settleRegex();
    expect(drafts().revision).toBe(3);
    expect(row(app, 'req-1').find('[data-regex-row-name]').text()).toBe('External');
    expect(drafts().stale).toBe(false);

    await row(app, 'req-1').find('[data-regex-row-toggle]').trigger('click');
    await settleRegex();
    await editor(app, 'req-1').find('[data-regex-row-name-input]').setValue('Local');
    await settleRegex();
    expect(app.find('[data-footer-save]').attributes('data-dirty')).toBe('true');

    emitProfileRegex(
      makeResponse(
        { request: [makeRequestRule('req-1', { name: 'External 2', find: 'ext2' })], response: [] },
      4,
      ),
    );
    await settleRegex();
    expect(row(app, 'req-1').find('[data-regex-row-name]').text()).toBe('Local');
    expect(drafts().value.request[0].name).toBe('Local');
    expect(drafts().stale).toBe(true);
  });

  it('shows loading skeleton then rules, and load error with Retry', async () => {
    resetRegexHarness(makeResponse({ request: [makeRequestRule('req-1')], response: [] }, 2));
    const pending = deferred<ProfileRegexResponse>();
    regexHarness.get.mockReset();
    regexHarness.get.mockReturnValueOnce(pending.promise);
    const loadingMount = mountRegexComponent(SettingsRegexTab);
    await nextTick();
    await nextTick();
    const loading = loadingMount.app.find('[data-regex-loading]');
    expect(loading.exists()).toBe(true);
    expect(loading.attributes('aria-busy')).toBe('true');
    expect(loadingMount.app.find('[data-regex-editor]').exists()).toBe(true);
    pending.resolve(makeResponse({ request: [makeRequestRule('req-1')], response: [] }, 2));
    await settleRegex();
    expect(loadingMount.app.find('[data-regex-loading]').exists()).toBe(false);
    expect(row(loadingMount.app, 'req-1').exists()).toBe(true);
    loadingMount.app.unmount();

    resetRegexHarness(makeResponse({ request: [makeRequestRule('req-1')], response: [] }, 2));
    regexHarness.get.mockRejectedValueOnce({
      message: 'Regex unavailable',
      code: 'internal',
      status: 500,
    });
    const { app } = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    const error = app.find('[data-regex-load-error]');
    expect(error.exists()).toBe(true);
    expect(error.text()).toContain('Regex unavailable');
    expect(app.find('[data-footer-save]').exists()).toBe(true);
    const callsBefore = regexHarness.get.mock.calls.length;
    await app.find('[data-regex-retry]').trigger('click');
    await settleRegex();
    expect(regexHarness.get.mock.calls.length).toBe(callsBefore + 1);
    expect(app.find('[data-regex-load-error]').exists()).toBe(false);
    expect(row(app, 'req-1').exists()).toBe(true);
  });

  it('virtualizes rows only above the 50-row threshold', async () => {
    const clientHeightSpy = vi
      .spyOn(HTMLElement.prototype, 'clientHeight', 'get')
      .mockReturnValue(320);

    resetRegexHarness(
      makeResponse({ request: makeManyRequestRules(51), response: [] }, 2),
    );
    const large = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    expect(large.app.find('[data-regex-status]').text().trim()).toBe('51 of 51 rules');
    const virtual = large.app.find('[data-regex-virtual]');
    expect(virtual.exists()).toBe(true);
    expect(virtual.attributes('role')).toBe('list');
    expect(large.app.find('[data-regex-list]').exists()).toBe(false);
    const renderedRows = large.app.findAll('[data-regex-row]');
    expect(renderedRows.length).toBeGreaterThan(0);
    expect(renderedRows.length).toBeLessThan(51);
    expect(virtual.find<HTMLElement>('[data-slot="viewport"]').element.style.blockSize).not.toBe('');
    large.app.unmount();

    resetRegexHarness(
      makeResponse({ request: makeManyRequestRules(50), response: [] }, 2),
    );
    const atThreshold = mountRegexComponent(SettingsRegexTab);
    await settleRegex();
    expect(atThreshold.app.find('[data-regex-status]').text().trim()).toBe('50 of 50 rules');
    expect(atThreshold.app.find('[data-regex-virtual]').exists()).toBe(false);
    expect(atThreshold.app.find('[data-regex-list]').exists()).toBe(true);
    expect(atThreshold.app.findAll('[data-regex-row]')).toHaveLength(50);
    clientHeightSpy.mockRestore();
  });

  it('opens the rule a link names, and leads from a shipped rule to its instruction', async () => {
    resetRegexHarness(
      makeResponse({
        request: [makeRequestRule('r1')],
        response: [makeResponseRule('image_tag'), makeResponseRule('preplan_summary')],
      }),
    );
    const { app } = mountRegexComponent(SettingsRegexTab, { rule: 'preplan_summary' });
    await settleRegex();
    expect(editor(app, 'image_tag').exists()).toBe(false);
    const source = editor(app, 'preplan_summary').find('[data-regex-row-source]');
    expect(source.text()).toContain('COT instruction');
    expect(source.find('a').attributes('href')).toBe(
      '/settings/prompts?field=prompting.scene.cot_instruction',
    );

    const image = () => editor(app, 'image_tag').find('[data-regex-row-source]');
    await row(app, 'image_tag').find('[data-regex-row-toggle]').trigger('click');
    expect(image().text()).toContain('is not attached to new chats');
    expect(image().find('a').attributes('href')).toBe('/library/promptbook/image_trigger');
  });
});
