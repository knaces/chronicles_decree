import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HEARTBEAT_TTL_MS,
  createConnectionWatch,
  evaluateBootOwnership,
  evaluateHeartbeatTick,
  openBroadcastChannel,
  parseTakeoverMessage,
  parseWorkerHeartbeat,
  shouldYieldToTakeover,
} from '../worker-lease';
import type { TakeoverChannelLike, WorkerHeartbeat } from '../worker-lease';
import { SYNC_SCHEMA_VERSION, WORKER_PROTOCOL_VERSION } from '../worker-rpc';
import { WORKER_BUILD_ID } from '../build-id';
import { jsonResponse } from './fixtures';

type DbModule = typeof import('../db');
type WorkerModule = typeof import('../worker');

const CAPABILITIES = { api_version: '1', build_version: 'test', features: {} };
const ACCOUNT = {
  id: 'acc:1',
  username: 'local',
  is_admin: true,
  active: true,
  has_password: false,
  created_at: 1,
  updated_at: 1,
  revision: 1,
};
const AUTHENTICATED = {
  mode: 'single',
  has_accounts: true,
  user_count: 1,
  login_required: false,
  auto_login: false,
  setup_allowed: false,
  authenticated: true,
  step_up_required: false,
  account: ACCOUNT,
};
const UI_STATE_LIMITS = {
  bytes_per_profile: 1_048_576,
  bytes_per_ui: 1_048_576,
  row_bytes: 65_536,
  rows_per_ui: 1024,
};

class FakePort {
  onmessage: ((event: MessageEvent) => void) | null = null;
  onmessageerror: ((event: MessageEvent) => void) | null = null;
  closed = false;
  posted: unknown[] = [];
  start(): void {}
  close(): void {
    this.closed = true;
  }
  postMessage(message: unknown): void {
    this.posted.push(structuredClone(message));
  }
  send(data: unknown): void {
    this.onmessage?.({ data } as MessageEvent);
  }
}

class FakeTakeoverChannel implements TakeoverChannelLike {
  onmessage: ((event: { data: unknown }) => void) | null = null;
  posted: unknown[] = [];
  closed = false;
  postMessage(message: unknown): void {
    this.posted.push(structuredClone(message));
  }
  close(): void {
    this.closed = true;
  }
  deliver(data: unknown): void {
    this.onmessage?.({ data });
  }
}

function pendingAbort(signal: AbortSignal | null | undefined): Promise<Response> {
  return new Promise<Response>((_resolve, reject) => {
    if (!signal) return;
    const abort = (): void => reject(new DOMException('Aborted', 'AbortError'));
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
  });
}

function authenticatedFetch(signals?: AbortSignal[]): ReturnType<typeof vi.fn> {
  return vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    if (url === '/capabilities') return Promise.resolve(jsonResponse(CAPABILITIES));
    if (url === '/auth/status') return Promise.resolve(jsonResponse(AUTHENTICATED));
    if (url === '/account') return Promise.resolve(jsonResponse({ account: ACCOUNT }));
    if (url === '/ui-state/read') {
      return Promise.resolve(jsonResponse({ ui: 'nuxtui', rows: [], limits: UI_STATE_LIMITS }));
    }
    if (url === '/ui-state/events') {
      if (signals && init?.signal) signals.push(init.signal);
      return pendingAbort(init?.signal);
    }
    throw new Error(`unexpected fetch ${url}`);
  });
}

function heartbeat(overrides: Partial<WorkerHeartbeat> = {}): WorkerHeartbeat {
  const now = Date.now();
  return {
    instanceId: 'other-worker',
    protocol: WORKER_PROTOCOL_VERSION,
    schemaVersion: SYNC_SCHEMA_VERSION,
    buildId: WORKER_BUILD_ID,
    lastActiveAt: now,
    claimedAt: now,
    lastSyncAt: now,
    ...overrides,
  };
}

let dbMod: DbModule;
let worker: WorkerModule | null = null;

beforeEach(async () => {
  vi.resetModules();
  dbMod = await import('../db');
  await dbMod.clearAllTables();
  // Match a normal reload: the schema and mirror account match so boot keeps
  // seeded mirror/heartbeat rows instead of wiping an unowned DB.
  await dbMod.db.meta.put({
    key: dbMod.META_SCHEMA_VERSION,
    value: SYNC_SCHEMA_VERSION,
    updatedAt: 1,
  });
  await dbMod.setMeta(dbMod.META_ACCOUNT, ACCOUNT);
  worker = await import('../worker');
});

