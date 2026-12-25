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
  [K in (typeof LIBRARY_KINDS)[number][0]]?: { list?: Rpc<unknown>; get?: Rpc<unknown>; entries?: object };
};

/** RPC groups of the settings store; each test mocks only the calls it uses. */
interface EntityMocks {
  list?: Rpc<unknown>;
  create?: Rpc<unknown>;
  update?: Rpc<unknown>;
  put?: Rpc<unknown>;
  delete?: Rpc<unknown>;
  test?: Rpc<unknown>;
}
interface DocumentMocks {
  get?: Rpc<unknown>;
  patch?: Rpc<unknown>;
  put?: Rpc<unknown>;
}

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

  /** RPC deleting the entity named by its first argument. */
  const drop = (kind: string, rpc: Rpc<unknown>) =>
    after(rpc, (_value, args) => remove(kind, String(args[0])));
  /** RPC returning a singleton document (profile config, defaults, ...). */
  const single = (kind: string, rpc: Rpc<unknown>) =>
    after(rpc, (value) => put(kind, 'default', value));

  /** One entity RPC group with its reads and writes mirrored. */
  function entity<A extends EntityMocks>(kind: string, api: A, idField = 'id'): A {
    return {
      ...api,
      ...(api.list && { list: list(kind, api.list, idField) }),
      ...(api.create && { create: save(kind, api.create, idField) }),
      ...(api.update && { update: save(kind, api.update, idField) }),
      ...(api.put && { put: save(kind, api.put, idField) }),
      ...(api.delete && { delete: drop(kind, api.delete) }),
    };
  }

  /** One singleton RPC group with its reads and writes mirrored. */
  function document<A extends DocumentMocks>(kind: string, api: A): A {
    return {
      ...api,
      ...(api.get && { get: single(kind, api.get) }),
      ...(api.patch && { patch: single(kind, api.patch) }),
      ...(api.put && { put: single(kind, api.put) }),
    };
  }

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
    single,
    /** The `sync.providers` mock, mirrored. */
    providers: (api: { connections?: EntityMocks; apis?: EntityMocks; secrets?: EntityMocks }) => ({
      connections: entity('connection', api.connections ?? {}),
      apis: entity('api', api.apis ?? {}),
      secrets: entity('secret', api.secrets ?? {}, 'name'),
    }),
    /** The `sync.profile` document mocks, mirrored. */
    profile: (api: {
      config?: DocumentMocks;
      effective?: DocumentMocks;
      regex?: DocumentMocks;
    }) => ({
      config: document('profile_config', api.config ?? {}),
      effective: document('profile_effective', api.effective ?? {}),
      regex: document('profile_regex', api.regex ?? {}),
    }),
    /** The `sync.defaults` mock, mirrored. */
    defaults: (api: DocumentMocks) => document('defaults', api),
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
