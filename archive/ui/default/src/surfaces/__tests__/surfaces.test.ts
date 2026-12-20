import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_RAIL_SURFACES,
  RAIL_TAB_SETS,
  SURFACES,
  canHostSurface,
  canMoveSurfaceToRail,
  chatInstanceKey,
  contextInstanceKey,
  getSurface,
  profileInstanceKey,
  railSurfaces,
  resolveRailSurface,
  surfacesForHost,
  turnInstanceKey,
  windowSurfaces,
} from '../registry';
import { closeOverlay, openOverlay, overlayState } from '../overlay';
import {
  openChatSettings,
  openContextInspector,
  openDebugDiagnostics,
  openExtensionViewer,
  openTurnDetail,
} from '../openers';
import { surfaceContextFromJson, surfaceContextToJson } from '../context-json';
import {
  buildPageWindowUrl,
  buildPopoutPath,
  buildPopoutUrl,
  buildQueryString,
  contextQuery as urlsContextQuery,
  joinBase,
  normalizeBase,
  windowNameForPage,
  windowNameForSurface,
} from '../urls';
import { windowRecordKey } from '../../stores/uistate-core';
import type { SurfaceContext, SurfaceHost } from '../types';

const EXPECTED_IDS = [
  'history-search',
  'party',
  'media',
  'notifications',
  'queue',
  'chat-settings',
  'context',
  'turn-detail',
  'starred',
  'lore',
  'extensions',
  'debug',
  'lightbox',
  'media-inspector',
  'guided',
  'payload-preview',
  'lorebook',
];

const VALID_HOSTS: SurfaceHost[] = ['rail-left', 'rail-right', 'overlay', 'page', 'window'];

describe('surface registry', () => {
  it('defines every surface id once', () => {
    const ids = SURFACES.map((def) => def.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of EXPECTED_IDS) expect(ids).toContain(id);
    expect(getSurface('party')?.id).toBe('party');
    expect(getSurface('missing')).toBeUndefined();
    expect(getSurface(null)).toBeUndefined();
  });

  it('keeps hosts/defaultHost/contexts consistent', () => {
    for (const def of SURFACES) {
      expect(def.hosts.length).toBeGreaterThan(0);
      for (const host of def.hosts) expect(VALID_HOSTS).toContain(host);
      expect(def.hosts).toContain(def.defaultHost);
      expect(def.contexts.length).toBeGreaterThan(0);
      expect(def.title()).toBeTruthy();
      expect(typeof def.load).toBe('function');
      expect(typeof def.instanceKey).toBe('function');
    }
  });

  it('assigns the declared rail tab sets per side (left Party/Lore/Queue, right Notifications/Media)', () => {
    expect(RAIL_TAB_SETS).toEqual({
      left: ['party', 'lore', 'queue'],
      right: ['notifications', 'media'],
    });
    expect(railSurfaces('left').map((def) => def.id)).toEqual(['party', 'lore', 'queue']);
    expect(railSurfaces('right').map((def) => def.id)).toEqual(['notifications', 'media']);
    expect(DEFAULT_RAIL_SURFACES).toEqual({ left: 'party', right: 'notifications' });
    expect(resolveRailSurface('left')).toBe('party');
    expect(resolveRailSurface('right')).toBe('notifications');
    expect(resolveRailSurface('left', 'lore')).toBe('lore');
    expect(resolveRailSurface('left', 'notifications')).toBe('party');
    expect(resolveRailSurface('left', 'bogus')).toBe('party');
  });

  it('enforces declared hosts for rail moves and window popouts', () => {
    expect(canHostSurface('party', 'rail-left')).toBe(true);
    expect(canHostSurface('party', 'rail-right')).toBe(false);
    expect(canHostSurface('party', 'window')).toBe(true);
    expect(canHostSurface('queue', 'rail-left')).toBe(true);
    expect(canHostSurface('queue', 'rail-right')).toBe(false);
    expect(canHostSurface('media', 'rail-right')).toBe(true);
    expect(canHostSurface('media', 'rail-left')).toBe(false);
    expect(canHostSurface('lightbox', 'window')).toBe(false);
    expect(canHostSurface('lightbox', 'overlay')).toBe(false);
    expect(canHostSurface('missing', 'rail-left')).toBe(false);
    // Self-dialogs and overlay-only surfaces cannot be popped out or moved.
    expect(canMoveSurfaceToRail('party', 'right')).toBe(false);
    expect(canMoveSurfaceToRail('queue', 'right')).toBe(false);
    expect(canMoveSurfaceToRail('lore', 'left')).toBe(true);
    expect(canMoveSurfaceToRail('lightbox', 'left')).toBe(false);
    expect(canMoveSurfaceToRail('history-search', 'left')).toBe(false);
    expect(getSurface('queue')?.defaultHost).toBe('rail-left');
  });

  it('exposes window-capable non-self-dialog surfaces', () => {
    const windows = windowSurfaces().map((def) => def.id);
    expect(windows).toContain('history-search');
    expect(windows).toContain('party');
    expect(windows).toContain('media');
    expect(windows).toContain('chat-settings');
    expect(windows).toContain('lorebook');
    expect(windows).toContain('debug');
    expect(windows).not.toContain('lightbox');
    expect(windows).not.toContain('guided');
    expect(surfacesForHost('overlay').map((def) => def.id)).toContain('lightbox');
  });

  it('marks self-dialog surfaces', () => {
    for (const id of ['lightbox', 'media-inspector', 'guided']) {
      expect(getSurface(id)?.selfDialog).toBe(true);
      expect(getSurface(id)?.hosts).toEqual(['overlay']);
    }
    expect(getSurface('starred')?.selfDialog).toBeUndefined();
  });
});