afterEach(() => {
  worker?.stopWorkerRuntime();
  worker?.stopFeed();
  worker?.stopAllJobTasks();
  worker = null;
  vi.unstubAllGlobals();
});

async function bootWorker(instance: WorkerModule): Promise<FakePort> {
  const port = new FakePort();
  instance.attachPort(port as unknown as MessagePort);
  port.posted.length = 0;
  port.send({ kind: 'rpc', id: 'boot-1', method: 'boot.status' });
  await vi.waitFor(() => {
    const results = port.posted.filter(
      (message) => (message as { kind?: string }).kind === 'rpc-result',
    );
    expect(results).toHaveLength(1);
  });
  return port;
}

async function readHeartbeat(): Promise<WorkerHeartbeat | undefined> {
  const row = await dbMod.db.meta.get(dbMod.META_WORKER_HEARTBEAT);
  return row?.value as WorkerHeartbeat | undefined;
}

describe('worker ownership helpers', () => {
  it('parses valid heartbeats and takeover messages defensively', () => {
    const row = heartbeat();
    expect(parseWorkerHeartbeat(row)).toEqual(row);
    expect(parseWorkerHeartbeat({ ...row, claimedAt: undefined })).toMatchObject({
      claimedAt: row.lastActiveAt,
    });
    expect(parseWorkerHeartbeat(null)).toBeNull();
    expect(parseWorkerHeartbeat({ ...row, instanceId: '' })).toBeNull();
    expect(parseWorkerHeartbeat({ ...row, lastActiveAt: 'now' })).toBeNull();

    const message = {
      kind: 'takeover',
      instanceId: 'worker-b',
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
      startedAt: 10,
    };
    expect(parseTakeoverMessage(message)).toEqual(message);
    expect(parseTakeoverMessage({ ...message, kind: 'other' })).toBeNull();
    expect(parseTakeoverMessage({ ...message, startedAt: Number.NaN })).toBeNull();
    expect(parseTakeoverMessage('bad')).toBeNull();
  });

  it('evaluates boot ownership: absent/stale/same reclaim, fresh other takes over without reclaim', () => {
    const now = 100_000;
    expect(evaluateBootOwnership(null, 'self', now)).toEqual({
      reclaimInflight: true,
      tookOver: false,
      orphaned: false,
    });
    expect(
      evaluateBootOwnership(heartbeat({ instanceId: 'self' }), 'self', now),
    ).toMatchObject({ reclaimInflight: true });
    expect(
      evaluateBootOwnership(
        heartbeat({ lastActiveAt: now - HEARTBEAT_TTL_MS - 1 }),
        'self',
        now,
      ),
    ).toEqual({ reclaimInflight: true, tookOver: true, orphaned: true });
    expect(
      evaluateBootOwnership(heartbeat({ lastActiveAt: now - HEARTBEAT_TTL_MS }), 'self', now),
    ).toEqual({ reclaimInflight: false, tookOver: true, orphaned: false });
  });

  it('evaluates heartbeat ticks: refresh own, reclaim absent/stale, yield to another live owner', () => {
    const now = 100_000;
    expect(evaluateHeartbeatTick(null, 'self', now)).toBe('reclaim');
    expect(evaluateHeartbeatTick(heartbeat({ instanceId: 'self' }), 'self', now)).toBe('refresh');
    expect(
      evaluateHeartbeatTick(
        heartbeat({ lastActiveAt: now - HEARTBEAT_TTL_MS - 1 }),
        'self',
        now,
      ),
    ).toBe('reclaim');
    expect(evaluateHeartbeatTick(heartbeat(), 'self', now)).toBe('yield');
  });

  it('orders takeover claims without version ranking: newer claim wins, self ignored, ties deterministic', () => {
    const base = parseTakeoverMessage({
      kind: 'takeover',
      instanceId: 'worker-b',
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
      startedAt: 20,
    })!;
    expect(shouldYieldToTakeover('worker-a', 10, base)).toBe(true);
    expect(shouldYieldToTakeover('worker-a', 30, base)).toBe(false);
    expect(shouldYieldToTakeover('worker-b', 20, base)).toBe(false);
    const sameTime = { ...base, startedAt: 10 };
    expect(shouldYieldToTakeover('worker-a', 10, sameTime)).toBe(true);
    expect(shouldYieldToTakeover('worker-c', 10, sameTime)).toBe(false);
  });

  it('treats an unavailable BroadcastChannel constructor as a no-op', () => {
    vi.stubGlobal('BroadcastChannel', undefined);
    expect(openBroadcastChannel()).toBeNull();
  });
});

