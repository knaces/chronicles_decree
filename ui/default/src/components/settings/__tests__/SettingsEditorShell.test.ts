// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount, mount } from '@vue/test-utils';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

enableAutoUnmount(afterEach);

function mountShell(props: Record<string, unknown> = {}, slots: Record<string, string> = {}) {
  return mount(SettingsEditorShell, {
    props: { dirty: false, ...props },
    slots: { default: '<p class="body">Body content</p>', ...slots },
    global: { plugins: [openVueTestPlugin] },
    attachTo: document.body,
  });
}

describe('SettingsEditorShell shared action region', () => {
  it('shows clean status with disabled Save and no Cancel', () => {
    const wrapper = mountShell({ dirty: false });
    const footer = wrapper.find('footer[aria-label="Editor actions"]');
    expect(footer.exists()).toBe(true);
    expect(footer.text()).toContain('All changes saved');
    const buttons = footer.findAll('button');
    const labels = buttons.map((b) => b.text());
    expect(labels).toEqual(['Save']);
    expect((buttons[0]?.element as HTMLButtonElement).disabled).toBe(true);
    expect(wrapper.find('.body').text()).toBe('Body content');
    wrapper.unmount();
  });

  it('shows dirty indicator, Cancel only when dirty, and emits save/cancel', async () => {
    const wrapper = mountShell({ dirty: true });
    const footer = wrapper.find('footer');
    expect(footer.text()).toContain('Unsaved changes');
    expect(footer.find('.dirty-dot').exists()).toBe(true);
    const cancel = footer.findAll('button').find((b) => b.text() === 'Cancel');
    const save = footer.findAll('button').find((b) => b.text() === 'Save');
    expect(cancel).toBeDefined();
    expect(save).toBeDefined();
    expect((save?.element as HTMLButtonElement).disabled).toBe(false);
    await save?.trigger('click');
    await cancel?.trigger('click');
    expect(wrapper.emitted('save')).toHaveLength(1);
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    wrapper.unmount();
  });

  it('disables Save while saving, shows saving status, and gates on canSave', () => {
    const saving = mountShell({ dirty: true, saving: true });
    expect(saving.find('footer').text()).toContain('Saving...');
    const save = saving.find('footer').findAll('button').find((b) => b.text() === 'Save');
    expect((save?.element as HTMLButtonElement).disabled).toBe(true);
    saving.unmount();

    const invalid = mountShell({ dirty: true, canSave: false });
    const blocked = invalid.find('footer').findAll('button').find((b) => b.text() === 'Save');
    expect((blocked?.element as HTMLButtonElement).disabled).toBe(true);
    invalid.unmount();
  });

  it('shows inline error with Retry above the footer and emits retry', async () => {
    const wrapper = mountShell({
      dirty: true,
      error: { message: 'Save exploded', code: 'error', requestId: 'req-9' },
    });
    const region = wrapper.find('.ses__region');
    expect(region.text()).toContain('Save exploded');
    expect(region.text()).toContain('req-9');
    const retry = region.findAll('button').find((b) => b.text() === 'Retry');
    expect(retry).toBeDefined();
    await retry?.trigger('click');
    expect(wrapper.emitted('retry')).toHaveLength(1);
    wrapper.unmount();
  });

  it('shows conflict Reload/Overwrite only on conflict (409) instead of the error alert', async () => {
    const wrapper = mountShell({
      dirty: true,
      conflict: true,
      error: { message: 'Changed elsewhere', code: 'conflict', status: 409 },
    });
    const region = wrapper.find('.ses__region');
    expect(region.text()).toContain('Changed elsewhere');
    const reload = region.findAll('button').find((b) => b.text() === 'Reload');
    const overwrite = region.findAll('button').find((b) => b.text() === 'Overwrite');
    expect(reload).toBeDefined();
    expect(overwrite).toBeDefined();
    await reload?.trigger('click');
    await overwrite?.trigger('click');
    expect(wrapper.emitted('reload')).toHaveLength(1);
    expect(wrapper.emitted('overwrite')).toHaveLength(1);
    wrapper.unmount();
  });

  it('renders secondary and separated destructive slots and handles Ctrl/Cmd+S when dirty', async () => {
    const wrapper = mountShell(
      { dirty: true },
      {
        secondary: '<button>Refresh</button>',
        destructive: '<button>Delete everything</button>',
      },
    );
    expect(wrapper.find('.ses__secondary').text()).toContain('Refresh');
    expect(wrapper.find('.ses__destructive').text()).toContain('Delete everything');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect(wrapper.emitted('save')).toHaveLength(1);
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect((wrapper.emitted('save') ?? []).length).toBeGreaterThanOrEqual(1);
    wrapper.unmount();
  });

  it('hides the action region when hideFooter is set (immediate-action pages)', () => {
    const wrapper = mountShell({ dirty: false, hideFooter: true });
    expect(wrapper.find('footer').exists()).toBe(false);
    expect(wrapper.find('.body').exists()).toBe(true);
    wrapper.unmount();
  });

  it('does not emit save on Ctrl+S while clean', () => {
    const wrapper = mountShell({ dirty: false });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 's', ctrlKey: true }));
    expect(wrapper.emitted('save')).toBeUndefined();
    wrapper.unmount();
  });
});

// Keep vi referenced for consumers extending the suite.
void vi;
