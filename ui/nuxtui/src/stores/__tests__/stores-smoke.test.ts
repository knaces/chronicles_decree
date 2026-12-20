import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

// Store-construction smoke test with a mocked sync facade: verifies Pinia
// setup stores create cleanly outside components (observables bind in the
// store effect scope) and pure getters/defaults are wired for the Phase 1 set.

const { status } = vi.hoisted(() => {
  const account = {
    id: 'acc:1',
    username: 'admin',
    is_admin: true,
    active: true,
    has_password: true,
    created_at: 1,
    updated_at: 1,
    revision: 1,
  };
  const status = {
    state: 'authenticated',
    capabilities: { api_version: '1', build_version: 'test', features: {} },
    authStatus: {
      authenticated: true,
      account,
      has_accounts: true,
      user_count: 1,
      login_required: true,
      auto_login: false,
      mode: 'single',
      setup_allowed: false,
      step_up_required: false,
    },
    account,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 10,
  };
  return { status };
});

vi.mock('@/sync', async () => {
  const { BOOTING_SYNC_STATUS } = await import('@/sync/worker-rpc');
  const { of } = await import('rxjs');
  const mergePatch = (target: unknown, patch: Record<string, unknown>): unknown => {
    const base =
      target && typeof target === 'object' && !Array.isArray(target)
        ? { ...(target as Record<string, unknown>) }
        : {};
    for (const [key, value] of Object.entries(patch)) {
      if (value === null) delete base[key];
      else if (value && typeof value === 'object' && !Array.isArray(value)) {
        base[key] = mergePatch(base[key], value as Record<string, unknown>);
      } else {
        base[key] = value;
      }
    }
    return base;
  };
  const empty = () => of([]);
  const sync = {
    isSupported: () => true,
    connect: vi.fn(async () => status),
    status$: of(status),
    nudgeOutbox: vi.fn(),
    observeChats: empty,
    observeJobs: empty,
    observeOutbox: empty,
    observeUiState: empty,
    observeRecords: empty,
    observeUiStateHydrated: () => of(false),
    chats: { list: vi.fn(async () => ({ chats: [] })) },
  };
  return {
    BOOTING_SYNC_STATUS,
    sync,
    applyMergePatch: mergePatch,
    isPlainJsonObject: (value: unknown) =>
      typeof value === 'object' && value !== null && !Array.isArray(value),
    SINGLETON_RECORD_ID: 'default',
    RECORD_KINDS: [],
    UI_NAMESPACES: {
      layout: 'ui.layout',
      prefs: 'ui.prefs',
      editor: 'ui.editor',
      surfaces: 'ui.surfaces',
      windows: 'ui.windows',
    },
    UI_OWNER_ID: 'nuxtui',
  };
});

import {
  useChatsStore,
  useHealthStore,
  useJobsStore,
  useSessionStore,
  useUiStateStore,
} from '../index';

describe('store construction smoke', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it('session store exposes server status-derived getters', () => {
    const session = useSessionStore();
    expect(session.authenticated).toBe(true);
    expect(session.isAdmin).toBe(true);
    expect(session.displayName).toBe('admin');
    expect(session.account?.username).toBe('admin');
    expect(session.authMode).toBe('single');
    expect(session.loginRequired).toBe(true);
    expect(session.autoLogin).toBe(false);
    expect(session.userCount).toBe(1);
    expect(session.hasAccounts).toBe(true);
    expect(session.setupAllowed).toBe(false);
    expect(session.authStatus?.mode).toBe('single');
  });

  it('uiState store serves in-memory defaults without creating rows', () => {
    const ui = useUiStateStore();
    ui.init();
    expect(ui.hydrated).toBe(false);
    expect(ui.prefs.tourSeen).toBe(false);
    expect(ui.prefs.theme).toBe('system');
    expect(ui.prefs.confirmStop).toBe(true);
    expect(ui.prefs.quickReplySend).toBe('send');
    expect(ui.layout.leftRailOpen).toBe(true);
    expect(ui.layout.rightRailOpen).toBe(true);
    expect(ui.windows).toEqual([]);
    expect(ui.getValue('ui.prefs', 'theme', 'ui', 'light')).toBe('light');
    expect(ui.getRow('ui.prefs', 'theme')).toBeUndefined();
  });

  it('chats store starts empty with no last chat', () => {
    const chats = useChatsStore();
    expect(chats.chats).toEqual([]);
    expect(chats.lastChatId).toBeNull();
    expect(chats.filterChats('x')).toEqual([]);
  });

  it('health store init is idempotent and computes block state', () => {
    const health = useHealthStore();
    health.init();
    health.init();
    expect(typeof health.isOnline).toBe('boolean');
    expect(health.sendBlockReason('chat:1')).toBeNull();
    expect(health.getChatHealth('chat:1')).toBe('ok');
  });

  it('jobs store starts empty with idle dock', () => {
    const jobs = useJobsStore();
    jobs.init();
    expect(jobs.jobs).toEqual([]);
    expect(jobs.dockJobs).toEqual([]);
    expect(jobs.dockWorstStatus).toBe('idle');
    expect(jobs.dockCount).toBe(0);
    expect(jobs.notifications).toEqual({ active: [], completed: [] });
  });
});