describe('window reading of the heartbeat', () => {
  /** Tick once a second and return when the reading changed. */
  function run(
    seconds: number,
    row: (second: number) => Partial<WorkerHeartbeat> | null,
    skip: (second: number) => boolean = () => false,
  ): { changes: Array<[number, boolean]>; lost: number[] } {
    const read = createConnectionWatch();
    const changes: Array<[number, boolean]> = [];
    const lost: number[] = [];
    let last = false;
    for (let s = 100; s < 100 + seconds; s++) {
      if (skip(s - 100)) continue;
      const next = row(s - 100);
      const reading = read(
        next
          ? heartbeat({ lastActiveAt: s * 1000, lastSyncAt: s * 1000, ...next })
          : null,
        s * 1000,
      );
      if (reading.stale !== last) changes.push([s - 100, (last = reading.stale)]);
      if (reading.workerLost) lost.push(s - 100);
    }
    return { changes, lost };
  }
  const at = (second: number): number => (100 + second) * 1000;

  it('ignores a slow server that answers at every check (interval + timeout apart)', () => {
    expect(run(300, (s) => ({ lastSyncAt: at(s - (s % 16)) })).changes).toEqual([]);
  });

  it('shows one outage once, and only drops it after contact has held', () => {
    const { changes } = run(120, (s) => ({ lastSyncAt: s < 20 ? at(s) : s < 60 ? at(20) : at(s) }));
    expect(changes).toEqual([
      [38, true],
      [63, false],
    ]);
  });

  it('does not blink on a link that flaps every few seconds', () => {
    // 21s down / 1s up: every change stays on screen for whole seconds.
    const { changes } = run(200, (s) => ({ lastSyncAt: at(s - (s % 22)) }));
    expect(changes.length).toBeGreaterThan(4);
    for (let i = 1; i < changes.length; i++) {
      expect(changes[i]![0] - changes[i - 1]![0]).toBeGreaterThanOrEqual(3);
    }
  });

  it('restarts the clock after sleep or a throttled background tab', () => {
    const asleep = (s: number): boolean => s >= 10 && s < 100;
    const row = (s: number) => ({
      lastSyncAt: at(s < 104 ? 9 : s),
      lastActiveAt: at(s < 104 ? 9 : s),
    });
    expect(run(140, row, asleep)).toEqual({ changes: [], lost: [] });
  });

  it('reports a dead worker once per interval, also when there never was one', () => {
    expect(run(50, () => ({ lastActiveAt: at(0) })).lost).toEqual([20, 40]);
    expect(run(30, () => null).lost).toEqual([20]);
  });
});