describe('surface instance keys', () => {
  const chatCtx: SurfaceContext = { surfaceId: 'party', chatId: 'c1' };

  it('keys chat-scoped surfaces by chat id with profile fallback', () => {
    expect(chatInstanceKey(chatCtx)).toBe('chat:c1');
    expect(chatInstanceKey({ surfaceId: 'party' })).toBe('profile');
    expect(profileInstanceKey()).toBe('profile');
    expect(getSurface('media')?.instanceKey(chatCtx)).toBe('chat:c1');
    expect(getSurface('notifications')?.instanceKey(chatCtx)).toBe('profile');
  });

  it('keys turn-scoped surfaces by chat + turn', () => {
    expect(turnInstanceKey({ surfaceId: 'turn-detail', chatId: 'c1', turn: 4 })).toBe(
      'chat:c1:turn:4',
    );
    expect(turnInstanceKey(chatCtx)).toBe('chat:c1');
    expect(getSurface('context')?.instanceKey({ surfaceId: 'context', chatId: 'c1', turn: 0 })).toBe(
      'chat:c1:turn:0',
    );
  });

  it('keys entity/context surfaces by entity or chat', () => {
    expect(contextInstanceKey({ surfaceId: 'lorebook', entityKind: 'universe', entityId: 'u1' })).toBe(
      'entity:universe:u1',
    );
    expect(contextInstanceKey(chatCtx)).toBe('chat:c1');
    expect(contextInstanceKey({ surfaceId: 'lorebook' })).toBe('profile');
  });
});

describe('overlay state', () => {
  afterEach(() => closeOverlay());

  it('opens flat overlay surfaces and rejects self-dialogs / non-overlay hosts', () => {
    expect(openOverlay('party')).toBe(false);
    expect(openOverlay('lightbox')).toBe(false);
    expect(openOverlay('guided')).toBe(false);
    expect(openOverlay('nope')).toBe(false);
    expect(overlayState.value).toBeNull();

    expect(openOverlay('starred', { surfaceId: 'ignored', chatId: 'c1' })).toBe(true);
    expect(overlayState.value?.surfaceId).toBe('starred');
    expect(overlayState.value?.context).toEqual({ surfaceId: 'starred', chatId: 'c1' });

    closeOverlay();
    expect(overlayState.value).toBeNull();
  });
});

