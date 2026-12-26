import { afterEach, describe, expect, it } from 'vitest';
import {
  SURFACES,
  canHostSurface,
  chatInstanceKey,
  contextInstanceKey,
  defaultPanelSurface,
  getSurface,
  imageInstanceKey,
  isFlatOverlaySurface,
  panelSurfaces,
  profileInstanceKey,
  surfacesForHost,
  turnInstanceKey,
  windowSurfaces,
} from '../registry';
import { closeOverlay, openOverlay, overlayState } from '../overlay';
import {
  activityChatIdFor,
  closeCommandPalette,
  commandPaletteOpen,
  openActivity,
  openChatContext,
  openChatSettings,
  openChatTurnInfo,
  openCommandPalette,
  openLibraryImport,
  openNewChat,
  openRestoreWindows,
  openShortcuts,
} from '../openers';
import {
  LIBRARY_IMPORT_FLOWS,
  LIBRARY_IMPORT_FLOW_IDS,
  isLibraryImportFlow,
  libraryImportFlowTitle,
  normalizeLibraryImportFlow,
} from '../library-import';
import { icons } from '@/design/icons';
import { surfaceContextFromJson, surfaceContextToJson } from '../context-json';
import {
  buildPopoutPath,
  buildPopoutUrl,
  buildQueryString,
  contextQuery as urlsContextQuery,
  joinBase,
  normalizeBase,
  surfaceContextFromQuery,
  windowNameForSurface,
} from '../urls';
import { windowRecordKey } from '../../stores/uistate-core';
import type { SurfaceContext, SurfaceHost } from '../types';

const EXPECTED_IDS = [
  'chats.new',
  'chat.settings',
  'chat.search',
  'chat.party',
  'chat.lore',
  'chat.activity',
  'chat.media',
  'chat.state',
  'chat.context',
  'chat.turn-info',
  'media.lightbox',
  'media.inspector',
  'guided.dialog',
  'library.editor',
  'lorebook.view',
  'character.view',
  'library.import',
  'connection.editor',
  'app.command-palette',
  'app.shortcuts',
  'app.restore-windows',
  'auth.step-up',
];

const VALID_HOSTS: SurfaceHost[] = [
  'menu',
  'page',
  'panel',
  'overlay',
  'window',
  'inline',
  'route',
];

