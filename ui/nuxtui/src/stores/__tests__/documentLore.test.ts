import 'fake-indexeddb/auto';
import { nextTick, reactive } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';

const mocks = vi.hoisted(() => ({ guided: {} as any }));
vi.mock('@/sync', async () => ({ sync: (await import('@/sync/facade')).sync }));
vi.mock('../guided', () => ({ useGuidedStore: () => mocks.guided }));
vi.mock('../settings', () => ({ useSettingsStore: () => ({ chatConnections: [], apis: [], effectiveValues: {} }) }));
vi.mock('../tokenCounts', () => ({ useTokenCountsStore: () => ({ count: async () => ({ count: 1 }) }) }));
vi.mock('@/documents/document-text', () => ({
  readDocument: async (file: File) => ({ text: `Text of ${file.name}` }),
  DocumentError: Error,
}));

import { clearAllTables, db } from '@/sync/db';
import { useDocumentLoreStore, type DocumentRun } from '../documentLore';

const KEY = 'lorebook:l1';
const host = { hostKind: 'lorebook', hostId: 'l1' } as unknown as DocumentRun['host'];
const part = (title: string, state: 'todo' | 'done' = 'todo') => ({ title, text: 'Sea', state, ...(state === 'done' ? { entries: [] } : {}) });
const run = (change: Partial<DocumentRun> = {}): DocumentRun => ({
  host, name: 'Harbor', files: [], partTokens: 6000, connectionId: 'c1', instruction: '',
  parts: [part('One')], ...change,
});
const FINISHED = { parts: [part('One', 'done')], draftJson: '{\n  "name": "Harbor"\n}' };
const store = (data: DocumentRun, revision: string) =>
  db.documentRuns.put({ key: KEY, revision, data: JSON.parse(JSON.stringify(data)), updatedAt: 1 });
const stored = async () => (await db.documentRuns.get(KEY))?.data as unknown as DocumentRun | undefined;
const locks = (free: boolean) =>
  vi.stubGlobal('navigator', {
    locks: { request: async (_name: string, _options: unknown, work: (lock: unknown) => unknown) => work(free ? {} : null) },
  });

/** A window of its own: its stores and its list of drafts. */
async function openWindow() {
  setActivePinia(createPinia());
  let made = 0;
  const guided: any = reactive({
    boundHost: host, drafts: [] as { id: string; draftJson: string }[], activeConnectionId: 'c1',
    activeInput: { brief: '', sources: [] }, webSearchActive: false, runHidden: vi.fn(),
    addLocalDraft: vi.fn((_host: unknown, artifact: unknown) => {
      const id = `draft-${(made += 1)}`;
      guided.drafts = [...guided.drafts, { id, draftJson: JSON.stringify(artifact, null, 2) }];
      return id;
    }),
    dismissRequest: vi.fn((id: string) => {
      guided.drafts = guided.drafts.filter((draft: { id: string }) => draft.id !== id);
    }),
  });
  mocks.guided = guided;
  const reader = useDocumentLoreStore();
  await reader.load();
  const type = async (text: string) => {
    guided.drafts = guided.drafts.map((draft: object) => ({ ...draft, draftJson: text }));
    await nextTick();
  };
  return { reader, guided, type };
}

beforeEach(async () => {
  await clearAllTables();
  vi.stubGlobal('navigator', {});
});

it('writes nothing to a run that another window reads', async () => {
  locks(false);
  await store(run(), 'r1');
  const { reader } = await openWindow();
  await reader.start();
  expect(reader.run?.stopped).toBe('Another window is reading this document.');
  expect((await db.documentRuns.get(KEY))?.revision).toBe('r1');
  expect(reader.running).toBe(false);
});

it('takes over what another window finished instead of reading it again', async () => {
  locks(true);
  await store(run(), 'r1');
  const { reader, guided } = await openWindow();
  await store(run(FINISHED), 'r2');
  await reader.start();
  expect(guided.addLocalDraft).toHaveBeenCalledWith(host, { name: 'Harbor' });
  expect(reader.run?.parts[0]?.state).toBe('done');
  expect(guided.runHidden).not.toHaveBeenCalled();
});

describe('two windows without locks', () => {
  it('keeps a discarded run away when its draft is edited in the other window', async () => {
    await store(run(FINISHED), 'r1');
    const a = await openWindow();
    const b = await openWindow();
    a.reader.discard();
    await vi.waitFor(async () => expect(await stored()).toBeUndefined());
    await b.type('{"name":"Mine"}');
    await vi.waitFor(() => expect(b.reader.run).toBeNull());
    expect(await stored()).toBeUndefined();
    expect(b.guided.drafts.map((draft: { draftJson: string }) => draft.draftJson)).toEqual(['{"name":"Mine"}']);
  });

  it('keeps a discarded run away when a part finishes in the other window', async () => {
    await store(run({ parts: [part('One'), part('Two')] }), 'r1');
    const a = await openWindow();
    const b = await openWindow();
    b.guided.runHidden.mockImplementationOnce(async () => {
      a.reader.discard();
      await vi.waitFor(async () => expect(await stored()).toBeUndefined());
      return { state: 'done', artifact: { entries: [] } };
    });
    await b.reader.start();
    expect(b.guided.runHidden).toHaveBeenCalledTimes(1);
    expect(b.reader.run).toBeNull();
    expect(await stored()).toBeUndefined();
  });

  it('does not put an older copy over newer progress', async () => {
    await store(run({ parts: [part('One'), part('Two')] }), 'r1');
    const b = await openWindow();
    b.guided.runHidden.mockImplementationOnce(async () => {
      await store(run({ parts: [part('One', 'done'), part('Two', 'done'), part('Three')] }), 'r2');
      return { state: 'done', artifact: { entries: [] } };
    });
    await b.reader.start();
    expect(b.guided.runHidden).toHaveBeenCalledTimes(1);
    expect((await stored())?.parts).toHaveLength(3);
    expect(b.reader.run?.parts).toHaveLength(3);
    expect(b.reader.run?.stopped).toBe('Another window is reading this document.');
  });

  it('discards only the run it knows', async () => {
    await store(run(FINISHED), 'r1');
    const b = await openWindow();
    await store(run({ name: 'Another book' }), 'r2');
    b.reader.discard();
    await vi.waitFor(() => expect(b.reader.run?.name).toBe('Another book'));
    expect((await stored())?.name).toBe('Another book');
  });

  it('drops the draft of a discarded run when the dialog opens again', async () => {
    await store(run(FINISHED), 'r1');
    const b = await openWindow();
    await db.documentRuns.delete(KEY);
    await b.reader.load();
    expect(b.reader.run).toBeNull();
    expect(b.guided.drafts).toEqual([]);
  });
});

it('keeps every change of a window that is alone, and starts anew after a discard', async () => {
  const { reader, type } = await openWindow();
  await reader.open(new File([''], 'harbor.txt'));
  reader.setPartTokens(3000);
  reader.setPartTokens(4000);
  await vi.waitFor(async () => expect((await stored())?.partTokens).toBe(4000));
  reader.discard();
  await reader.open(new File([''], 'port.txt'));
  await vi.waitFor(async () => expect((await stored())?.name).toBe('port'));
  expect(reader.run?.files.map((file) => file.name)).toEqual(['port.txt']);

  await store(run(FINISHED), 'r9');
  await reader.load();
  await type('{"name":"A"}');
  await type('{"name":"AB"}');
  await vi.waitFor(async () => expect((await stored())?.draftJson).toBe('{"name":"AB"}'));
});