describe('surface reachability openers', () => {
  afterEach(() => closeOverlay());

  it('opens the context inspector pinned to the chat and optional turn', () => {
    expect(openContextInspector('c1', 3)).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'context',
      context: { surfaceId: 'context', chatId: 'c1', turn: 3 },
    });
    expect(getSurface('context')?.instanceKey(overlayState.value?.context)).toBe('chat:c1:turn:3');
    expect(buildPopoutPath('context', overlayState.value?.context)).toBe(
      '/popout/context?chat=c1&turn=3',
    );

    expect(openContextInspector('c1')).toBe(true);
    expect(overlayState.value?.context).toEqual({ surfaceId: 'context', chatId: 'c1' });
    expect(getSurface('context')?.instanceKey(overlayState.value?.context)).toBe('chat:c1');
  });

  it('requires a chat and finite turn for turn detail and matches popout context', () => {
    expect(openTurnDetail('', 2)).toBe(false);
    expect(openTurnDetail(null, 2)).toBe(false);
    expect(openTurnDetail('c1', Number.NaN)).toBe(false);
    expect(overlayState.value).toBeNull();

    expect(openTurnDetail('c1', 2)).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'turn-detail',
      context: { surfaceId: 'turn-detail', chatId: 'c1', turn: 2 },
    });
    const ctx = overlayState.value?.context;
    expect(getSurface('turn-detail')?.instanceKey(ctx)).toBe('chat:c1:turn:2');
    expect(buildPopoutPath('turn-detail', ctx)).toBe('/popout/turn-detail?chat=c1&turn=2');
  });

  it('opens extension data, chat settings, and debug diagnostics with chat context', () => {
    expect(openExtensionViewer('c1')).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'extensions',
      context: { surfaceId: 'extensions', chatId: 'c1' },
    });
    expect(openExtensionViewer()).toBe(true);
    expect(overlayState.value?.context).toEqual({ surfaceId: 'extensions' });

    expect(openChatSettings('c1')).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat-settings',
      context: { surfaceId: 'chat-settings', chatId: 'c1' },
    });
    expect(openChatSettings('')).toBe(false);
    expect(overlayState.value?.surfaceId).toBe('chat-settings');

    expect(openDebugDiagnostics('c1')).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'debug',
      context: { surfaceId: 'debug', chatId: 'c1' },
    });
    expect(openDebugDiagnostics()).toBe(true);
    expect(overlayState.value?.context).toEqual({ surfaceId: 'debug' });
  });
});