describe('surface registry', () => {
  it('defines every surface id once', () => {
    const ids = SURFACES.map((def) => def.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const id of EXPECTED_IDS) expect(ids).toContain(id);
    expect(ids).toHaveLength(EXPECTED_IDS.length);
    expect(getSurface('chat.party')?.id).toBe('chat.party');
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

  it('assigns the frozen IA default hosts', () => {
    expect(getSurface('chats.new')?.defaultHost).toBe('overlay');
    expect(getSurface('chat.settings')?.defaultHost).toBe('overlay');
    expect(getSurface('chat.settings')?.overlayVariant).toBe('slideover');
    expect(getSurface('chat.search')?.defaultHost).toBe('inline');
    expect(getSurface('chat.party')?.defaultHost).toBe('panel');
    expect(getSurface('chat.lore')?.defaultHost).toBe('panel');
    expect(getSurface('chat.activity')?.defaultHost).toBe('panel');
    expect(getSurface('chat.media')?.defaultHost).toBe('panel');
    expect(getSurface('chat.context')?.defaultHost).toBe('panel');
    expect(getSurface('chat.turn-info')?.defaultHost).toBe('overlay');
    // Overlay frame variant is registry-owned; unset means centered dialog.
    expect(getSurface('chat.turn-info')?.overlayVariant).toBeUndefined();
    expect(getSurface('chat.turn-info')?.hosts).toEqual(['overlay', 'window']);
    expect(getSurface('chat.turn-info')?.contexts).toEqual(['chat']);
    expect(getSurface('chat.turn-info')?.title()).toBe('Turn info');
    expect(getSurface('chat.turn-info')?.title({ surfaceId: 'chat.turn-info', turn: 3 })).toBe(
      'Turn 3 info',
    );
    expect(getSurface('chat.turn-info')?.icon).toBeUndefined();
    expect(getSurface('media.lightbox')?.defaultHost).toBe('overlay');
    expect(getSurface('media.inspector')?.defaultHost).toBe('overlay');
    expect(getSurface('guided.dialog')?.defaultHost).toBe('overlay');
    expect(getSurface('library.editor')?.defaultHost).toBe('page');
    expect(getSurface('library.import')?.defaultHost).toBe('overlay');
    expect(getSurface('connection.editor')?.defaultHost).toBe('page');
    expect(getSurface('app.command-palette')?.defaultHost).toBe('overlay');
    expect(getSurface('app.shortcuts')?.defaultHost).toBe('overlay');
    expect(getSurface('app.shortcuts')?.title()).toBe('Keyboard shortcuts');
    expect(getSurface('app.restore-windows')?.defaultHost).toBe('overlay');
    expect(getSurface('auth.step-up')?.defaultHost).toBe('overlay');
  });

  it('exposes panel surfaces and the default left panel surface', () => {
    expect(panelSurfaces().map((def) => def.id)).toEqual([
      'chat.party',
      'chat.lore',
      'chat.activity',
      'chat.media',
      'chat.state',
      'chat.context',
    ]);
    expect(defaultPanelSurface(true)).toBe('chat.party');
    expect(defaultPanelSurface(false)).toBe('chat.lore');
  });

  it('assigns panel surface definitions their lucide icon (single registry icon owner)', () => {
    const expected = new Map<string, string>([
      ['chat.party', icons.users],
      ['chat.lore', icons.book],
      ['chat.activity', icons.activity],
      ['chat.media', icons.image],
      ['chat.state', icons.info],
      ['chat.context', icons.list],
    ]);
    for (const def of panelSurfaces()) {
      expect(def.icon, def.id).toBe(expected.get(def.id));
    }
    expect(getSurface('chats.new')?.icon).toBeUndefined();
  });

  it('enforces declared hosts for panels, overlays, and window popouts', () => {
    expect(canHostSurface('chat.party', 'panel')).toBe(true);
    expect(canHostSurface('chat.party', 'overlay')).toBe(true);
    expect(canHostSurface('chat.party', 'window')).toBe(true);
    expect(canHostSurface('chat.party', 'inline')).toBe(false);
    expect(canHostSurface('chat.media', 'panel')).toBe(true);
    expect(canHostSurface('chat.media', 'overlay')).toBe(false);
    expect(canHostSurface('chat.turn-info', 'overlay')).toBe(true);
    expect(canHostSurface('chat.turn-info', 'window')).toBe(true);
    expect(canHostSurface('chat.turn-info', 'panel')).toBe(false);
    expect(canHostSurface('chat.search', 'inline')).toBe(true);
    expect(canHostSurface('chat.search', 'window')).toBe(false);
    expect(canHostSurface('chats.new', 'overlay')).toBe(true);
    expect(canHostSurface('chats.new', 'window')).toBe(false);
    expect(canHostSurface('auth.step-up', 'overlay')).toBe(false);
    expect(canHostSurface('auth.step-up', 'route')).toBe(false);
    expect(canHostSurface('media.lightbox', 'overlay')).toBe(true);
    expect(canHostSurface('media.lightbox', 'window')).toBe(true);
    expect(canHostSurface('guided.dialog', 'overlay')).toBe(true);
    expect(canHostSurface('guided.dialog', 'window')).toBe(false);
    expect(canHostSurface('missing', 'panel')).toBe(false);
  });

  it('separates generic hosting from flat overlay opening and declared-only ownership', () => {
    const stepUp = getSurface('auth.step-up');
    expect(stepUp?.declaredOnly).toBe(true);
    expect(isFlatOverlaySurface(stepUp)).toBe(false);

    // Flat overlay: overlay host, not self-dialog, not declared-only.
    expect(isFlatOverlaySurface(getSurface('chats.new'))).toBe(true);
    expect(isFlatOverlaySurface(getSurface('chat.party'))).toBe(true);
    expect(isFlatOverlaySurface(getSurface('chat.turn-info'))).toBe(true);
    expect(isFlatOverlaySurface(getSurface('app.shortcuts'))).toBe(true);
    expect(isFlatOverlaySurface(getSurface('app.restore-windows'))).toBe(true);

    // Self-dialogs declare their owning hosts but never open through the flat host.
    expect(canHostSurface('media.lightbox', 'overlay')).toBe(true);
    expect(canHostSurface('media.inspector', 'overlay')).toBe(true);
    expect(canHostSurface('media.inspector', 'window')).toBe(true);
    expect(isFlatOverlaySurface(getSurface('media.lightbox'))).toBe(false);
    expect(isFlatOverlaySurface(getSurface('media.inspector'))).toBe(false);
    expect(isFlatOverlaySurface(getSurface('guided.dialog'))).toBe(false);
    expect(isFlatOverlaySurface(getSurface('app.command-palette'))).toBe(false);

    // Non-overlay and missing entries are not flat overlay surfaces.
    expect(isFlatOverlaySurface(getSurface('chat.media'))).toBe(false);
    expect(isFlatOverlaySurface(getSurface('chat.search'))).toBe(false);
    expect(isFlatOverlaySurface(getSurface('library.editor'))).toBe(false);
    expect(isFlatOverlaySurface(undefined)).toBe(false);
  });

  it('exposes window-capable and overlay-hosted surfaces', () => {
    const windows = windowSurfaces().map((def) => def.id);
    expect(windows).toContain('chat.settings');
    expect(windows).toContain('chat.party');
    expect(windows).toContain('chat.lore');
    expect(windows).toContain('chat.activity');
    expect(windows).toContain('chat.media');
    expect(windows).toContain('chat.context');
    expect(windows).toContain('chat.turn-info');
    expect(windows).toContain('media.lightbox');
    expect(windows).toContain('media.inspector');
    expect(windows).toContain('library.editor');
    expect(windows).toContain('connection.editor');
    expect(windows).not.toContain('chats.new');
    expect(windows).not.toContain('chat.search');
    expect(windows).not.toContain('guided.dialog');
    expect(windows).not.toContain('library.import');
    expect(windows).not.toContain('app.command-palette');
    expect(windows).not.toContain('app.shortcuts');
    expect(windows).not.toContain('auth.step-up');
    expect(surfacesForHost('overlay').map((def) => def.id)).toContain('chats.new');
    expect(surfacesForHost('overlay').map((def) => def.id)).toContain('app.shortcuts');
    expect(surfacesForHost('overlay').map((def) => def.id)).toContain('app.command-palette');
    expect(surfacesForHost('overlay').map((def) => def.id)).not.toContain('auth.step-up');
    expect(surfacesForHost('route').map((def) => def.id)).not.toContain('auth.step-up');
  });

  it('marks store-bound dialogs as self-dialog surfaces', () => {
    for (const id of [
      'media.lightbox',
      'media.inspector',
      'guided.dialog',
      'app.command-palette',
    ]) {
      expect(getSurface(id)?.selfDialog).toBe(true);
    }
    expect(getSurface('chat.lore')?.selfDialog).toBeUndefined();
    expect(getSurface('chats.new')?.selfDialog).toBeUndefined();
    expect(getSurface('app.shortcuts')?.selfDialog).toBeUndefined();
    expect(getSurface('app.restore-windows')?.selfDialog).toBeUndefined();
  });

  it('keeps the declared auth.step-up entry owned by StepUpDialog and /step-up', () => {
    const def = getSurface('auth.step-up');
    expect(def?.hosts).toEqual(['overlay', 'route']);
    expect(def?.declaredOnly).toBe(true);
    expect(def?.selfDialog).toBeUndefined();
    expect(def?.load).toBeTypeOf('function');
    expect(def?.id).toBe('auth.step-up');
  });
});

describe('surface instance keys', () => {
  const chatCtx: SurfaceContext = { surfaceId: 'chat.party', chatId: 'c1' };

  it('keys chat-scoped surfaces by chat id with profile fallback', () => {
    expect(chatInstanceKey(chatCtx)).toBe('chat:c1');
    expect(chatInstanceKey({ surfaceId: 'chat.party' })).toBe('profile');
    expect(profileInstanceKey()).toBe('profile');
    expect(getSurface('chat.media')?.instanceKey(chatCtx)).toBe('chat:c1');
    expect(getSurface('chat.activity')?.instanceKey({ surfaceId: 'chat.activity' })).toBe(
      'profile',
    );
    expect(getSurface('chat.activity')?.instanceKey(chatCtx)).toBe('chat:c1');
    expect(getSurface('app.shortcuts')?.instanceKey(chatCtx)).toBe('profile');
    expect(getSurface('app.command-palette')?.instanceKey(chatCtx)).toBe('profile');
  });

  it('keys turn-scoped surfaces by chat + turn', () => {
    expect(turnInstanceKey({ surfaceId: 'chat.context', chatId: 'c1', turn: 4 })).toBe(
      'chat:c1:turn:4',
    );
    expect(turnInstanceKey(chatCtx)).toBe('chat:c1');
    expect(
      getSurface('chat.context')?.instanceKey({ surfaceId: 'chat.context', chatId: 'c1', turn: 0 }),
    ).toBe('chat:c1:turn:0');
    expect(
      getSurface('chat.turn-info')?.instanceKey({
        surfaceId: 'chat.turn-info',
        chatId: 'c1',
        turn: 4,
        extra: { row: 'r9' },
      }),
    ).toBe('chat:c1:turn:4');
  });

  it('keys media lightbox/inspector per image from extra.image with base fallback', () => {
    const lightbox = getSurface('media.lightbox');
    const inspector = getSurface('media.inspector');
    expect(
      lightbox?.instanceKey({ surfaceId: 'media.lightbox', chatId: 'c1', extra: { image: 'i1' } }),
    ).toBe('chat:c1:image:i1');
    expect(
      inspector?.instanceKey({ surfaceId: 'media.inspector', chatId: 'c1', extra: { image: 'i2' } }),
    ).toBe('chat:c1:image:i2');
    expect(lightbox?.instanceKey({ surfaceId: 'media.lightbox', chatId: 'c1' })).toBe('chat:c1');
    expect(
      inspector?.instanceKey({ surfaceId: 'media.inspector', chatId: 'c1', extra: { image: '' } }),
    ).toBe('chat:c1');
    expect(
      lightbox?.instanceKey({
        surfaceId: 'media.lightbox',
        entityKind: 'character',
        entityId: 'ch1',
        extra: { image: 'i3' },
      }),
    ).toBe('entity:character:ch1:image:i3');
    expect(imageInstanceKey('chat:c1', { surfaceId: 'media.inspector' })).toBe('chat:c1');
    expect(
      imageInstanceKey('chat:c1', { surfaceId: 'media.inspector', extra: { image: 'i9' } }),
    ).toBe('chat:c1:image:i9');
  });

  it('keys entity/context surfaces by entity or chat', () => {
    expect(
      contextInstanceKey({ surfaceId: 'library.editor', entityKind: 'universe', entityId: 'u1' }),
    ).toBe('entity:universe:u1');
    expect(contextInstanceKey(chatCtx)).toBe('chat:c1');
    expect(contextInstanceKey({ surfaceId: 'library.editor' })).toBe('profile');
    expect(
      getSurface('library.editor')?.instanceKey({
        surfaceId: 'library.editor',
        entityKind: 'universe',
        entityId: 'u1',
      }),
    ).toBe('entity:universe:u1');
  });
});

describe('overlay state', () => {
  afterEach(() => {
    closeOverlay();
    closeCommandPalette();
  });

  it('opens flat overlay surfaces and rejects self-dialogs / non-overlay hosts', () => {
    expect(openOverlay('chat.media')).toBe(false);
    expect(openOverlay('chat.search')).toBe(false);
    expect(openOverlay('media.lightbox')).toBe(false);
    expect(openOverlay('guided.dialog')).toBe(false);
    expect(openOverlay('app.command-palette')).toBe(false);
    expect(openOverlay('auth.step-up')).toBe(false);
    expect(openOverlay('nope')).toBe(false);
    expect(overlayState.value).toBeNull();

    expect(openOverlay('chat.party', { surfaceId: 'ignored', chatId: 'c1' })).toBe(true);
    expect(overlayState.value?.surfaceId).toBe('chat.party');
    expect(overlayState.value?.context).toEqual({ surfaceId: 'chat.party', chatId: 'c1' });

    expect(openOverlay('app.shortcuts')).toBe(true);
    expect(overlayState.value?.context).toEqual({ surfaceId: 'app.shortcuts' });

    closeOverlay();
    expect(overlayState.value).toBeNull();
  });

  it('closes idempotently and guards close by the opened state object', () => {
    closeOverlay();
    closeOverlay();
    expect(overlayState.value).toBeNull();

    expect(openOverlay('app.shortcuts')).toBe(true);
    const opened = overlayState.value!;
    expect(closeOverlay()).toBeUndefined();
    expect(overlayState.value).toBeNull();
    closeOverlay(opened);
    expect(overlayState.value).toBeNull();

    expect(openOverlay('chat.party', { surfaceId: 'chat.party', chatId: 'c1' })).toBe(true);
    // A stale close from the superseded shortcuts dialog leaves the active overlay open.
    closeOverlay(opened);
    expect(overlayState.value?.surfaceId).toBe('chat.party');
    const current = overlayState.value!;
    closeOverlay(current);
    expect(overlayState.value).toBeNull();
  });
});

describe('surface reachability openers', () => {
  afterEach(() => {
    closeOverlay();
    closeCommandPalette();
  });

  it('resolves activity chat context only on the chat route with an active chat', () => {
    expect(activityChatIdFor('chat', 'c1')).toBe('c1');
    expect(activityChatIdFor('chat', null)).toBeUndefined();
    expect(activityChatIdFor('chat', '')).toBeUndefined();
    expect(activityChatIdFor('chat', '   ')).toBeUndefined();
    expect(activityChatIdFor('library', 'c1')).toBeUndefined();
    expect(activityChatIdFor('chats', 'c1')).toBeUndefined();
    expect(activityChatIdFor(undefined, 'c1')).toBeUndefined();

    expect(openActivity(activityChatIdFor('chat', 'c1'))).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity', chatId: 'c1' },
    });
    expect(openActivity(activityChatIdFor('library', 'c1'))).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity' },
    });
    expect(openActivity(activityChatIdFor('chat', null))).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity' },
    });
  });

  it('opens the context inspector pinned to the chat and optional turn', () => {
    expect(openChatContext('c1', 3)).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.context',
      context: { surfaceId: 'chat.context', chatId: 'c1', turn: 3 },
    });
    expect(getSurface('chat.context')?.instanceKey(overlayState.value?.context)).toBe(
      'chat:c1:turn:3',
    );
    expect(buildPopoutPath('chat.context', overlayState.value?.context)).toBe(
      '/popout/chat.context?chat=c1&turn=3',
    );

    expect(openChatContext('c1')).toBe(true);
    expect(overlayState.value?.context).toEqual({ surfaceId: 'chat.context', chatId: 'c1' });
    expect(getSurface('chat.context')?.instanceKey(overlayState.value?.context)).toBe('chat:c1');
  });

  it('opens turn info pinned to chat, turn ordinal, and optional anchored row', () => {
    expect(openChatTurnInfo('c1', 3, 'r1')).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.turn-info',
      context: { surfaceId: 'chat.turn-info', chatId: 'c1', turn: 3, extra: { row: 'r1' } },
    });
    expect(getSurface('chat.turn-info')?.instanceKey(overlayState.value?.context)).toBe(
      'chat:c1:turn:3',
    );
    expect(buildPopoutPath('chat.turn-info', overlayState.value?.context)).toBe(
      '/popout/chat.turn-info?chat=c1&row=r1&turn=3',
    );

    expect(openChatTurnInfo('c1', 3, '   ')).toBe(true);
    expect(overlayState.value?.context).toEqual({
      surfaceId: 'chat.turn-info',
      chatId: 'c1',
      turn: 3,
    });
    expect(buildPopoutPath('chat.turn-info', overlayState.value?.context)).toBe(
      '/popout/chat.turn-info?chat=c1&turn=3',
    );

    expect(openChatTurnInfo('c1')).toBe(true);
    expect(overlayState.value?.context).toEqual({ surfaceId: 'chat.turn-info', chatId: 'c1' });
    expect(openChatTurnInfo(null, Number.NaN, 'r1')).toBe(true);
    expect(overlayState.value?.context).toEqual({
      surfaceId: 'chat.turn-info',
      extra: { row: 'r1' },
    });
  });

  it('opens chat settings, activity, new chat, and shortcuts with matching context', () => {
    expect(openChatSettings('c1')).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.settings',
      context: { surfaceId: 'chat.settings', chatId: 'c1' },
    });
    expect(openChatSettings('')).toBe(false);
    expect(openChatSettings(null)).toBe(false);
    expect(overlayState.value?.surfaceId).toBe('chat.settings');

    expect(openActivity('c1')).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chat.activity',
      context: { surfaceId: 'chat.activity', chatId: 'c1' },
    });
    expect(openActivity()).toBe(true);
    expect(overlayState.value?.context).toEqual({ surfaceId: 'chat.activity' });

    expect(openNewChat()).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'chats.new',
      context: { surfaceId: 'chats.new' },
    });

    expect(openShortcuts()).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'app.shortcuts',
      context: { surfaceId: 'app.shortcuts' },
    });
  });

  it('opens the command palette self-dialog and restore-windows dialog as single overlays', () => {
    expect(commandPaletteOpen.value).toBe(false);
    expect(openShortcuts()).toBe(true);
    expect(openCommandPalette()).toBe(true);
    expect(commandPaletteOpen.value).toBe(true);
    // The flat overlay dialog dismisses when the palette self-dialog opens.
    expect(overlayState.value).toBeNull();

    expect(openRestoreWindows()).toBe(true);
    expect(overlayState.value).toEqual({
      surfaceId: 'app.restore-windows',
      context: { surfaceId: 'app.restore-windows' },
    });
    expect(commandPaletteOpen.value).toBe(false);

    expect(openCommandPalette()).toBe(true);
    expect(openShortcuts()).toBe(true);
    expect(commandPaletteOpen.value).toBe(false);
    expect(overlayState.value?.surfaceId).toBe('app.shortcuts');

    closeCommandPalette();
    expect(commandPaletteOpen.value).toBe(false);
  });
});

