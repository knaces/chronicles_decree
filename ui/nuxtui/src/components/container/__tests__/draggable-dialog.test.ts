// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('uses the title slot for both the visible title and accessible DialogTitle', async () => {
    const wrapper = mountInApp(DraggableDialog, {
      props: { open: true, title: 'Prop title' },
      slots: { title: () => 'Slot title' },
    });
    await wrapper.vm.$nextTick();
    await wrapper.vm.$nextTick();

    const dialog = document.body.querySelector('[role="dialog"]')!;
    const labelledBy = dialog.getAttribute('aria-labelledby');
    expect(labelledBy).toBeTruthy();
    const accessibleTitle = document.getElementById(labelledBy!);
    expect(accessibleTitle?.textContent?.trim()).toBe('Slot title');
    expect(dialog.querySelector('[data-container-title]')?.textContent).toContain('Slot title');
    expect(dialog.querySelectorAll('h1, h2, h3, [role="heading"]')).toHaveLength(1);
  });

  it('clamps the floating surface to a resized viewport', async () => {
    const originalWidth = window.innerWidth;
    const originalHeight = window.innerHeight;
    const wrapper = mountInApp(DraggableDialog, {
      props: { open: true, title: 'Resize me' },
    });
    try {
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();
      const surface = document.body.querySelector<HTMLElement>('[data-dialog-surface]')!;
      vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
        width: 500,
        height: 400,
        top: 0,
        left: 0,
        right: 500,
        bottom: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      } as DOMRect);

      Object.defineProperty(window, 'innerWidth', { configurable: true, value: 300 });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: 200 });
      window.dispatchEvent(new Event('resize'));
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();

      expect(surface.style.left).toBe('0px');
      expect(surface.style.top).toBe('0px');
    } finally {
      Object.defineProperty(window, 'innerWidth', { configurable: true, value: originalWidth });
      Object.defineProperty(window, 'innerHeight', { configurable: true, value: originalHeight });
    }
  });

  it.each([
    { wide: true, fine: true },
    { wide: false, fine: true },
    { wide: true, fine: false },
  ])('honors title-bar drag policy (wide=$wide fine=$fine)', async ({ wide, fine }) => {
    const matchMedia = window.matchMedia.bind(window);
    const media = vi.spyOn(window, 'matchMedia').mockImplementation((query) => {
      const result = matchMedia(query);
      if (query === '(min-width: 768px)' || query === '(hover: hover) and (pointer: fine)') {
        Object.defineProperty(result, 'matches', { configurable: true, value: query === '(min-width: 768px)' ? wide : fine });
      }
      return result;
    });
    try {
      const wrapper = mountInApp(DraggableDialog, { props: { open: true, title: 'Drag me' } });
      await wrapper.vm.$nextTick();
      await wrapper.vm.$nextTick();
      const surface = document.body.querySelector<HTMLElement>('[data-dialog-surface]')!;
      const title = surface.querySelector<HTMLElement>('[data-container-title]')!;
      const bounds = vi.spyOn(surface, 'getBoundingClientRect').mockReturnValue({
        x: 100, y: 100, left: 100, top: 100, width: 300, height: 200,
        right: 400, bottom: 300, toJSON: () => ({}),
      } as DOMRect);
      expect(surface.querySelector('[data-drag-handle]') !== null).toBe(wide && fine);
      const initial = { left: surface.style.left, top: surface.style.top };
      const pointer = (type: string, x: number, y: number) => new PointerEvent(type, {
        bubbles: true, pointerType: 'mouse', button: 0, clientX: x, clientY: y,
      });
      title.dispatchEvent(pointer('pointerdown', 120, 120));
      window.dispatchEvent(pointer('pointermove', 300, 250));
      window.dispatchEvent(pointer('pointerup', 300, 250));
      await wrapper.vm.$nextTick();
      if (wide && fine) {
        expect(surface.style.left).toBe('280px');
        expect(surface.style.top).toBe('230px');
      } else {
        expect(surface.style.left).toBe(initial.left);
        expect(surface.style.top).toBe(initial.top);
      }
      bounds.mockRestore();
    } finally {
      media.mockRestore();
    }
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
