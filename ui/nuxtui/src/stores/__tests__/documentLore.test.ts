import { reactive } from 'vue';
import { beforeEach, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({ stored: null as unknown, put: vi.fn(async () => {}), guided: {} as any }));
vi.mock('@/sync', () => ({
  sync: {
    getDocumentRun: async () => structuredClone(mocks.stored),
    putDocumentRun: mocks.put,
    deleteDocumentRun: async () => {},
  },
}));
vi.mock('../guided', () => ({ useGuidedStore: () => mocks.guided }));
vi.mock('../settings', () => ({ useSettingsStore: () => ({ chatConnections: [], apis: [], effectiveValues: {} }) }));
vi.mock('../tokenCounts', () => ({ useTokenCountsStore: () => ({}) }));
vi.mock('@/documents/document-text', () => ({ readDocument: vi.fn(), DocumentError: Error }));

import { useDocumentLoreStore, type DocumentRun } from '../documentLore';

const host = { hostKind: 'lorebook', hostId: 'l1' } as unknown as DocumentRun['host'];
const stored = (change: Partial<DocumentRun> = {}): DocumentRun => ({
  host, name: 'Harbor', files: [], partTokens: 6000, connectionId: 'c1', instruction: '',
  parts: [{ title: 'One', text: 'Sea', state: 'todo' }], ...change,
});
const locks = (free: boolean) =>
  vi.stubGlobal('navigator', {
    locks: { request: async (_name: string, _options: unknown, work: (lock: unknown) => unknown) => work(free ? {} : null) },
  });

beforeEach(() => {
  setActivePinia(createPinia());
  mocks.put.mockClear();
  mocks.guided = reactive({
    boundHost: host, drafts: [], activeConnectionId: 'c1', activeInput: { brief: '' }, addLocalDraft: vi.fn(() => 'draft-1'),
  });
});

it('writes nothing to a run that another window reads', async () => {
  locks(false);
  mocks.stored = stored();
  const store = useDocumentLoreStore();
  await store.load();
  await store.start();
  expect(store.run?.stopped).toBe('Another window is reading this document.');
  expect(mocks.put).not.toHaveBeenCalled();
  expect(store.running).toBe(false);
});

it('takes over what another window finished instead of reading it again', async () => {
  locks(true);
  mocks.stored = stored();
  const store = useDocumentLoreStore();
  await store.load();
  mocks.stored = stored({ parts: [{ title: 'One', text: 'Sea', state: 'done', entries: [] }], draftJson: '{"name":"Harbor"}' });
  await store.start();
  expect(mocks.guided.addLocalDraft).toHaveBeenCalledWith(host, { name: 'Harbor' });
  expect(store.run?.parts[0]?.state).toBe('done');
});