describe('library import flow registry', () => {
  afterEach(() => {
    closeOverlay();
  });

  it('owns flow ids and titles in one list with registry title parity', () => {
    expect(LIBRARY_IMPORT_FLOWS).toEqual([
      { id: 'import', title: 'Import' },
      { id: 'export', title: 'Export' },
      { id: 'templates', title: 'Templates' },
      { id: 'sillytavern', title: 'SillyTavern import' },
    ]);
    expect(LIBRARY_IMPORT_FLOW_IDS).toEqual(['import', 'export', 'templates', 'sillytavern']);
    const def = getSurface('library.import')!;
    expect(def.title()).toBe('Import');
    expect(def.title({ surfaceId: 'library.import' })).toBe('Import');
    expect(def.title({ surfaceId: 'library.import', extra: { flow: 'unknown' } })).toBe('Import');
    for (const flow of LIBRARY_IMPORT_FLOWS) {
      expect(def.title({ surfaceId: 'library.import', extra: { flow: flow.id } })).toBe(
        flow.title,
      );
      expect(isLibraryImportFlow(flow.id)).toBe(true);
      expect(normalizeLibraryImportFlow(flow.id)).toBe(flow.id);
      expect(libraryImportFlowTitle(flow.id)).toBe(flow.title);
    }
    expect(isLibraryImportFlow('unknown')).toBe(false);
    expect(isLibraryImportFlow(['export', 'import'])).toBe(true);
    expect(normalizeLibraryImportFlow('unknown')).toBe('import');
    expect(normalizeLibraryImportFlow(['templates'])).toBe('templates');
    expect(normalizeLibraryImportFlow(null)).toBe('import');
    expect(libraryImportFlowTitle('unknown')).toBe('Import');
  });

  it('opens every flow with the non-canonical extra.flow selector and canonical context', () => {
    for (const flow of LIBRARY_IMPORT_FLOWS) {
      expect(
        openLibraryImport(flow.id, {
          entityKind: 'universe',
          entityId: 'u1',
          extra: { mode: 'grid', entity_kind: 'lorebook' },
        }),
      ).toBe(true);
      expect(overlayState.value).toEqual({
        surfaceId: 'library.import',
        context: {
          surfaceId: 'library.import',
          entityKind: 'universe',
          entityId: 'u1',
          extra: { flow: flow.id, mode: 'grid' },
        },
      });
    }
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
        surfaceId: 'chat.context',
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
    expect(buildPopoutPath('chat.party', { surfaceId: 'chat.party', chatId: 'c1' })).toBe(
      '/popout/chat.party?chat=c1',
    );
    expect(buildPopoutPath('app.shortcuts')).toBe('/popout/app.shortcuts');
  });

  it('builds popout URLs relative to the base', () => {
    const ctx: SurfaceContext = {
      surfaceId: 'chat.context',
      chatId: 'c1',
      turn: 2,
      tab: 'meta',
    };
    expect(buildPopoutUrl('chat.context', ctx, '/')).toBe(
      '/popout/chat.context?chat=c1&tab=meta&turn=2',
    );
    expect(buildPopoutUrl('chat.context', ctx, '/theme/')).toBe(
      '/theme/popout/chat.context?chat=c1&tab=meta&turn=2',
    );
    expect(buildPopoutUrl('chat.party', undefined, undefined)).toBe('/popout/chat.party');
  });

  it('sorts query keys deterministically', () => {
    expect(buildQueryString({ b: '2', a: '1', c: ['x', 'y'] })).toBe('a=1&b=2&c=x&c=y');
  });

  it('builds browser window target names', () => {
    expect(windowNameForSurface('chat.party', 'chat:c1')).toBe('surface:chat.party:chat:c1');
    expect(windowNameForSurface('chat.party', 'has space')).toBe('surface:chat.party:has_space');
    expect(windowNameForSurface('media.lightbox', 'chat:c1:image:i1')).toBe(
      'surface:media.lightbox:chat:c1:image:i1',
    );
  });

  it('keeps ui.windows keys valid for real instance keys including per-image media keys', () => {
    for (const def of SURFACES) {
      for (const ctx of [
        { surfaceId: def.id, chatId: 'c1', turn: 7 },
        { surfaceId: def.id, chatId: 'c1', extra: { image: 'i1' } },
      ]) {
        const key = windowRecordKey(def.id, def.instanceKey(ctx));
        expect(key).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/);
      }
    }
    expect(windowRecordKey('chat.party', 'chat:c1')).toBe('window.chat.party.chat-c1');
    const lightbox = getSurface('media.lightbox')!;
    const inspector = getSurface('media.inspector')!;
    const lb1 = windowRecordKey(
      'media.lightbox',
      lightbox.instanceKey({ surfaceId: 'media.lightbox', chatId: 'c1', extra: { image: 'i1' } }),
    );
    const lb2 = windowRecordKey(
      'media.lightbox',
      lightbox.instanceKey({ surfaceId: 'media.lightbox', chatId: 'c1', extra: { image: 'i2' } }),
    );
    const insp = windowRecordKey(
      'media.inspector',
      inspector.instanceKey({ surfaceId: 'media.inspector', chatId: 'c1', extra: { image: 'i1' } }),
    );
    expect(lb1).toBe('window.media.lightbox.chat-c1-image-i1');
    expect(lb2).toBe('window.media.lightbox.chat-c1-image-i2');
    expect(lb1).not.toBe(lb2);
    expect(insp).toBe('window.media.inspector.chat-c1-image-i1');
    expect(insp).not.toBe(lb1);
    const longKey = windowRecordKey('chat.settings', `chat:${'x'.repeat(80)}`);
    expect(longKey.length).toBeLessThanOrEqual(64);
  });
});

