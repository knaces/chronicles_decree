// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import ConfirmDialog from '../ConfirmDialog.vue';
import { mountInApp } from '@/components/container/__tests__/mount';

enableAutoUnmount(afterEach);

function bodyButton(selector: string): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(selector);
}

describe('ConfirmDialog', () => {
  it('renders the title, message, and buttons and forwards confirm/cancel', async () => {
    const wrapper = mountInApp(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete chat',
        message: 'Delete chat #c1 "Story"? This cannot be undone.',
        confirmLabel: 'Delete chat',
        cancelLabel: 'Keep',
        destructive: true,
      },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(document.body.querySelector('[data-container-header] [data-container-title]')?.textContent).toContain(
      'Delete chat',
    );
    expect(document.body.querySelector('[data-dialog-surface]')?.textContent).toContain(
      'Delete chat #c1 "Story"? This cannot be undone.',
    );

    const confirm = bodyButton('[data-confirm-dialog-confirm]');
    const cancel = bodyButton('[data-confirm-dialog-cancel]');
    expect(confirm?.textContent).toContain('Delete chat');
    expect(cancel?.textContent).toContain('Keep');

    cancel!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false]);
    expect(wrapper.emitted('confirm')).toBeUndefined();

    confirm!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('confirm')).toHaveLength(1);
  });

  it('shows an inline error alert and disables both buttons while busy', async () => {
    const wrapper = mountInApp(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete chat',
        message: 'Delete chat #c1?',
        error: 'Unable to delete chat #c1',
        busy: true,
      },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const alert = document.body.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Unable to delete chat #c1');

    const confirm = bodyButton('[data-confirm-dialog-confirm]');
    const cancel = bodyButton('[data-confirm-dialog-cancel]');
    expect(confirm?.disabled).toBe(true);
    expect(cancel?.disabled).toBe(true);
    expect(confirm?.getAttribute('aria-busy')).toBe('true');
    expect(document.body.querySelector('button[aria-label="Close"]')).toBeNull();

    confirm!.click();
    cancel!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('confirm')).toBeUndefined();
    expect(wrapper.emitted('cancel')).toBeUndefined();
  });

  it('disables only confirm with a precondition reason while cancel stays available', async () => {
    const wrapper = mountInApp(ConfirmDialog, {
      props: {
        open: true,
        title: 'Delete item',
        message: 'Delete item x1?',
        confirmDisabled: true,
        confirmDisabledReason: 'Save the draft before deleting.',
      },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    expect(
      document.body.querySelector('[data-confirm-dialog-reason]')?.textContent,
    ).toContain('Save the draft before deleting.');
    const confirm = bodyButton('[data-confirm-dialog-confirm]');
    const cancel = bodyButton('[data-confirm-dialog-cancel]');
    expect(confirm?.disabled).toBe(true);
    expect(cancel?.disabled).toBe(false);

    confirm!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('confirm')).toBeUndefined();

    cancel!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('cancel')).toHaveLength(1);
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false]);
  });
});
