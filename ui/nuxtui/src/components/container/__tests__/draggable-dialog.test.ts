// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import DraggableDialog from '../DraggableDialog.vue';
import { centerDialogPosition, clampDialogPosition, isInteractiveDragTarget } from '../dialog-drag';
import { FLOATING_DIALOG_RESPONSIVE_CLASS } from '../dialog-responsive';
import { mountInApp } from './mount';

enableAutoUnmount(afterEach);

describe('DraggableDialog', () => {
  it('mounts through the UModal content slot with a floating surface and drag handle', async () => {
    const wrapper = mountInApp(DraggableDialog, {
      props: { open: true, title: 'Move me' },
      slots: {
        body: () => 'Draggable body',
        footer: () => 'Footer actions',
      },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const surface = document.body.querySelector<HTMLElement>('[data-dialog-surface]');
    expect(surface).not.toBeNull();
    expect(surface!.getAttribute('data-floating')).toBe('true');
    expect(surface!.textContent).toContain('Draggable body');
    expect(surface!.textContent).toContain('Footer actions');
    expect(surface!.style.left).toMatch(/px$/);
    expect(surface!.style.top).toMatch(/px$/);
    // Below md the floating surface fills the viewport with no floating margins.
    for (const token of FLOATING_DIALOG_RESPONSIVE_CLASS.split(' ')) {
      expect(surface!.classList.contains(token)).toBe(true);
    }

    const dialog = document.body.querySelector('[role="dialog"]');
    const handle = document.body.querySelector('[data-dialog-drag-handle]');
    expect(handle).not.toBeNull();
    const visibleTitles = handle!.querySelectorAll('[data-container-header] [data-container-title]');
    expect(visibleTitles).toHaveLength(1);
    expect(visibleTitles[0]?.tagName).toBe('SPAN');
    expect(visibleTitles[0]?.getAttribute('aria-hidden')).toBe('true');
    expect(visibleTitles[0]?.textContent).toContain('Move me');
    expect(handle!.querySelectorAll('h1, h2, [role="heading"]')).toHaveLength(0);
    const headings = dialog!.querySelectorAll('h1, h2, h3, [role="heading"]');
    expect(headings).toHaveLength(1);
    expect(headings[0]?.tagName).toBe('H2');
    const labelledBy = dialog!.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    expect(dialog!.getAttribute('aria-label')).toBeNull();
    expect(document.getElementById(labelledBy!)).toBe(headings[0]);
    expect(headings[0]?.textContent?.trim()).toBe('Move me');
    expect(dialog!.querySelectorAll('button[aria-label="Close"]')).toHaveLength(1);

    const close = document.body.querySelector<HTMLButtonElement>('button[aria-label="Close"]');
    close!.click();
    await wrapper.vm.$nextTick();
    expect(wrapper.emitted('update:open')?.[0]).toEqual([false]);
  });

  it('clamps dialog positions inside the viewport and centers on reset', () => {
    const size = { width: 400, height: 300 };
    const viewport = { width: 1024, height: 768 };
    expect(clampDialogPosition({ x: -40, y: -10 }, size, viewport)).toEqual({ x: 0, y: 0 });
    expect(clampDialogPosition({ x: 900, y: 900 }, size, viewport)).toEqual({ x: 624, y: 468 });
    expect(clampDialogPosition({ x: 100, y: 100 }, size, viewport)).toEqual({ x: 100, y: 100 });
    // Larger than the viewport pins to the top-left.
    expect(clampDialogPosition({ x: 50, y: 50 }, { width: 1200, height: 900 }, viewport)).toEqual({ x: 0, y: 0 });
    expect(centerDialogPosition(size, viewport)).toEqual({ x: 312, y: 234 });

    const button = document.createElement('button');
    const inner = document.createElement('span');
    button.appendChild(inner);
    const plain = document.createElement('div');
    expect(isInteractiveDragTarget(button)).toBe(true);
    expect(isInteractiveDragTarget(inner)).toBe(true);
    expect(isInteractiveDragTarget(plain)).toBe(false);
    expect(isInteractiveDragTarget(null)).toBe(false);
  });
});
