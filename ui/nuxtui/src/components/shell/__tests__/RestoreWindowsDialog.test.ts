// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, provide, ref } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import { closeOverlay, openOverlay } from '@/surfaces/overlay';
import { OVERLAY_DIALOG_FOOTER_KEY } from '@/composables/overlay-dialog-footer';

const mocks = vi.hoisted(() => ({
  ui: null as any,
  openSurfaceWindow: vi.fn(),
  restoreWindows: vi.fn(),
  toastAdd: vi.fn(),
}));

vi.mock('@nuxt/ui/composables/useToast', () => ({
  useToast: () => ({ add: mocks.toastAdd }),
}));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const ui = reactive({ openWindows: [] as any[] });
  mocks.ui = ui;
  return { useUiStateStore: () => ui };
});

vi.mock('@/surfaces/windows', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/surfaces/windows')>();
  return {
    ...actual,
    openSurfaceWindow: mocks.openSurfaceWindow,
    restoreWindows: mocks.restoreWindows,
  };
});

import RestoreWindowsDialog from '../RestoreWindowsDialog.vue';

enableAutoUnmount(afterEach);

function mountDialog() {
  return mount(UApp, {
    props: { toaster: null },
    slots: {
      default: () =>
        h(RestoreWindowsDialog, { context: { surfaceId: 'app.restore-windows' } }),
    },
    attachTo: document.body,
  });
}

function mountDialogWithFooterTarget() {
  const target = ref<HTMLElement | null>(null);
  const Host = defineComponent({
    setup() {
      provide(OVERLAY_DIALOG_FOOTER_KEY, {
        target,
        busy: ref(false),
        unsaved: ref(false),
        close: () => undefined,
      });
      return () =>
        h('div', [
          h(RestoreWindowsDialog, { context: { surfaceId: 'app.restore-windows' } }),
          h('div', { ref: target, 'data-restore-footer-target': '' }),
        ]);
    },
  });
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(Host) },
    attachTo: document.body,
  });
}

async function settle(): Promise<void> {
  await flushPromises();
}

function record(overrides: Record<string, unknown> & { surface: string }) {
  return {
    instanceKey: 'profile',
    host: 'window',
    open: true,
    openedAt: 1,
    ...overrides,
  };
}

function body(selector: string): HTMLElement | null {
  return document.body.querySelector<HTMLElement>(selector);
}

