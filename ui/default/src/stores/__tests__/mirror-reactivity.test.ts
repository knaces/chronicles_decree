import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { nextTick } from 'vue';
import { BehaviorSubject } from 'rxjs';

const mocks = vi.hoisted(() => ({
  records: new Map<string, BehaviorSubject<unknown[]>>(),
  record: new Map<string, BehaviorSubject<unknown>>(),
  extensions: undefined as unknown as BehaviorSubject<unknown[]>,
  listEntries: vi.fn(),
  extensionsList: vi.fn(),
}));

vi.mock('@/sync', async () => {
  const { BehaviorSubject, of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const extensions = new BehaviorSubject<unknown[]>([]);
  mocks.extensions = extensions;
  const records = (kind: string) => {
    let subject = mocks.records.get(kind);
    if (!subject) {
      subject = new BehaviorSubject<unknown[]>([]);
      mocks.records.set(kind, subject);
    }
    return subject;
  };
  const record = (key: string) => {
    let subject = mocks.record.get(key);
    if (!subject) {
      subject = new BehaviorSubject<unknown>(undefined);
      mocks.record.set(key, subject);
    }
    return subject;
  };
  const sync = {
    status$: of(status),
    observeRecords: (kind: string) => records(kind).asObservable(),
    observeRecord: (kind: string, id: string) =>
      record(`${kind}:${id}`).asObservable(),
    observeExtensions: () => extensions.asObservable(),
    chats: {
      extensionsList: mocks.extensionsList,
      lorebooks: {
        entries: {
          list: mocks.listEntries,
          create: vi.fn(async () => ({ id: 'e-new' })),
          update: vi.fn(async () => ({ id: 'e-new' })),
          delete: vi.fn(async () => ({})),
        },
      },
    },
    library: {
      lorebooks: {
        entries: {
          list: mocks.listEntries,
          create: vi.fn(async () => ({ id: 'e-new' })),
          update: vi.fn(async () => ({ id: 'e-new' })),
          delete: vi.fn(async () => ({})),
        },
      },
    },
  };
  return { sync, SINGLETON_RECORD_ID: 'default', RECORD_KINDS: [] };
});

vi.mock('../chat', () => ({
  useChatStore: () => ({ activeChatId: 'c1' }),
}));

import { useExtensionsStore } from '../extensions';
import { useLorebookStore } from '../lorebook';

function emitRecord(kind: string, docs: Array<{ id: string; data: unknown }>): void {
  let subject = mocks.records.get(kind);
  if (!subject) {
    subject = new BehaviorSubject<unknown[]>([]);
    mocks.records.set(kind, subject);
  }
  subject.next(docs.map((doc) => ({ kind, id: doc.id, data: doc.data, updatedAt: 1 })));
}

function emitRecordValue(key: string, value: unknown): void {
  let subject = mocks.record.get(key);
  if (!subject) {
    subject = new BehaviorSubject<unknown>(undefined);
    mocks.record.set(key, subject);
  }
  subject.next(value);
}

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.records.clear();
  mocks.record.clear();
  mocks.extensions.next([]);
});

describe('record-mirror stores are cross-window reactive', () => {
  it('extensions definitions update from the shared chat_extensions record without another refresh', async () => {
    mocks.extensionsList.mockResolvedValue({ definitions: [], records: [] });
    const store = useExtensionsStore();
    expect(store.definitions).toEqual([]);
    emitRecordValue('chat_extensions:c1', {
      kind: 'chat_extensions',
      id: 'c1',
      data: {
        definitions: [{ ext_uid: 'ext:1', namespaces: [{ name: 'stats', label: 'Stats' }] }],
      },
      updatedAt: 1,
    });
    await nextTick();
    expect(store.definitions.map((definition) => definition.ext_uid)).toEqual(['ext:1']);
    expect(store.rawDefinitions).toHaveLength(1);
  });

  it('lorebook entries update from the shared lorebook_entry records across windows', async () => {
    mocks.listEntries.mockImplementation(async () => {
      const entries = [
        { id: 'e2', book_id: 'b1', key: 'k2', position: 2, spec: {}, revision: 1, created_at: 1, updated_at: 1 },
        { id: 'e1', book_id: 'b1', key: 'k1', position: 1, spec: {}, revision: 1, created_at: 1, updated_at: 1 },
      ];
      emitRecord('lorebook_entry', entries.map((entry) => ({ id: entry.id, data: entry })));
      return entries;
    });
    const store = useLorebookStore();
    const loaded = await store.loadEntries('b1');
    expect(loaded?.map((entry) => entry.id)).toEqual(['e1', 'e2']);
    await Promise.resolve();
    expect(store.getEntries('b1').map((entry) => entry.id)).toEqual(['e1', 'e2']);

    // Another window updates/creates a record: this store sees it reactively.
    const entryNew = { id: 'e3', book_id: 'b1', key: 'k3', position: 3, spec: {}, revision: 1, created_at: 1, updated_at: 1 };
    emitRecord('lorebook_entry', [
      { id: 'e1', data: { id: 'e1', book_id: 'b1', key: 'k1', position: 1, spec: {}, revision: 2, created_at: 1, updated_at: 2 } },
      { id: 'e2', data: { id: 'e2', book_id: 'b1', key: 'k2', position: 2, spec: {}, revision: 1, created_at: 1, updated_at: 1 } },
      { id: 'e3', data: entryNew },
    ]);
    await Promise.resolve();
    expect(store.getEntries('b1').map((entry) => entry.id)).toEqual(['e1', 'e2', 'e3']);
    expect(store.entryById('b1', 'e1')?.revision).toBe(2);
  });
});
