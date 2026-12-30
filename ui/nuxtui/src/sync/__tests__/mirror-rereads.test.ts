import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllTables, db } from '../db';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import { jsonResponse } from './fixtures';

// Mutations that change other server documents: the worker re-reads those
// into the mirror before the RPC resolves, so no window refetches them.

const reported: unknown[] = [];

function makeCtx(): WorkerContext {
  return {
    refreshAuth: async () => undefined,
    openProfile: async () => undefined,
    reportCleanupError: (error: unknown) => void reported.push(error),
  } as unknown as WorkerContext;
}

/** Answer by `METHOD /path`; an unlisted route fails like a server error. */
function stubServer(routes: Record<string, unknown>): void {
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), 'http://localhost').pathname.replace(/^\/api(\/v1)?(?=\/)/, '');
      const body = routes[`${init?.method ?? 'GET'} ${path}`];
      return body === undefined
        ? jsonResponse({ error: { code: 'internal', message: `no ${path}` } }, 500)
        : jsonResponse(body);
    }),
  );
}

const connection = (cacheIdentity: string) => ({
  connections: [
    {
      api_id: 'api1',
      cache_identity: cacheIdentity,
      context_size: 8192,
      created_at: 1,
      extra_headers: {},
      id: 'conn1',
      max_concurrency: 2,
      model: 'm',
      name: 'Chat',
      options: {},
      party: {},
      provider_config: {},
      revision: 1,
      scroll: {},
      tokenizer: '',
      type: 'chat',
      updated_at: 1,
    },
  ],
});

const api = {
  auth_header: '',
  auth_mode: 'bearer',
  base_url: 'https://api.example.test/v1',
  created_at: 1,
  endpoint_mode: 'api',
  extra_headers: {},
  fixed_host: '',
  fixed_port: 0,
  id: 'api1',
  max_concurrency: 4,
  name: 'API One',
  protocol: 'openai',
  revision: 2,
  secret_name: 'Key',
  updated_at: 1,
};

async function record(kind: string, id = 'default'): Promise<unknown> {
  return (await db.records.get([kind, id]))?.data;
}

beforeEach(async () => {
  reported.length = 0;
  await clearAllTables();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('mirror re-reads after a mutation', () => {
  it('re-reads connections after a secret or API change', async () => {
    const call = createRpcMethods();
    stubServer({
      'PUT /secrets/Key': {
        secret: { name: 'Key', account: '', created_at: 1, revision: 1, updated_at: 1 },
      },
      'GET /connections': connection('after-secret'),
    });
    await call('providers.secrets.put', { name: 'Key', body: { value: 'v' } }, makeCtx());
    expect(await record('secret', 'Key')).toMatchObject({ revision: 1 });
    expect(await record('connection', 'conn1')).toMatchObject({ cache_identity: 'after-secret' });

    stubServer({
      'PATCH /apis/api1': { api },
      'GET /connections': connection('after-api'),
    });
    await call(
      'providers.apis.update',
      { id: 'api1', body: { expected_revision: 1 } },
      makeCtx(),
    );
    expect(await record('connection', 'conn1')).toMatchObject({ cache_identity: 'after-api' });
    expect(reported).toEqual([]);
  });

  it('re-reads the effective profile and defaults after a config patch', async () => {
    stubServer({
      'PATCH /profile/config': { values: { a: 1 }, revision: 2 },
      'GET /profile/effective': {
        values: { a: 1, b: 2 },
        server_compression_available: true,
        server_compression_ready: true, server_compression_block: '',
      },
      'GET /defaults': {
        catalog_hash: 'next',
        configs: [],
        defines: [],
        provenance: [],
        skipped: false,
      },
    });
    await createRpcMethods()(
      'profile.config.patch',
      { body: { expected_revision: 1, patch: { a: 1 } } },
      makeCtx(),
    );
    expect(await record('profile_config')).toMatchObject({ revision: 2 });
    expect(await record('profile_effective')).toMatchObject({ values: { a: 1, b: 2 } });
    expect(await record('defaults')).toMatchObject({ catalog_hash: 'next' });
  });

  it('keeps the mutation successful and records the failure when a re-read fails', async () => {
    stubServer({ 'PATCH /profile/config': { values: {}, revision: 3 } });
    await expect(
      createRpcMethods()(
        'profile.config.patch',
        { body: { expected_revision: 2, patch: {} } },
        makeCtx(),
      ),
    ).resolves.toMatchObject({ revision: 3 });
    expect(await record('profile_config')).toMatchObject({ revision: 3 });
    expect(reported).toHaveLength(2);
  });

  it('refills the wiped mirror after a profile reset', async () => {
    stubServer({
      'POST /profile/reset': { catalog_hash: 'h', revision: 9, values: {} },
      'GET /profile/config': { values: {}, revision: 9 },
      'GET /connections': connection('kept'),
    });
    await db.records.put({ kind: 'universe', id: 'gone', data: {}, updatedAt: 1 });
    await createRpcMethods()('profile.reset', { body: {} }, makeCtx());
    expect(await record('universe', 'gone')).toBeUndefined();
    expect(await record('profile_config')).toMatchObject({ revision: 9 });
    expect(await record('connection', 'conn1')).toMatchObject({ cache_identity: 'kept' });
  });
});