describe('RestoreWindowsDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.openSurfaceWindow.mockReturnValue({ ok: true, window: {} as Window });
    mocks.restoreWindows.mockReturnValue({ opened: 1, blocked: 0, closedOrphans: 0 });
    closeOverlay();
    document.body.innerHTML = '';
  });

  it('shows an empty state and disables Restore all when no open windows exist', async () => {
    mocks.ui.openWindows = [];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialog();
    await settle();

    expect(body('[data-restore-windows]')).not.toBeNull();
    expect(body('[data-restore-empty]')?.textContent).toContain('No open windows to restore.');
    expect(document.body.querySelectorAll('[data-restore-window-row]')).toHaveLength(0);
    const restoreAll = body('[data-restore-all]') as HTMLButtonElement | null;
    expect(restoreAll).not.toBeNull();
    expect(restoreAll?.disabled).toBe(true);
    restoreAll?.click();
    expect(mocks.restoreWindows).not.toHaveBeenCalled();
  });

  it('lists only window-hostable records for known surfaces with human titles and context', async () => {
    mocks.ui.openWindows = [
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
      record({
        surface: 'chat.settings',
        instanceKey: 'chat:c2',
        context: { chat: 'c2', tab: 'history' },
      }),
      record({
        surface: 'chat.context',
        instanceKey: 'chat:c3',
        context: { chat: 'c3' },
      }),
      record({ surface: 'chat.media', instanceKey: 'chat:c1', host: 'panel' }),
      record({ surface: 'ghost.surface', instanceKey: 'ghost' }),
      // Known surface that does not declare the window host (overlay-only).
      record({ surface: 'app.shortcuts', instanceKey: 'profile', context: undefined }),
    ];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialog();
    await settle();

    const rows = Array.from(document.body.querySelectorAll<HTMLElement>('[data-restore-window-row]'));
    expect(rows.map((row) => row.getAttribute('data-restore-surface'))).toEqual([
      'chat.party',
      'chat.settings',
      'chat.context',
    ]);
    expect(rows.map((row) => row.querySelector('[data-restore-window-title]')?.textContent?.trim())).toEqual([
      'Party',
      'Chat settings',
      'Context',
    ]);
    expect(rows.some((row) => row.getAttribute('data-restore-surface') === 'app.shortcuts')).toBe(false);
    expect(body('[data-restore-empty]')).toBeNull();
    const restoreAll = body('[data-restore-all]') as HTMLButtonElement | null;
    expect(restoreAll?.disabled).toBe(false);
  });

  it('shows the empty state and disables Restore all when only non-window or orphan records exist', async () => {
    mocks.ui.openWindows = [
      record({ surface: 'chat.media', instanceKey: 'chat:c1', host: 'panel' }),
      record({ surface: 'ghost.surface', instanceKey: 'ghost' }),
      // Known registry surface that cannot open in a window (no-op Open absent).
      record({ surface: 'app.shortcuts', instanceKey: 'profile', host: 'window' }),
      record({ surface: 'guided.dialog', instanceKey: 'profile', host: 'window' }),
      // Stale per-chat media key no longer matches the per-image context key.
      record({
        surface: 'media.lightbox',
        instanceKey: 'chat:c1',
        host: 'window',
        context: { chat: 'c1', extra: { image: 'i1' } },
      }),
    ];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialog();
    await settle();

    expect(body('[data-restore-empty]')?.textContent).toContain('No open windows to restore.');
    expect(document.body.querySelectorAll('[data-restore-window-row]')).toHaveLength(0);
    const restoreAll = body('[data-restore-all]') as HTMLButtonElement | null;
    expect(restoreAll?.disabled).toBe(true);
    restoreAll?.click();
    expect(mocks.restoreWindows).not.toHaveBeenCalled();
  });

  it('reopens one record explicitly with the parsed context and surfaceId', async () => {
    mocks.ui.openWindows = [
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
      record({
        surface: 'chat.settings',
        instanceKey: 'chat:c2',
        context: { chat: 'c2', tab: 'history', extra: { mode: 'grid' } },
      }),
      record({
        surface: 'library.editor',
        instanceKey: 'entity:lorebook:b1',
        context: { entity_kind: 'lorebook', entity_id: 'b1' },
      }),
    ];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialog();
    await settle();

    const openButtons = Array.from(
      document.body.querySelectorAll<HTMLButtonElement>('[data-restore-window-open]'),
    );
    expect(openButtons).toHaveLength(3);
    expect(openButtons[0]?.getAttribute('aria-label')).toBe('Open Party in a new window');
    openButtons[0]?.click();
    expect(mocks.openSurfaceWindow).toHaveBeenNthCalledWith(
      1,
      'chat.party',
      { surfaceId: 'chat.party', chatId: 'c1' },
      'chat:c1',
    );

    openButtons[1]?.click();
    expect(mocks.openSurfaceWindow).toHaveBeenNthCalledWith(
      2,
      'chat.settings',
      {
        surfaceId: 'chat.settings',
        chatId: 'c2',
        tab: 'history',
        extra: { mode: 'grid' },
      },
      'chat:c2',
    );

    expect(openButtons[2]?.getAttribute('aria-label')).toBe('Open Editor in a new window');
    openButtons[2]?.click();
    expect(mocks.openSurfaceWindow).toHaveBeenNthCalledWith(
      3,
      'library.editor',
      {
        surfaceId: 'library.editor',
        entityKind: 'lorebook',
        entityId: 'b1',
      },
      'entity:lorebook:b1',
    );
  });

  it('notices when a single Open is blocked by the browser and keeps the record listed', async () => {
    mocks.openSurfaceWindow.mockReturnValue({ ok: false, reason: 'blocked' });
    mocks.ui.openWindows = [
      record({ surface: 'chat.party', instanceKey: 'chat:blocked', context: { chat: 'blocked' } }),
    ];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialog();
    await settle();

    const openButton = body('[data-restore-window-open]') as HTMLButtonElement | null;
    expect(openButton).not.toBeNull();
    openButton?.click();
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Popup blocked',
        color: 'warning',
        description: expect.stringContaining('Party'),
      }),
    );
    expect(document.body.querySelectorAll('[data-restore-window-row]')).toHaveLength(1);
  });

  it('notices when Restore all is blocked and leaves records listed for retry', async () => {
    mocks.restoreWindows.mockReturnValue({ opened: 0, blocked: 2, closedOrphans: 0 });
    mocks.ui.openWindows = [
      record({ surface: 'chat.party', instanceKey: 'chat:b1', context: { chat: 'b1' } }),
      record({ surface: 'chat.context', instanceKey: 'chat:b2', context: { chat: 'b2' } }),
    ];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialog();
    await settle();

    const restoreAll = body('[data-restore-all]') as HTMLButtonElement | null;
    expect(restoreAll).not.toBeNull();
    restoreAll?.click();
    expect(mocks.restoreWindows).toHaveBeenCalledTimes(1);
    expect(mocks.toastAdd).toHaveBeenCalledWith(
      expect.objectContaining({
        title: 'Some windows were blocked',
        color: 'warning',
        description: expect.stringContaining('2 windows'),
      }),
    );
    expect(document.body.querySelectorAll('[data-restore-window-row]')).toHaveLength(2);
  });

  it('restores every record through restoreWindows and leaves dismissal to the host', async () => {
    mocks.ui.openWindows = [
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
      record({ surface: 'chat.context', instanceKey: 'chat:c2', context: { chat: 'c2' } }),
    ];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialog();
    await settle();

    const restoreAll = body('[data-restore-all]') as HTMLButtonElement | null;
    expect(restoreAll).not.toBeNull();
    restoreAll?.click();
    expect(mocks.restoreWindows).toHaveBeenCalledTimes(1);
    expect(mocks.openSurfaceWindow).not.toHaveBeenCalled();

    expect(body('[data-restore-close]')).toBeNull();
  });

  it('pins Restore actions into the overlay footer target when hosted', async () => {
    mocks.ui.openWindows = [
      record({ surface: 'chat.party', instanceKey: 'chat:c1', context: { chat: 'c1' } }),
    ];
    openOverlay('app.restore-windows', { surfaceId: 'app.restore-windows' });
    mountDialogWithFooterTarget();
    await settle();

    const target = body('[data-restore-footer-target]');
    expect(target).not.toBeNull();
    expect(target?.querySelector('[data-restore-all]')).not.toBeNull();
    expect(target?.querySelector('[data-restore-close]')).toBeNull();
    expect(body('[data-restore-windows] [data-restore-all]')).toBeNull();
  });
});
