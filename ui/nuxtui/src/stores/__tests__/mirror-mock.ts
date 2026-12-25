import { BehaviorSubject, map } from 'rxjs';
import type { Observable } from 'rxjs';
import type { RecordDoc } from '@/sync';

// In-memory stand-in for the Dexie record mirror. Stores read entities only
// from the mirror, so store tests wrap their RPC mocks here: a wrapped mock
// writes its result the way the sync worker does before it resolves.

type Rpc<T> = (...args: never[]) => T | Promise<T>;

const LIBRARY_KINDS = [
  ['universes', 'universe'],
  ['characters', 'character'],
  ['promptbook', 'promptbook'],
  ['lorebooks', 'lorebook'],
  ['quickReplies', 'quick_reply'],
] as const;

type LibraryMocks = {
  [K in (typeof LIBRARY_KINDS)[number][0]]?: { list?: Rpc<unknown>; get?: Rpc<unknown> };
};

export function createMirrorMock() {
  const kinds = new Map<string, BehaviorSubject<RecordDoc[]>>();
  let clock = 0;

  function subject(kind: string): BehaviorSubject<RecordDoc[]> {
    let entry = kinds.get(kind);
    if (!entry) {
      entry = new BehaviorSubject<RecordDoc[]>([]);
      kinds.set(kind, entry);
    }
    return entry;
  }

  function doc(kind: string, id: string, data: unknown): RecordDoc {
    clock += 1;
    return { kind, id, data, updatedAt: clock };
  }

  /** Replace every record of a kind. */
  function replace(kind: string, items: ReadonlyArray<{ id: string; data: unknown }>): void {
    const docs = items.map((item) => doc(kind, item.id, item.data));
    subject(kind).next(docs.sort((a, b) => (a.id < b.id ? -1 : 1)));
  }

  function set(kind: string, items: readonly unknown[], idField = 'id'): void {
    replace(
      kind,
      items.map((data) => ({ id: String((data as Record<string, unknown>)[idField]), data })),
    );
  }

  function put(kind: string, id: string, data: unknown): void {
    const rest = subject(kind).value.filter((entry) => entry.id !== id);
    subject(kind).next([...rest, doc(kind, id, data)].sort((a, b) => (a.id < b.id ? -1 : 1)));
  }

  function remove(kind: string, id: string): void {
    subject(kind).next(subject(kind).value.filter((entry) => entry.id !== id));
  }

  function after<T>(rpc: Rpc<T>, write: (value: T, args: unknown[]) => void) {
    return async (...args: unknown[]): Promise<T> => {
      const value = await rpc(...(args as never[]));
      write(value, args);
      return value;
    };
  }

  /** RPC returning the full list of a kind. */
  const list = (kind: string, rpc: Rpc<unknown>, idField = 'id') =>
    after(rpc, (items) => set(kind, (items ?? []) as unknown[], idField));
  /** RPC returning one created or updated entity. */
  const save = (kind: string, rpc: Rpc<unknown>, idField = 'id') =>
    after(rpc, (item) => put(kind, String((item as Record<string, unknown>)[idField]), item));

  return {
    observeRecords: <T>(kind: string) => subject(kind).asObservable() as Observable<RecordDoc<T>[]>,
    observeRecord: <T>(kind: string, id: string) =>
      subject(kind).pipe(
        map((docs) => docs.find((entry) => entry.id === id) as RecordDoc<T> | undefined),
      ),
    replace,
    set,
    put,
    /** Clear every record (between tests). */
    reset: () => {
      for (const entry of kinds.values()) entry.next([]);
    },
    list,
    save,
    /** RPC deleting the entity named by its first argument. */
    drop: (kind: string, rpc: Rpc<unknown>) =>
      after(rpc, (_value, args) => remove(kind, String(args[0]))),
    /** RPC returning a singleton document (profile config, defaults, ...). */
    single: (kind: string, rpc: Rpc<unknown>) =>
      after(rpc, (value) => put(kind, 'default', value)),
    /** The `sync.library` mock with catalog lists and universe reads mirrored. */
    library: <L extends LibraryMocks>(library: L) => ({
      ...library,
      ...Object.fromEntries(
        LIBRARY_KINDS.filter(([key]) => library[key]).map(([key, kind]) => {
          const api = library[key]!;
          return [
            key,
            {
              ...api,
              ...(api.list ? { list: list(kind, api.list) } : {}),
              ...(key === 'universes' && api.get ? { get: save(kind, api.get) } : {}),
            },
          ];
        }),
      ),
    }),
  };
}

export type MirrorMock = ReturnType<typeof createMirrorMock>;
