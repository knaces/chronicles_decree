// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import UModal from '@nuxt/ui/components/Modal.vue';
import DialogContainer from '../DialogContainer.vue';
import { MODAL_RESPONSIVE_CLASS } from '../dialog-responsive';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

function bodySlot(marker: string) {
  return () => h('p', { 'data-dialog-test-body': '' }, marker);
}

function accessibleDialogName(dialog: Element): string {
  const labelledBy = dialog.getAttribute('aria-labelledby');
  if (labelledBy) {
    const target = document.getElementById(labelledBy);
    if (target) return target.textContent?.trim() ?? '';
  }
  return dialog.getAttribute('aria-label') ?? '';
}

/**
 * Vendor hidden DialogTitle owns the single accessible name and the sole
 * heading (h2) in the dialog; labelledby references exactly that heading.
 */
function expectVendorDialogTitle(dialog: Element, title: string): Element {
  const headings = dialog.querySelectorAll<HTMLElement>(
    'h1,h2,h3,h4,h5,h6,[role="heading"]',
  );
  expect(headings).toHaveLength(1);
  const labelledBy = dialog.getAttribute('aria-labelledby');
  expect(labelledBy).toBeTruthy();
  const ids = (labelledBy ?? '').trim().split(/\s+/);
  expect(ids).toHaveLength(1);
  const titleEl = document.getElementById(ids[0]!);
  expect(titleEl).not.toBeNull();
  expect(headings[0]).toBe(titleEl);
  expect(titleEl?.tagName).toBe('H2');
  expect(titleEl?.textContent?.trim()).toBe(title);
  expect(dialog.getAttribute('aria-label')).toBeNull();
  expect(accessibleDialogName(dialog)).toBe(title);
  return titleEl!;
}

function expectSingleTitleAndClose(title: string): Element {
  const dialog = document.body.querySelector('[role="dialog"]');
  expect(dialog).not.toBeNull();
  // Native DialogTitle is the visible title, single heading, and accessible name.
  expectVendorDialogTitle(dialog!, title);
  expect(dialog!.querySelectorAll('button[aria-label="Close"]')).toHaveLength(1);
  return dialog!;
}

async function settleDialog(): Promise<void> {
  await nextTick();
  await flushPromises();
  await nextTick();
}

type FocusProps = {
  mode?: 'modal' | 'slideover';
  title?: string;
  draggable?: boolean;
  closable?: boolean;
  side?: 'left' | 'right';
};

type FocusSlot = (scope: { close: () => void }) => unknown;

function mountFocusHarness(extraProps: FocusProps = {}, extraSlots: Record<string, FocusSlot> = {}) {
  const state = reactive({ open: false });
  const wrapper = mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () => [
        h(
          'button',
          {
            type: 'button',
            'data-focus-trigger': '',
            onClick: () => {
              state.open = true;
            },
          },
          'Open dialog',
        ),
        h(
          DialogContainer,
          {
            mode: 'modal',
            title: 'Focus dialog',
            ...extraProps,
            open: state.open,
            'onUpdate:open': (value: boolean) => {
              state.open = value;
            },
          },
          { body: () => 'Focus body', ...extraSlots },
        ),
      ],
    },
    attachTo: document.body,
  });
  return { wrapper, state };
}

async function openFocusDialog(
  trigger: HTMLButtonElement,
): Promise<HTMLElement> {
  trigger.focus();
  expect(document.activeElement).toBe(trigger);
  trigger.click();
  await settleDialog();
  const dialog = document.body.querySelector<HTMLElement>('[role="dialog"]');
  expect(dialog).not.toBeNull();
  expect(dialog!.contains(document.activeElement)).toBe(true);
  return dialog!;
}