describe('surface URL builders', () => {
  it('normalizes and joins the serving base', () => {
    expect(normalizeBase(undefined)).toBe('/');
    expect(normalizeBase('')).toBe('/');
    expect(normalizeBase('/theme')).toBe('/theme/');
    expect(normalizeBase('/theme/')).toBe('/theme/');
    expect(joinBase('/', '/chat/c1')).toBe('/chat/c1');
    expect(joinBase('/theme/', '/chat/c1')).toBe('/theme/chat/c1');
    expect(joinBase('/theme', 'chat/c1')).toBe('/theme/chat/c1');
  });

  it('builds popout query strings from context', () => {
    expect(urlsContextQuery()).toEqual({});
    expect(
      urlsContextQuery({
        surfaceId: 'context',
        chatId: 'c1',
        tab: 'general',
        turn: 3,
        entityKind: 'universe',
        entityId: 'u1',
        extra: { foo: 'bar', empty: '' },
      }),
    ).toEqual({
      chat: 'c1',
      tab: 'general',
      turn: '3',
      entity_kind: 'universe',
      entity_id: 'u1',
      foo: 'bar',
    });
    expect(buildPopoutPath('party', { surfaceId: 'party', chatId: 'c1' })).toBe(
      '/popout/party?chat=c1',
    );
    expect(buildPopoutPath('notifications')).toBe('/popout/notifications');
  });

  it('builds popout URLs relative to the base', () => {
    const ctx: SurfaceContext = { surfaceId: 'turn-detail', chatId: 'c1', turn: 2, tab: 'meta' };
    expect(buildPopoutUrl('turn-detail', ctx, '/')).toBe(
      '/popout/turn-detail?chat=c1&tab=meta&turn=2',
    );
    expect(buildPopoutUrl('turn-detail', ctx, '/theme/')).toBe(
      '/theme/popout/turn-detail?chat=c1&tab=meta&turn=2',
    );
    expect(buildPopoutUrl('party', undefined, undefined)).toBe('/popout/party');
  });

  it('builds page window URLs preserving query', () => {
    expect(buildPageWindowUrl('/chat/c1', undefined, '/')).toBe('/chat/c1');
    expect(buildPageWindowUrl('/chat/c1', { turn: 4 }, '/theme/')).toBe(
      '/theme/chat/c1?turn=4',
    );
    expect(buildPageWindowUrl('/chat/c1?turn=4', { tab: 'settings' }, '/')).toBe(
      '/chat/c1?turn=4&tab=settings',
    );
    expect(buildPageWindowUrl('library/universes', '?q=ember', '/')).toBe(
      '/library/universes?q=ember',
    );
    expect(buildPageWindowUrl('/library/lorebook', { q: 'key', page: null }, '/')).toBe(
      '/library/lorebook?q=key',
    );
  });

  it('sorts query keys deterministically', () => {
    expect(buildQueryString({ b: '2', a: '1', c: ['x', 'y'] })).toBe('a=1&b=2&c=x&c=y');
  });

  it('builds browser window target names', () => {
    expect(windowNameForSurface('party', 'chat:c1')).toBe('surface:party:chat:c1');
    expect(windowNameForSurface('party', 'has space')).toBe('surface:party:has_space');
    expect(windowNameForPage('/chat/c1?turn=2')).toBe('page:/chat/c1?turn=2');
  });

  it('keeps ui.windows keys valid for real instance keys', () => {
    for (const def of SURFACES) {
      const key = windowRecordKey(def.id, def.instanceKey({ surfaceId: def.id, chatId: 'c1', turn: 7 }));
      expect(key).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
    }
    expect(windowRecordKey('party', 'chat:c1')).toBe('window.party.chat-c1');
    const longKey = windowRecordKey('history-search', `chat:${'x'.repeat(80)}`);
    expect(longKey.length).toBeLessThanOrEqual(64);
  });
});

describe('window record context round-trip', () => {
  it('parses persisted context payloads', () => {
    const ctx: SurfaceContext = {
      surfaceId: 'media',
      chatId: 'c1',
      tab: 'images',
      turn: 2,
      entityKind: 'universe',
      entityId: 'u1',
      extra: { mode: 'grid' },
    };
    const json = surfaceContextToJson(ctx);
    expect(json).toEqual({
      chat: 'c1',
      tab: 'images',
      turn: 2,
      entity_kind: 'universe',
      entity_id: 'u1',
      extra: { mode: 'grid' },
    });
    const parsed = surfaceContextFromJson(json);
    expect(parsed).toEqual({
      chatId: ctx.chatId,
      tab: ctx.tab,
      turn: ctx.turn,
      entityKind: ctx.entityKind,
      entityId: ctx.entityId,
      extra: ctx.extra,
    });
    expect(surfaceContextToJson({ surfaceId: 'party' })).toBeUndefined();
    expect(surfaceContextFromJson(undefined)).toBeUndefined();
    expect(surfaceContextFromJson('string')).toBeUndefined();
    expect(surfaceContextFromJson({})).toBeUndefined();
  });
});