describe('worker heartbeat dead-man switch', () => {
  it('writes the heartbeat row at boot and refreshes lastActiveAt on tick while keeping the claim', async () => {
    vi.stubGlobal('fetch', authenticatedFetch());
    await dbMod.db.outbox.add({
      messageKey: 'chat:c1:send:0',
      group: 'chat:c1:turn',
      intentKind: 'request',
      method: 'GET',
      path: '/health',
      state: 'inflight',
      attempts: 0,
      retryAt: Date.now() + 60_000,
      leaseToken: 'lease:orphan',
      leaseAt: 1,
      createdAt: 1,
      updatedAt: 1,
    });
    await bootWorker(worker!);

    const first = await readHeartbeat();
    expect(first).toMatchObject({
      instanceId: worker!.workerEpoch,
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
    });
    expect(first?.lastActiveAt).toBe(first?.claimedAt);
    expect(first?.lastActiveAt).toBeGreaterThan(0);
    // Absent prior heartbeat: orphaned inflight rows are reclaimed on boot.
    const orphan = await dbMod.db.outbox.where('messageKey').equals('chat:c1:send:0').first();
    expect(orphan?.state).toBe('pending');
    expect(orphan?.leaseToken).toBeUndefined();

    const tickAt = (first?.lastActiveAt ?? 0) + 5_000;
    await expect(worker!.heartbeatTick(tickAt)).resolves.toBe('refresh');
    const refreshed = await readHeartbeat();
    expect(refreshed).toEqual({
      ...first,
      lastActiveAt: tickAt,
      lastSyncAt: expect.any(Number),
    });
    // The server answered during boot, so the row says when.
    expect(refreshed?.lastSyncAt).toBeGreaterThan(0);
  });

  it('tells its windows which build took over before closing', async () => {
    vi.stubGlobal('fetch', authenticatedFetch());
    const channel = new FakeTakeoverChannel();
    worker!.setupTakeoverChannel(channel);
    const port = await bootWorker(worker!);
    channel.deliver({
      kind: 'takeover',
      instanceId: 'worker-new',
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: 'newer',
      startedAt: Date.now() + 1_000,
    });
    expect(port.posted.at(-1)).toEqual({ kind: 'retired', buildId: 'newer' });
    expect(port.closed).toBe(true);
  });

  it('only says hello when another build asked for its worker and got this script', async () => {
    const fetchMock = authenticatedFetch();
    vi.stubGlobal('fetch', fetchMock);
    vi.stubGlobal('name', 'nuxtui-sync:v1:s3:older');
    vi.stubGlobal('onconnect', null);
    worker!.bootstrapWorker();
    const port = new FakePort();
    const connect = (globalThis as unknown as { onconnect: (event: unknown) => void }).onconnect;
    connect({ ports: [port] });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(port.posted).toEqual([expect.objectContaining({ kind: 'hello', buildId: WORKER_BUILD_ID })]);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await readHeartbeat()).toBeUndefined();
  });

  it('claims over a stale orphan heartbeat and reclaims inflight outbox rows on boot', async () => {
    vi.stubGlobal('fetch', authenticatedFetch());
    await dbMod.db.meta.put({
      key: dbMod.META_WORKER_HEARTBEAT,
      value: heartbeat({
        instanceId: 'dead-worker',
        lastActiveAt: Date.now() - HEARTBEAT_TTL_MS - 1_000,
        claimedAt: Date.now() - HEARTBEAT_TTL_MS - 1_000,
      }),
      updatedAt: 1,
    });
    await dbMod.db.outbox.add({
      messageKey: 'chat:c1:send:1',
      group: 'chat:c1:turn',
      intentKind: 'request',
      method: 'GET',
      path: '/health',
      state: 'inflight',
      attempts: 0,
      retryAt: Date.now() + 60_000,
      leaseToken: 'lease:old',
      leaseAt: 1,
      createdAt: 1,
      updatedAt: 1,
    });

    await bootWorker(worker!);

    const owned = await readHeartbeat();
    expect(owned?.instanceId).toBe(worker!.workerEpoch);
    const row = await dbMod.db.outbox.where('messageKey').equals('chat:c1:send:1').first();
    expect(row?.state).toBe('pending');
    expect(row?.leaseToken).toBeUndefined();
  });

  it('takes over a fresh different-instance heartbeat with a same-schema build change, broadcasts, does not steal live inflight rows, and stays stable', async () => {
    vi.stubGlobal('fetch', authenticatedFetch());
    const channel = new FakeTakeoverChannel();
    worker!.setupTakeoverChannel(channel);
    const previous = heartbeat({
      instanceId: 'old-build-worker',
      buildId: 'previous-build',
      lastActiveAt: Date.now(),
      claimedAt: Date.now(),
    });
    await dbMod.db.meta.put({
      key: dbMod.META_WORKER_HEARTBEAT,
      value: previous,
      updatedAt: 1,
    });
    await dbMod.db.outbox.add({
      messageKey: 'chat:c1:send:2',
      group: 'chat:c1:turn',
      intentKind: 'request',
      method: 'GET',
      path: '/health',
      state: 'inflight',
      attempts: 0,
      leaseToken: 'lease:live',
      leaseAt: Date.now(),
      createdAt: 1,
      updatedAt: 1,
    });

    await bootWorker(worker!);

    const owned = await readHeartbeat();
    expect(owned).toMatchObject({
      instanceId: worker!.workerEpoch,
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
    });
    expect(owned?.claimedAt).toBeGreaterThanOrEqual(previous.claimedAt);
    // Live previous owner: takeover is announced but its inflight row is not stolen.
    expect(channel.posted).toEqual([
      {
        kind: 'takeover',
        instanceId: worker!.workerEpoch,
        protocol: WORKER_PROTOCOL_VERSION,
        schemaVersion: SYNC_SCHEMA_VERSION,
        buildId: WORKER_BUILD_ID,
        startedAt: owned?.claimedAt,
      },
    ]);
    const row = await dbMod.db.outbox.where('messageKey').equals('chat:c1:send:2').first();
    expect(row?.state).toBe('inflight');
    expect(row?.leaseToken).toBe('lease:live');

    // No ping-pong: the new owner refreshes its own heartbeat instead of yielding.
    await expect(worker!.heartbeatTick((owned?.lastActiveAt ?? 0) + 5_000)).resolves.toBe('refresh');
    expect((await readHeartbeat())?.instanceId).toBe(worker!.workerEpoch);
  });

  it('yields and closes on tick when another live instance owns the heartbeat without writing status after close', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', authenticatedFetch(signals));
    const closeSpy = vi.fn();
    vi.stubGlobal('close', closeSpy);
    const port = await bootWorker(worker!);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const statusPuts = vi
      .spyOn(dbMod.db.meta, 'put')
      .mockClear();

    await dbMod.db.meta.put({
      key: dbMod.META_WORKER_HEARTBEAT,
      value: heartbeat({ instanceId: 'worker-b', lastActiveAt: Date.now(), claimedAt: Date.now() }),
      updatedAt: Date.now(),
    });
    statusPuts.mockClear();

    await expect(worker!.heartbeatTick(Date.now() + 5_000)).resolves.toBe('yield');
    expect(dbMod.db.isOpen()).toBe(false);
    expect(signals[0]?.aborted).toBe(true);
    expect(closeSpy).toHaveBeenCalledTimes(1);
    expect(worker!.attachedPortCount()).toBe(0);
    expect(port.closed).toBe(true);
    // Takeover cleanup writes nothing after closing (no status/meta mutation).
    expect(statusPuts).not.toHaveBeenCalled();
    // Subsequent ticks are closed no-ops and never throw.
    await expect(worker!.heartbeatTick(Date.now() + 10_000)).resolves.toBe('closed');
    expect(closeSpy).toHaveBeenCalledTimes(1);
    statusPuts.mockRestore();
  });
});

