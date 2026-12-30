import { afterEach, describe, expect, it, vi } from 'vitest';
import { ContractError } from '../transport';
import { createRpcMethods } from '../rpc-methods';
import type { WorkerContext } from '../rpc-methods';
import type { SyncStatus } from '../worker-rpc';
import { jsonResponse } from './fixtures';

const status: SyncStatus = {
  state: 'authenticated',
  capabilities: null,
  authStatus: null,
  account: null,
  authMode: 'single',
  hasAccounts: true,
  setupAllowed: false,
  needsSetup: false,
  opening: false,
  error: null,
  online: true,
  updatedAt: 0,
  epoch: '',
};

function makeCtx(): WorkerContext {
  return {
    ready: async () => status,
    getStatus: () => status,
    logout: async () => ({ left: null }),
    refreshAuth: async () => undefined,
    openProfile: async () => undefined,
    openChat: async () => {
      throw new Error('openChat not stubbed');
    },
    attachJob: async () => undefined,
    onChatDeleted: async () => undefined,
    notifyChatDeleted: () => undefined,
    reportCleanupError: async () => undefined,
  };
}

const previewBody = {
  source: { format: 'png', spec: 'v2', kind: 'character_card' },
  display_name: 'Mira',
  canonical_name: '7L7_Mira',
  universe: null,
  lorebook: null,
  existing: [],
  warnings: [],
  unresolved: [],
};

const importBody = {
  tally: { added: 1, updated: 0, overwritten: 0, renamed: 0, skipped: 0, duplicate: 0 },
  results: [{ index: 0, action: 'added', name: '7L7_Mira', id: 'u9' }],
  warnings: [],
  unresolved: [],
};

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('library SillyTavern raw upload rpc', () => {
  it('posts preview bytes with query options, content type and validates the response', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(previewBody));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const data = new Uint8Array([1, 2, 3]);

    const result = await call(
      'library.sillyTavern.preview',
      {
        data,
        contentType: 'image/png',
        mode: 'overwrite',
        lorebook: 'user',
        name: 'Hint',
      },
      makeCtx(),
    );

    expect(result).toEqual(previewBody);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/library/sillytavern/preview?mode=overwrite&lorebook=user&name=Hint');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBe('image/png');
    expect(headers.Accept).toBe('application/json');
    expect(init.body).toBe(data);
    expect(init.credentials).toBe('include');
  });

  it('posts import ArrayBuffer bytes without query when options are absent', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(importBody));
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    const data = new Uint8Array([9, 8, 7]).buffer;

    const result = await call('library.sillyTavern.import', { data }, makeCtx());

    expect(result).toEqual(importBody);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/library/sillytavern/import');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
    expect(init.body).toBe(data);
  });

  it('rejects missing binary data before fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    const call = createRpcMethods();
    await expect(
      call('library.sillyTavern.preview', { contentType: 'image/png' }, makeCtx()),
    ).rejects.toBeInstanceOf(ContractError);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
