// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { WindowRecord } from '../../stores/uistate-core';

const h = vi.hoisted(() => ({
  ui: null as any,
}));

vi.mock('@/stores', () => ({
  useUiStateStore: () => h.ui,
}));

import {
  buildWindowRecord,
  closeTrackedSurfaceWindow,
  dockSurfaceWindow,
  focusOrReopenSurfaceWindow,
  focusSurfaceWindow,
  isRestorableWindowRecord,
  openSurfaceWindow,
  openWindowCount,
  restoreBlockedNotice,
  restoreWindows,
  windowOpenFailureNotice,
} from '../windows';

const opened: WindowRecord[] = [];

beforeEach(() => {
  opened.length = 0;
  h.ui = {
    recordWindowOpen: vi.fn(async (record: WindowRecord) => {
      opened.push(record);
      return true;
    }),
    markWindowOpen: vi.fn(async () => true),
    recordWindowClosed: vi.fn(async () => true),
    openWindows: [] as WindowRecord[],
  };
});

afterEach(() => {
  vi.restoreAllMocks();
});

function okWindow(win: Window) {
  return { ok: true, window: win };
}

describe('window record builder', () => {
  it('builds the shared ui.windows record input with serialized context', () => {
    expect(
      buildWindowRecord(
        'chat.party',
        { surfaceId: 'chat.party', chatId: 'c1', tab: 'roster', extra: { mode: 'grid' } },
        'chat:c1',
      ),
    ).toEqual({
      surface: 'chat.party',
      instanceKey: 'chat:c1',
      host: 'window',
      context: { chat: 'c1', tab: 'roster', extra: { mode: 'grid' } },
    });

    expect(buildWindowRecord('app.shortcuts', { surfaceId: 'app.shortcuts' }, 'profile')).toEqual({
      surface: 'app.shortcuts',
      instanceKey: 'profile',
      host: 'window',
    });
  });

  it('reuses the builder payload when opening a surface window', async () => {
    const win = { closed: false, focus: vi.fn(), close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(win);
    const result = openSurfaceWindow('chat.party', { surfaceId: 'chat.party', chatId: 'c1' });
    expect(result).toEqual(okWindow(win));
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0]?.[0])).toContain('/popout/chat.party?chat=c1');
    expect(open.mock.calls[0]?.[1]).toBe('surface:chat.party:chat:c1');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toMatchObject({
      surface: 'chat.party',
      instanceKey: 'chat:c1',
      host: 'window',
    });
    expect(opened[0]?.context).toEqual({ chat: 'c1' });

    await dockSurfaceWindow('chat.party', 'chat:c1');
  });

  it('focuses a tracked instance by target name and records the open instance again', async () => {
    const focus = vi.fn();
    const win = { closed: false, focus, close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(win);
    const ctx = { surfaceId: 'chat.party', chatId: 'focus-chat' };

    expect(openSurfaceWindow('chat.party', ctx)).toEqual(okWindow(win));
    expect(open).toHaveBeenCalledTimes(1);
    expect(open.mock.calls[0]?.[1]).toBe('surface:chat.party:chat:focus-chat');
    expect(opened).toHaveLength(1);

    expect(openSurfaceWindow('chat.party', ctx)).toEqual(okWindow(win));
    expect(open).toHaveBeenCalledTimes(1);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(opened).toHaveLength(2);
    expect(opened[1]).toEqual(opened[0]);
    expect(h.ui.recordWindowOpen).toHaveBeenCalledTimes(2);

    await dockSurfaceWindow('chat.party', 'chat:focus-chat');
  });

  it('returns a blocked result and records nothing when the browser blocks the popup', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    expect(
      openSurfaceWindow('chat.party', { surfaceId: 'chat.party', chatId: 'blocked' }),
    ).toEqual({ ok: false, reason: 'blocked' });
    expect(opened).toHaveLength(0);
    expect(h.ui.recordWindowOpen).not.toHaveBeenCalled();
  });

  it('refuses surfaces that do not declare the window host', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    expect(openSurfaceWindow('chats.new')).toEqual({ ok: false, reason: 'not-hostable' });
    expect(openSurfaceWindow('guided.dialog')).toEqual({ ok: false, reason: 'not-hostable' });
    expect(openSurfaceWindow('ghost')).toEqual({ ok: false, reason: 'unknown-surface' });
    expect(open).not.toHaveBeenCalled();
    expect(opened).toHaveLength(0);
  });

  it('keys lightbox and inspector windows per image and focuses the same image', async () => {
    const focus = vi.fn();
    const win1 = { closed: false, focus, close: vi.fn() } as unknown as Window;
    const win2 = { closed: false, focus, close: vi.fn() } as unknown as Window;
    const open = vi
      .spyOn(window, 'open')
      .mockReturnValueOnce(win1)
      .mockReturnValueOnce(win2);
    const i1 = { surfaceId: 'media.lightbox', chatId: 'cimg', extra: { image: 'i1' } };
    const i2 = { surfaceId: 'media.lightbox', chatId: 'cimg', extra: { image: 'i2' } };

    expect(openSurfaceWindow('media.lightbox', i1)).toEqual(okWindow(win1));
    expect(openSurfaceWindow('media.lightbox', i2)).toEqual(okWindow(win2));
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[0]?.[1]).toBe('surface:media.lightbox:chat:cimg:image:i1');
    expect(open.mock.calls[1]?.[1]).toBe('surface:media.lightbox:chat:cimg:image:i2');
    expect(String(open.mock.calls[0]?.[0])).toContain('/popout/media.lightbox?chat=cimg&image=i1');
    expect(String(open.mock.calls[1]?.[0])).toContain('/popout/media.lightbox?chat=cimg&image=i2');
    expect(opened.map((record) => record.instanceKey)).toEqual([
      'chat:cimg:image:i1',
      'chat:cimg:image:i2',
    ]);
    expect(opened.map((record) => record.context)).toEqual([
      { chat: 'cimg', extra: { image: 'i1' } },
      { chat: 'cimg', extra: { image: 'i2' } },
    ]);

    // Same image focuses the existing window and re-sends the same pinned record.
    expect(openSurfaceWindow('media.lightbox', i1)).toEqual(okWindow(win1));
    expect(open).toHaveBeenCalledTimes(2);
    expect(focus).toHaveBeenCalledTimes(1);
    expect(opened).toHaveLength(3);
    expect(opened[2]).toEqual(opened[0]);

    await dockSurfaceWindow('media.lightbox', 'chat:cimg:image:i1');
    await dockSurfaceWindow('media.lightbox', 'chat:cimg:image:i2');
  });

  it('keys media.inspector per image with chat-base fallback and rejects mismatched keys', async () => {
    const win = { closed: false, focus: vi.fn(), close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(win);
    const i7 = { surfaceId: 'media.inspector', chatId: 'cinsp', extra: { image: 'i7' } };

    expect(openSurfaceWindow('media.inspector', i7)).toEqual(okWindow(win));
    expect(open.mock.calls[0]?.[1]).toBe('surface:media.inspector:chat:cinsp:image:i7');
    expect(String(open.mock.calls[0]?.[0])).toContain(
      '/popout/media.inspector?chat=cinsp&image=i7',
    );
    expect(opened[0]).toMatchObject({
      surface: 'media.inspector',
      instanceKey: 'chat:cinsp:image:i7',
    });

    expect(openSurfaceWindow('media.inspector', i7, 'chat:cinsp')).toEqual({
      ok: false,
      reason: 'invalid-instance-key',
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(opened).toHaveLength(1);

    await dockSurfaceWindow('media.inspector', 'chat:cinsp:image:i7');

    const noImage = { surfaceId: 'media.inspector', chatId: 'cnoimg' };
    expect(openSurfaceWindow('media.inspector', noImage)).toEqual(okWindow(win));
    expect(open.mock.calls[1]?.[1]).toBe('surface:media.inspector:chat:cnoimg');
    expect(opened[1]).toMatchObject({
      surface: 'media.inspector',
      instanceKey: 'chat:cnoimg',
    });
    await dockSurfaceWindow('media.inspector', 'chat:cnoimg');
  });
});

describe('window dock/focus helpers', () => {
  it('docks an untracked window by marking the record closed (tombstone)', async () => {
    await dockSurfaceWindow('chat.party', 'chat:untracked');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:untracked');
    expect(h.ui.markWindowOpen).not.toHaveBeenCalled();
  });

  it('closes a tracked popup without writing a tombstone and reports untracked closes', async () => {
    const closeMock = vi.fn();
    const win = { closed: false, focus: vi.fn(), close: closeMock } as unknown as Window;
    vi.spyOn(window, 'open').mockReturnValue(win);
    expect(openSurfaceWindow('chat.party', { surfaceId: 'chat.party', chatId: 'track-close' })).toEqual(
      okWindow(win),
    );
    expect(closeTrackedSurfaceWindow('chat.party', 'chat:track-close')).toBe(true);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
    expect(closeTrackedSurfaceWindow('chat.party', 'chat:track-close')).toBe(false);
    await dockSurfaceWindow('chat.party', 'chat:track-close');
  });

  it('focuses a live tracked popup without reopening or tombstoning', async () => {
    const focus = vi.fn();
    const win = { closed: false, focus, close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(win);
    expect(
      openSurfaceWindow('chat.party', { surfaceId: 'chat.party', chatId: 'focus-live' }),
    ).toEqual(okWindow(win));

    expect(focusOrReopenSurfaceWindow('chat.party', 'chat:focus-live')).toEqual({
      ok: true,
      window: win,
      reopened: false,
    });
    expect(focus).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledTimes(1);
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
    await dockSurfaceWindow('chat.party', 'chat:focus-live');
  });

  it('reopens an untracked record from its persisted context and instance key', async () => {
    h.ui.openWindows = [
      {
        surface: 'chat.party',
        instanceKey: 'chat:reopen-chat',
        host: 'window',
        open: true,
        context: { chat: 'reopen-chat', tab: 'roster', extra: { mode: 'grid' } },
      },
    ];
    const win = { closed: false, focus: vi.fn(), close: vi.fn() } as unknown as Window;
    const open = vi.spyOn(window, 'open').mockReturnValue(win);

    expect(focusOrReopenSurfaceWindow('chat.party', 'chat:reopen-chat')).toEqual({
      ok: true,
      window: win,
      reopened: true,
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(String(open.mock.calls[0]?.[0])).toContain(
      '/popout/chat.party?chat=reopen-chat&mode=grid&tab=roster',
    );
    expect(open.mock.calls[0]?.[1]).toBe('surface:chat.party:chat:reopen-chat');
    expect(h.ui.recordWindowOpen).toHaveBeenCalledWith(
      expect.objectContaining({
        surface: 'chat.party',
        instanceKey: 'chat:reopen-chat',
        host: 'window',
      }),
    );
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
    await dockSurfaceWindow('chat.party', 'chat:reopen-chat');
  });

  it('returns failures for focus/reopen without tombstoning the record', () => {
    h.ui.openWindows = [
      {
        surface: 'chat.party',
        instanceKey: 'chat:blocked-focus',
        host: 'window',
        open: true,
        context: { chat: 'blocked-focus' },
      },
      {
        surface: 'chat.party',
        instanceKey: 'chat:old-key',
        host: 'window',
        open: true,
        context: { chat: 'new-chat' },
      },
    ];
    const open = vi.spyOn(window, 'open').mockReturnValue(null);

    expect(focusOrReopenSurfaceWindow('chat.party', 'chat:blocked-focus')).toEqual({
      ok: false,
      reason: 'blocked',
    });
    expect(focusOrReopenSurfaceWindow('chat.party', 'chat:old-key')).toEqual({
      ok: false,
      reason: 'invalid-instance-key',
    });
    expect(focusOrReopenSurfaceWindow('chat.party', 'chat:missing-record')).toEqual({
      ok: false,
      reason: 'unavailable',
    });
    expect(open).toHaveBeenCalledTimes(1);
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
  });
});

describe('window restore helpers', () => {
  it('uses one restorable predicate over open/window host/context/key', () => {
    expect(
      isRestorableWindowRecord({
        surface: 'media.lightbox',
        instanceKey: 'chat:c1:image:i1',
        host: 'window',
        open: true,
        context: { chat: 'c1', extra: { image: 'i1' } },
      }),
    ).toBe(true);
    expect(
      isRestorableWindowRecord({
        surface: 'media.lightbox',
        instanceKey: 'chat:c1',
        host: 'window',
        open: true,
        context: { chat: 'c1', extra: { image: 'i1' } },
      }),
    ).toBe(false);
    expect(
      isRestorableWindowRecord({
        surface: 'chat.party',
        instanceKey: 'chat:c1',
        host: 'window',
        open: false,
        context: { chat: 'c1' },
      }),
    ).toBe(false);
    expect(
      isRestorableWindowRecord({
        surface: 'chat.party',
        instanceKey: 'profile',
        host: 'window',
        open: true,
      }),
    ).toBe(true);
  });

  it('lists only window-hosted known surfaces that declare the window host on the explicit restore action', () => {
    h.ui.openWindows = [
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'window', open: true, context: { chat: 'c1' } },
      { surface: 'chat.party', instanceKey: 'chat:c1', host: 'panel', open: true },
      { surface: 'chat.settings', instanceKey: 'chat:c2', host: 'window', open: true, context: { chat: 'c2' } },
      // Known surfaces that do not declare the window host: window-host rows are orphans.
      { surface: 'app.shortcuts', instanceKey: 'profile', host: 'window', open: true },
      { surface: 'guided.dialog', instanceKey: 'profile', host: 'window', open: true },
      { surface: 'ghost', instanceKey: 'x', host: 'window', open: true },
    ];
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    expect(openWindowCount()).toBe(2);
    expect(restoreWindows()).toEqual({ opened: 2, blocked: 0, closedOrphans: 3 });
    expect(open).toHaveBeenCalledTimes(2);
    expect(String(open.mock.calls[0]?.[0])).toContain('/popout/chat.party?chat=c1');
    expect(String(open.mock.calls[1]?.[0])).toContain('/popout/chat.settings?chat=c2');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('app.shortcuts', 'profile');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('guided.dialog', 'profile');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('ghost', 'x');
    expect(focusSurfaceWindow('chat.party', 'chat:c1')).toBe(false);
  });

  it('excludes non-window-hostable records from restore and count', () => {
    h.ui.openWindows = [
      { surface: 'app.shortcuts', instanceKey: 'profile', host: 'window', open: true },
      { surface: 'guided.dialog', instanceKey: 'profile', host: 'window', open: true },
      { surface: 'chat.media', instanceKey: 'chat:c1', host: 'panel', open: true },
    ];
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    expect(openWindowCount()).toBe(0);
    expect(restoreWindows()).toEqual({ opened: 0, blocked: 0, closedOrphans: 2 });
    expect(open).not.toHaveBeenCalled();
    expect(h.ui.recordWindowClosed).toHaveBeenCalledTimes(2);
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('app.shortcuts', 'profile');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('guided.dialog', 'profile');
  });

  it('reopens persisted context fields and flat extras from the window record', () => {
    h.ui.openWindows = [
      {
        surface: 'chat.settings',
        instanceKey: 'chat:ctx1',
        host: 'window',
        open: true,
        context: { chat: 'ctx1', tab: 'history', extra: { mode: 'grid' } },
      },
      { surface: 'chat.party', instanceKey: 'chat:ctx1', host: 'panel', open: true },
      { surface: 'ghost', instanceKey: 'x', host: 'window', open: true },
    ];
    const open = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    expect(openWindowCount()).toBe(1);
    expect(restoreWindows()).toEqual({ opened: 1, blocked: 0, closedOrphans: 1 });
    expect(open).toHaveBeenCalledTimes(1);
    const [url, name] = open.mock.calls[0] ?? [];
    expect(String(url)).toMatch(/\/popout\/chat\.settings\?chat=ctx1&mode=grid&tab=history$/);
    expect(name).toBe('surface:chat.settings:chat:ctx1');
    expect(opened).toHaveLength(1);
    expect(opened[0]).toEqual({
      surface: 'chat.settings',
      instanceKey: 'chat:ctx1',
      host: 'window',
      context: { chat: 'ctx1', tab: 'history', extra: { mode: 'grid' } },
    });
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('ghost', 'x');
  });

  it('closes mismatched-key orphans instead of reopening under stale media context', () => {
    h.ui.openWindows = [
      {
        surface: 'media.lightbox',
        instanceKey: 'chat:orph1',
        host: 'window',
        open: true,
        context: { chat: 'orph1', extra: { image: 'i1' } },
      },
      {
        surface: 'media.inspector',
        instanceKey: 'chat:orph2',
        host: 'window',
        open: true,
        context: { chat: 'orph2', extra: { image: 'i2' } },
      },
    ];
    const open = vi.spyOn(window, 'open');
    expect(openWindowCount()).toBe(0);
    expect(restoreWindows()).toEqual({ opened: 0, blocked: 0, closedOrphans: 2 });
    expect(open).not.toHaveBeenCalled();
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('media.lightbox', 'chat:orph1');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('media.inspector', 'chat:orph2');
  });

  it('closes orphan records with invalid parsed context and does not count them', () => {
    h.ui.openWindows = [
      {
        surface: 'chat.party',
        instanceKey: 'chat:bad1',
        host: 'window',
        open: true,
        context: 'not-an-object' as never,
      },
      {
        surface: 'chat.party',
        instanceKey: 'profile',
        host: 'window',
        open: true,
        context: {} as never,
      },
    ];
    const open = vi.spyOn(window, 'open');
    expect(openWindowCount()).toBe(0);
    expect(restoreWindows()).toEqual({ opened: 0, blocked: 0, closedOrphans: 2 });
    expect(open).not.toHaveBeenCalled();
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'chat:bad1');
    expect(h.ui.recordWindowClosed).toHaveBeenCalledWith('chat.party', 'profile');
  });

  it('restores matching per-image records with their persisted instanceKey', () => {
    h.ui.openWindows = [
      {
        surface: 'media.inspector',
        instanceKey: 'chat:cimg2:image:i1',
        host: 'window',
        open: true,
        context: { chat: 'cimg2', extra: { image: 'i1' } },
      },
      {
        surface: 'media.lightbox',
        instanceKey: 'chat:cimg2:image:i2',
        host: 'window',
        open: true,
        context: { chat: 'cimg2', extra: { image: 'i2' } },
      },
    ];
    const open = vi
      .spyOn(window, 'open')
      .mockReturnValueOnce({} as Window)
      .mockReturnValueOnce({} as Window);
    expect(openWindowCount()).toBe(2);
    expect(restoreWindows()).toEqual({ opened: 2, blocked: 0, closedOrphans: 0 });
    expect(open).toHaveBeenCalledTimes(2);
    expect(open.mock.calls[0]?.[1]).toBe('surface:media.inspector:chat:cimg2:image:i1');
    expect(open.mock.calls[1]?.[1]).toBe('surface:media.lightbox:chat:cimg2:image:i2');
    expect(String(open.mock.calls[0]?.[0])).toContain(
      '/popout/media.inspector?chat=cimg2&image=i1',
    );
    expect(String(open.mock.calls[1]?.[0])).toContain(
      '/popout/media.lightbox?chat=cimg2&image=i2',
    );
    expect(opened.map((record) => record.instanceKey)).toEqual([
      'chat:cimg2:image:i1',
      'chat:cimg2:image:i2',
    ]);
    expect(opened[0]?.context).toEqual({ chat: 'cimg2', extra: { image: 'i1' } });
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
  });

  it('leaves popup-blocked records open and countable for retry', () => {
    h.ui.openWindows = [
      {
        surface: 'chat.party',
        instanceKey: 'chat:cblocked',
        host: 'window',
        open: true,
        context: { chat: 'cblocked' },
      },
    ];
    vi.spyOn(window, 'open').mockReturnValue(null);
    expect(openWindowCount()).toBe(1);
    expect(restoreWindows()).toEqual({ opened: 0, blocked: 1, closedOrphans: 0 });
    expect(h.ui.recordWindowClosed).not.toHaveBeenCalled();
    expect(h.ui.openWindows).toHaveLength(1);
    expect(openWindowCount()).toBe(1);
  });

  it('maps open failures to user-visible notices', () => {
    expect(
      windowOpenFailureNotice({ ok: false, reason: 'blocked' }, 'Party'),
    ).toMatchObject({ title: 'Popup blocked', color: 'warning' });
    expect(windowOpenFailureNotice({ ok: false, reason: 'blocked' }, 'Party').description).toContain(
      'Party',
    );
    expect(windowOpenFailureNotice({ ok: false, reason: 'unavailable' }, 'Party')).toMatchObject({
      title: 'Window unavailable',
      color: 'error',
    });
    expect(restoreBlockedNotice(2).description).toContain('2 windows');
    expect(restoreBlockedNotice(1).description).toContain('1 window');
  });
});