describe('worker BroadcastChannel takeover', () => {
  it('ignores older/self messages and closes via the shared cleanup on a newer takeover', async () => {
    const signals: AbortSignal[] = [];
    vi.stubGlobal('fetch', authenticatedFetch(signals));
    const closeSpy = vi.fn();
    vi.stubGlobal('close', closeSpy);
    const channel = new FakeTakeoverChannel();
    worker!.setupTakeoverChannel(channel);
    await bootWorker(worker!);
    await vi.waitFor(() => expect(signals).toHaveLength(1));
    const owned = await readHeartbeat();
    expect(channel.posted).toHaveLength(1);

    // Same-instance and older-claim messages never close the current owner.
    channel.deliver({
      kind: 'takeover',
      instanceId: worker!.workerEpoch,
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
      startedAt: (owned?.claimedAt ?? 0) + 100,
    });
    channel.deliver({
      kind: 'takeover',
      instanceId: 'older-worker',
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
      startedAt: 1,
    });
    await Promise.resolve();
    expect(dbMod.db.isOpen()).toBe(true);
    expect(closeSpy).not.toHaveBeenCalled();

    channel.deliver({
      kind: 'takeover',
      instanceId: 'newer-worker',
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
      startedAt: (owned?.claimedAt ?? 0) + 1_000,
    });
    await vi.waitFor(() => {
      expect(dbMod.db.isOpen()).toBe(false);
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
    expect(channel.closed).toBe(true);
    expect(signals[0]?.aborted).toBe(true);
    // Idempotent: repeated takeover messages after close are no-ops.
    worker!.handleTakeoverMessage({
      kind: 'takeover',
      instanceId: 'newer-worker-2',
      protocol: WORKER_PROTOCOL_VERSION,
      schemaVersion: SYNC_SCHEMA_VERSION,
      buildId: WORKER_BUILD_ID,
      startedAt: Date.now() + 60_000,
    });
    await Promise.resolve();
    expect(closeSpy).toHaveBeenCalledTimes(1);
  });
});