describe('popout query context decode', () => {
  function queryFromPopoutPath(path: string): Record<string, string | string[]> {
    const query = new URLSearchParams(path.split('?')[1] ?? '');
    const out: Record<string, string | string[]> = {};
    for (const key of new Set(query.keys())) {
      const values = query.getAll(key);
      out[key] = values.length > 1 ? values : values[0]!;
    }
    return out;
  }

  it('round-trips context fields and flat extras through encode and decode', () => {
    const ctx: SurfaceContext = {
      surfaceId: 'chat.context',
      chatId: 'c1',
      tab: 'general',
      turn: 3,
      entityKind: 'lorebook',
      entityId: 'b1',
      extra: { mode: 'grid', insight: 'dense' },
    };
    expect(surfaceContextFromQuery('chat.context', urlsContextQuery(ctx))).toEqual(ctx);

    const path = buildPopoutPath('chat.context', ctx);
    expect(path).toBe(
      '/popout/chat.context?chat=c1&entity_id=b1&entity_kind=lorebook&insight=dense&mode=grid&tab=general&turn=3',
    );
    expect(surfaceContextFromQuery('chat.context', queryFromPopoutPath(path))).toEqual(ctx);

    // Zero is a finite turn and survives the round-trip.
    expect(urlsContextQuery({ surfaceId: 'chat.context', turn: 0 })).toEqual({ turn: '0' });
    expect(
      surfaceContextFromQuery('chat.context', urlsContextQuery({ surfaceId: 'chat.context', turn: 0 })),
    ).toEqual({ surfaceId: 'chat.context', turn: 0 });
  });

  it('drops canonical keys from extra on encode and decode so extras never override canonical values', () => {
    const ctx: SurfaceContext = {
      surfaceId: 'chat.context',
      chatId: 'c1',
      tab: 'general',
      turn: 3,
      entityKind: 'lorebook',
      entityId: 'b1',
      extra: {
        chat: 'evil',
        tab: 'evil-tab',
        turn: '9',
        entity_kind: 'universe',
        entity_id: 'u9',
        mode: 'grid',
      },
    };
    const query = urlsContextQuery(ctx);
    expect(query).toEqual({
      chat: 'c1',
      tab: 'general',
      turn: '3',
      entity_kind: 'lorebook',
      entity_id: 'b1',
      mode: 'grid',
    });
    expect(surfaceContextFromQuery('chat.context', query)).toEqual({
      surfaceId: 'chat.context',
      chatId: 'c1',
      tab: 'general',
      turn: 3,
      entityKind: 'lorebook',
      entityId: 'b1',
      extra: { mode: 'grid' },
    });

    // Canonical extras cannot introduce fields that have no canonical value.
    const bare: SurfaceContext = {
      surfaceId: 'chat.context',
      extra: {
        chat: 'evil',
        tab: 'evil-tab',
        turn: '9',
        entity_kind: 'universe',
        entity_id: 'u9',
        insight: 'dense',
      },
    };
    expect(urlsContextQuery(bare)).toEqual({ insight: 'dense' });
    expect(surfaceContextFromQuery('chat.context', urlsContextQuery(bare))).toEqual({
      surfaceId: 'chat.context',
      extra: { insight: 'dense' },
    });
  });

  it('treats empty or whitespace-only entity fields as absent on query encode and decode', () => {
    expect(urlsContextQuery({ surfaceId: 'chat.context', entityKind: '  ', entityId: '\t' })).toEqual(
      {},
    );
    expect(
      surfaceContextFromQuery('chat.context', { entity_kind: '  ', entity_id: '\t', mode: 'grid' }),
    ).toEqual({ surfaceId: 'chat.context', extra: { mode: 'grid' } });
  });

  it('drops empty values, ignores non-finite turns, and takes the first non-empty array item', () => {
    expect(
      surfaceContextFromQuery('chat.context', {
        chat: ['', 'c1', 'c2'],
        tab: [null, 'general', 'history'],
        turn: ['', '7', '8'],
        entity_kind: '',
        entity_id: ['', null],
        mode: ['', 'grid', 'list'],
        insight: null,
        blank: '',
        '': 'ignored-key',
      }),
    ).toEqual({
      surfaceId: 'chat.context',
      chatId: 'c1',
      tab: 'general',
      turn: 7,
      extra: { mode: 'grid' },
    });

    expect(surfaceContextFromQuery('chat.context', {})).toEqual({ surfaceId: 'chat.context' });
    expect(surfaceContextFromQuery('chat.context', { turn: 'abc' })).toEqual({
      surfaceId: 'chat.context',
    });
    expect(surfaceContextFromQuery('chat.context', { turn: 'Infinity' })).toEqual({
      surfaceId: 'chat.context',
    });
    expect(surfaceContextFromQuery('chat.context', { turn: ['', 'NaN', '3'] })).toEqual({
      surfaceId: 'chat.context',
    });
    expect(surfaceContextFromQuery('chat.context', { turn: null, chat: null })).toEqual({
      surfaceId: 'chat.context',
    });
  });

  it('does not accept kind/id as entity aliases; they stay flat extras', () => {
    const decoded = surfaceContextFromQuery('library.editor', { kind: 'universe', id: 'u1' });
    expect(decoded.entityKind).toBeUndefined();
    expect(decoded.entityId).toBeUndefined();
    expect(decoded.extra).toEqual({ kind: 'universe', id: 'u1' });
  });
});