describe('DialogContainer', () => {
  it('renders an open modal in the document body with title, body, and close emit', async () => {
    const wrapper = mountInApp(DialogContainer, {
      props: { mode: 'modal', open: true, title: 'Edit card' },
      slots: { body: () => 'Modal body text' },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(document.body.querySelector('[data-dialog-surface]')).toBeNull();
    expect(document.body.querySelector('[data-slot="body"]')?.textContent).toContain('Modal body text');
    expectSingleTitleAndClose('Edit card');
    // Below md modal content fills the viewport (no floating margins).
    for (const token of MODAL_RESPONSIVE_CLASS.split(' ')) {
      expect(dialog!.classList.contains(token)).toBe(true);
    }

    const close = document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    expect(close).not.toBeNull();
    close!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false]);
  });

  it('renders an open slideover through USlideover on the requested side', async () => {
    const wrapper = mountInApp(DialogContainer, {
      props: { mode: 'slideover', open: true, title: 'Slide title', side: 'left' },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(document.body.querySelector('[data-dialog-surface]')).toBeNull();
    expect(document.body.querySelector('[data-side="left"]')).not.toBeNull();
    expectSingleTitleAndClose('Slide title');
    expect(accessibleDialogName(dialog!)).toBe('Slide title');
  });

  it('forwards native title, actions, body, and footer slots with controlled close scope', async () => {
    const wrapper = mountInApp(DialogContainer, {
      props: { mode: 'modal', open: true, title: 'Fallback title', closable: false },
      slots: {
        title: () => 'Slot title',
        actions: () => h('button', { 'data-dialog-action': '' }, 'Action'),
        body: (scope: { close: () => void }) =>
          h('button', { 'data-dialog-body-close': '', onClick: scope.close }, 'Body close'),
        footer: (scope: { close: () => void }) =>
          h('button', { 'data-dialog-footer-close': '', onClick: scope.close }, 'Footer close'),
      },
    });
    await settleDialog();

    const dialog = document.body.querySelector('[role="dialog"]')!;
    expectVendorDialogTitle(dialog, 'Slot title');
    expect(dialog.querySelector('[data-dialog-action]')).not.toBeNull();
    expect(dialog.querySelector('[data-dialog-body-close]')?.closest('[data-slot="body"]')).not.toBeNull();
    expect(dialog.querySelector('[data-dialog-footer-close]')?.closest('[data-slot="footer"]')).not.toBeNull();
    expect(dialog.querySelector('[data-dialog-footer-close]')?.closest('[data-slot="body"]')).toBeNull();
    expect(dialog.querySelector('button[aria-label="Close"]')).toBeNull();

    dialog.querySelector<HTMLButtonElement>('[data-dialog-body-close]')!.click();
    await settleDialog();
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false]);
  });

  it('delegates draggable modals to DraggableDialog (floating surface) and renders nothing when closed', async () => {
    const closed = mountInApp(DialogContainer, {
      props: { mode: 'modal', open: false, title: 'Hidden' },
    });
    await closed.vm.$nextTick();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    const wrapper = mountInApp(DialogContainer, {
      props: { mode: 'modal', open: true, title: 'Drag me', draggable: true },
      slots: { body: bodySlot('Floating body') },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();
    expect(document.body.querySelector('[data-dialog-surface][data-floating="true"]')).not.toBeNull();
    expect(document.body.querySelector('[data-container-body]')?.textContent).toContain('Floating body');
    const dialog = document.body.querySelector('[role="dialog"]');
    const visibleTitles = dialog?.querySelectorAll('[data-container-header] [data-container-title]');
    expect(visibleTitles).toHaveLength(1);
    expect(visibleTitles?.[0]?.tagName).toBe('SPAN');
    expect(visibleTitles?.[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(
      dialog?.querySelectorAll('[data-container-header] h1, [data-container-header] h2'),
    ).toHaveLength(0);
    expect(dialog).not.toBeNull();
    expectVendorDialogTitle(dialog!, 'Drag me');
  });

  it('does not open a tooltip when dialog open auto-focus lands on Close', async () => {
    const { wrapper } = mountFocusHarness({ title: 'Tooltip focus' });
    const trigger = document.body.querySelector<HTMLButtonElement>('[data-focus-trigger]')!;
    const dialog = await openFocusDialog(trigger);
    const close = dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    expect(close).not.toBeNull();
    expect(document.activeElement).toBe(close);
    // Native Close receives programmatic focus without creating a tooltip layer.
    expect(document.body.querySelector('[role="tooltip"]')).toBeNull();

    // Accessible name stays on the close control; closing and returning works.
    close!.click();
    await settleDialog();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    wrapper.unmount();
  });

  it('moves focus into the modal and returns it to the trigger on close (vendor focus trap)', async () => {
    const state = reactive({ open: false });
    const wrapper = mount(UApp, {
      props: { toaster: null },
      slots: {
        default: () => [
          h(
            'button',
            {
              type: 'button',
              'data-focus-trigger': '',
              onClick: () => {
                state.open = true;
              },
            },
            'Open dialog',
          ),
          h(
            DialogContainer,
            {
              mode: 'modal',
              open: state.open,
              title: 'Focus dialog',
              'onUpdate:open': (value: boolean) => {
                state.open = value;
              },
            },
            { body: () => 'Focus body' },
          ),
        ],
      },
      attachTo: document.body,
    });

    const trigger = document.body.querySelector<HTMLButtonElement>('[data-focus-trigger]');
    expect(trigger).not.toBeNull();
    trigger!.focus();
    expect(document.activeElement).toBe(trigger);

    trigger!.click();
    await nextTick();
    await flushPromises();
    await nextTick();

    const dialog = document.body.querySelector('[role="dialog"]');
    expect(dialog).not.toBeNull();
    expect(dialog!.contains(document.activeElement)).toBe(true);

    const close = dialog!.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    expect(close).not.toBeNull();
    close!.click();
    await nextTick();
    await flushPromises();
    await nextTick();

    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    wrapper.unmount();
  });

  it('traps focus in a draggable modal and returns it to the trigger on Close', async () => {
    const { wrapper } = mountFocusHarness({ draggable: true, title: 'Draggable focus' });
    const trigger = document.body.querySelector<HTMLButtonElement>('[data-focus-trigger]')!;
    const dialog = await openFocusDialog(trigger);
    expect(document.body.querySelector('[data-dialog-surface][data-floating="true"]')).not.toBeNull();
    expectVendorDialogTitle(dialog, 'Draggable focus');

    dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    await settleDialog();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    wrapper.unmount();
  });

  it('traps focus in a slideover and returns it to the trigger on Close', async () => {
    const { wrapper } = mountFocusHarness({
      mode: 'slideover',
      title: 'Slideover focus',
      side: 'left',
    });
    const trigger = document.body.querySelector<HTMLButtonElement>('[data-focus-trigger]')!;
    const dialog = await openFocusDialog(trigger);
    expect(dialog.getAttribute('data-side')).toBe('left');
    expectVendorDialogTitle(dialog, 'Slideover focus');

    dialog.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
    await settleDialog();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    wrapper.unmount();
  });

  it('closes a closable=false dialog with Escape and returns focus to the trigger', async () => {
    const { wrapper } = mountFocusHarness({ closable: false, title: 'No close button' });
    const trigger = document.body.querySelector<HTMLButtonElement>('[data-focus-trigger]')!;
    const dialog = await openFocusDialog(trigger);
    expect(dialog.querySelector('button[aria-label="Close"]')).toBeNull();
    expectVendorDialogTitle(dialog, 'No close button');

    // Dispatch Escape from the focused element inside the vendor focus trap.
    (document.activeElement ?? dialog).dispatchEvent(
      new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
    );
    await settleDialog();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    wrapper.unmount();
  });

  it('passes fullscreen through to the modal content and rejects invalid fullscreen combinations', async () => {
    const wrapper = mountInApp(DialogContainer, {
      props: { mode: 'modal', open: true, title: 'Viewer', fullscreen: true },
      slots: { body: bodySlot('Fullscreen body') },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const content = document.body.querySelector('[role="dialog"]');
    expect(content).not.toBeNull();
    expect(content?.className).toContain('inset-0');
    expect(document.body.querySelector('[data-slot="body"]')?.textContent).toContain(
      'Fullscreen body',
    );

    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    expect(() =>
      mountInApp(DialogContainer, {
        props: { mode: 'slideover', open: true, title: 'Nope', fullscreen: true },
      }),
    ).toThrow(/fullscreen is only supported in modal mode/);
    expect(() =>
      mountInApp(DialogContainer, {
        props: { mode: 'modal', open: true, title: 'Nope', fullscreen: true, draggable: true },
      }),
    ).toThrow(/fullscreen cannot be combined with draggable/);
    warn.mockRestore();
    error.mockRestore();
  });
});

describe('DialogContainer in the overlay stack', () => {
  it('tells its owner when it has left, so the closed dialog is unmounted', async () => {
    const left = vi.fn();
    const wrapper = mount(UApp, {
      attachTo: document.body,
      slots: { default: () => h(DialogContainer, { open: true, title: 'A', 'onAfter:leave': left }) },
    });
    await settleDialog();
    wrapper.findComponent(UModal).vm.$emit('after:leave');
    expect(left).toHaveBeenCalledOnce();
  });
});