describe('window record context round-trip', () => {
  it('parses persisted context payloads', () => {
    const ctx: SurfaceContext = {
      surfaceId: 'chat.media',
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
    expect(surfaceContextToJson({ surfaceId: 'chat.party' })).toBeUndefined();
    expect(surfaceContextFromJson(undefined)).toBeUndefined();
    expect(surfaceContextFromJson('string')).toBeUndefined();
    expect(surfaceContextFromJson({})).toBeUndefined();
  });

  it('round-trips entity, universe, and character contexts symmetrically', () => {
    const cases: SurfaceContext[] = [
      { surfaceId: 'library.editor', entityKind: 'universe', entityId: 'u1' },
      { surfaceId: 'library.editor', entityKind: 'character', entityId: 'ch 1' },
      {
        surfaceId: 'chat.media',
        chatId: 'c1',
        tab: 'images',
        turn: 0,
        entityKind: 'universe',
        entityId: 'u1',
        extra: { mode: 'grid', image: 'i1' },
      },
    ];
    for (const ctx of cases) {
      const { surfaceId, ...rest } = ctx;
      expect(surfaceId).toBeTruthy();
      expect(surfaceContextFromJson(surfaceContextToJson(ctx))).toEqual(rest);
    }
  });

  it('treats empty or whitespace-only entity fields as absent in both directions', () => {
    expect(
      surfaceContextToJson({ surfaceId: 'library.editor', entityKind: '', entityId: '   ' }),
    ).toBeUndefined();
    expect(
      surfaceContextToJson({
        surfaceId: 'chat.context',
        chatId: 'c1',
        entityKind: ' \t',
        entityId: '',
      }),
    ).toEqual({ chat: 'c1' });
    expect(surfaceContextFromJson({ entity_kind: '', entity_id: '   ' })).toBeUndefined();
    expect(surfaceContextFromJson({ chat: 'c1', entity_kind: ' ', entity_id: '' })).toEqual({
      chatId: 'c1',
    });
  });

  it('retains only the non-empty field of an incomplete entity pair symmetrically', () => {
    expect(surfaceContextToJson({ surfaceId: 'library.editor', entityKind: 'universe' })).toEqual({
      entity_kind: 'universe',
    });
    expect(surfaceContextFromJson({ entity_kind: 'universe' })).toEqual({ entityKind: 'universe' });
    expect(surfaceContextToJson({ surfaceId: 'library.editor', entityId: 'u1' })).toEqual({
      entity_id: 'u1',
    });
    expect(surfaceContextFromJson({ entity_id: 'u1' })).toEqual({ entityId: 'u1' });
    expect(
      surfaceContextToJson({ surfaceId: 'library.editor', entityKind: '', entityId: 'u1' }),
    ).toEqual({ entity_id: 'u1' });
    expect(surfaceContextFromJson({ entity_kind: '   ', entity_id: 'u1' })).toEqual({
      entityId: 'u1',
    });
  });

  it('strips canonical keys from extra on JSON encode and decode', () => {
    expect(
      surfaceContextToJson({
        surfaceId: 'library.editor',
        entityKind: 'lorebook',
        entityId: 'b1',
        extra: {
          chat: 'evil',
          tab: 'evil',
          turn: '9',
          entity_kind: 'universe',
          entity_id: 'u9',
          mode: 'grid',
          empty: '',
        },
      }),
    ).toEqual({
      entity_kind: 'lorebook',
      entity_id: 'b1',
      extra: { mode: 'grid' },
    });
    expect(
      surfaceContextFromJson({
        entity_kind: 'lorebook',
        entity_id: 'b1',
        extra: {
          chat: 'evil',
          tab: 'evil',
          turn: '9',
          entity_kind: 'universe',
          entity_id: 'u9',
          mode: 'grid',
          empty: '',
        },
      }),
    ).toEqual({
      entityKind: 'lorebook',
      entityId: 'b1',
      extra: { mode: 'grid' },
    });
    expect(
      surfaceContextToJson({
        surfaceId: 'chat.context',
        extra: { chat: 'evil', entity_kind: 'universe', insight: 'dense' },
      }),
    ).toEqual({ extra: { insight: 'dense' } });
    expect(
      surfaceContextFromJson({ extra: { chat: 'evil', entity_id: 'u1', insight: 'dense' } }),
    ).toEqual({ extra: { insight: 'dense' } });
  });
});
