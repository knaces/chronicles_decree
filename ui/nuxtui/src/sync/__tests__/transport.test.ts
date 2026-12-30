import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ApiError,
  ContractError,
  attachJobStream,
  entityMediaBytesUrl,
  isStepUpRequired,
  matchRoute,
  onSessionExpired,
  requestBlob,
  requestByPath,
  requestRoute,
  resetSessionRefreshState,
  startActionStreamByPath,
  uploadEntityMedia,
  uploadEntityMediaRaw,
} from '../transport';
import type { ActionResponse } from '../../contracts/wire.generated';
import { makeAction, jsonResponse, sseResponse } from './fixtures';

const entityAsset = {
  id: 'asset-1',
  mime: 'image/png',
  short_id: 'hero-1', size_bytes: 3,
  tags: ['a', 'b'],
  note: 'n',
  created_at: 1,
  updated_at: 2,
  revision: 1,
};

afterEach(() => {
  vi.unstubAllGlobals();
  resetSessionRefreshState();
});

describe('transport requestRoute', () => {
  it('validates responses, sends credentials and origin-root URLs', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      jsonResponse({ api_version: '1', build_version: 'b', features: { streaming: true } }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const caps = await requestRoute<{ api_version: string; build_version: string }>(
      'capabilities.get',
    );
    expect(caps.api_version).toBe('1');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/capabilities');
    expect(init.method).toBe('GET');
    expect(init.credentials).toBe('include');
    expect((init.headers as Record<string, string>).Accept).toBe('application/json');
  });

  it('rejects invalid response payloads with ContractError', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(jsonResponse({})));
    await expect(requestRoute('health.get')).rejects.toBeInstanceOf(ContractError);
  });

  it('validates request bodies against the strict schema before fetch', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    await expect(
      requestRoute('auth.login', { body: { username: 'a', password: 'b', extra: true } }),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects stream routes in requestRoute', async () => {
    await expect(
      requestRoute('chats.images.bytes', { params: { id: 'c1', imageID: 'i1' } }),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'route' });
  });

  it('sends the JSON request body for routes with a request schema', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ counts: [3], encoding: 'test-enc' }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await requestRoute<{ counts: number[]; encoding: string }>('prompting.tokens', {
      body: { connection_id: 'conn-1', texts: ['abc'] },
    });
    expect(result.counts).toEqual([3]);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/prompting/tokens');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('application/json');
    expect(JSON.parse(String(init.body))).toEqual({ connection_id: 'conn-1', texts: ['abc'] });
  });

  it('parses error envelopes into typed ApiError with flattened extras', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse(
            { error: 'revision mismatch', code: 'conflict', current: { revision: 3 } },
            409,
            { 'X-Request-ID': 'req-1' },
          ),
        )
        .mockResolvedValueOnce(
          jsonResponse({ error: 'slow down', code: 'throttled', retry_after: 2 }, 429),
        )
        .mockResolvedValueOnce(
          jsonResponse(
            { error: 'row too large', code: 'ui_state_too_large', cap: 100, bytes: 120 },
            413,
          ),
        )
        .mockResolvedValueOnce(
          jsonResponse({ error: 'boom', code: 'internal', request_id: 'env-req' }, 500),
        ),
    );
    await expect(requestRoute('health.get')).rejects.toMatchObject({
      name: 'ApiError',
      status: 409,
      code: 'conflict',
      retryable: false,
      current: { revision: 3 },
      requestId: 'req-1',
    });
    await expect(requestRoute('health.get')).rejects.toMatchObject({
      status: 429,
      retryable: true,
      retryAfter: 2,
    });
    await expect(requestRoute('health.get')).rejects.toMatchObject({
      status: 413,
      code: 'ui_state_too_large',
      retryable: false,
      cap: 100,
      bytes: 120,
    });
    await expect(requestRoute('health.get')).rejects.toMatchObject({
      status: 500,
      retryable: true,
      requestId: 'env-req',
    });
  });

  it('classifies network failures as retryable ApiError(status 0)', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('offline')));
    const error = await requestRoute('health.get').catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    const api = error as ApiError;
    expect(api.status).toBe(0);
    expect(api.code).toBe('network');
    expect(api.retryable).toBe(true);
    expect(api.network).toBe(true);
  });

  it('validates body and response for raw path requests mapped to routes', async () => {
    const row = {
      namespace: 'ui.prefs',
      key: 'theme',
      scope: 'ui',
      value: { mode: 'dark' },
      revision: 2,
      schema_version: 1,
      updated_at: 1_700_000_000_000,
      bytes: 12,
    };
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(row));
    vi.stubGlobal('fetch', fetchMock);
    const result = await requestByPath<{ revision: number }>({
      method: 'PUT',
      path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
      body: { patch: { mode: 'dark' }, revision: 1, schema_version: 1 },
      idempotencyKey: 'ui:ui.prefs:theme:ui',
    });
    expect(result.revision).toBe(2);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/ui-state/nuxtui/ui.prefs/theme?scope=ui');
    expect(init.method).toBe('PUT');
    const headers = init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe('ui:ui.prefs:theme:ui');
    expect(headers['Content-Type']).toBe('application/json');

    await expect(
      requestByPath({
        method: 'PUT',
        path: '/ui-state/nuxtui/ui.prefs/theme?scope=ui',
        body: { revision: 1, unknown_field: true },
      }),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'request' });
    await expect(
      requestByPath({ method: 'POST', path: '/chats/c1/actions', body: { type: 'send', payload: {} } }),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'route' });
  });
});

describe('cookie refresh and step-up', () => {
  it('refreshes once (single-flight) on 401 and replays each request once', async () => {
    let refreshCalls = 0;
    let chatCalls = 0;
    const fetchMock = vi.fn(async (url: string, _init?: RequestInit) => {
      void _init;
      if (url === '/auth/refresh') {
        refreshCalls++;
        return jsonResponse({
          account: {
            id: 'acct1',
            username: 'u',
            active: true,
            has_password: true,
            idle_logout_minutes: 0,
            ui: '',
            media_limit_bytes: 0,
            is_admin: true,
            created_at: 1,
            updated_at: 2,
            revision: 1,
          },
          access_expires_at: 10,
          refresh_expires_at: 20,
        });
      }
      if (url === '/chats') {
        chatCalls++;
        if (chatCalls <= 2) {
          return jsonResponse({ error: 'unauthorized', code: 'unauthorized' }, 401);
        }
        return jsonResponse({ chats: [] });
      }
      throw new Error(`unexpected fetch ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);
    const [a, b] = await Promise.all([
      requestRoute<{ chats: unknown[] }>('chats.list'),
      requestRoute<{ chats: unknown[] }>('chats.list'),
    ]);
    expect(a.chats).toEqual([]);
    expect(b.chats).toEqual([]);
    expect(refreshCalls).toBe(1);
    expect(chatCalls).toBe(4);
    const refreshCall = fetchMock.mock.calls.find((call) => call[0] === '/auth/refresh');
    const refreshInit = (refreshCall?.[1] ?? {}) as RequestInit;
    expect(refreshInit.method).toBe('POST');
    expect(JSON.parse(String(refreshInit.body))).toEqual({});
  });

  it('notifies session-expired listeners when refresh fails and returns the 401', async () => {
    let expired = 0;
    const off = onSessionExpired(() => {
      expired++;
    });
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(jsonResponse({ error: 'unauthorized', code: 'unauthorized' }, 401))
        .mockResolvedValueOnce(jsonResponse({ error: 'no refresh', code: 'unauthorized' }, 401)),
    );
    await expect(requestRoute('chats.list')).rejects.toMatchObject({
      status: 401,
      code: 'unauthorized',
    });
    expect(expired).toBe(1);
    off();
  });

  it('surfaces 403 step_up_required distinctly and supports POST /auth/step-up', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse(
          { error: 'step-up required', code: 'step_up_required' },
          403,
        ),
      )
      .mockResolvedValueOnce(jsonResponse({ step_up: true }));
    vi.stubGlobal('fetch', fetchMock);
    const error = await requestRoute('admin.restart', { body: {} }).catch((err: unknown) => err);
    expect(error).toBeInstanceOf(ApiError);
    expect(isStepUpRequired(error)).toBe(true);
    expect((error as ApiError).status).toBe(403);
    expect((error as ApiError).code).toBe('step_up_required');

    const step = await requestRoute<{ step_up: boolean }>('auth.stepUp', {
      body: { password: 'pw' },
    });
    expect(step.step_up).toBe(true);
    const [url] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(url).toBe('/auth/step-up');
  });
});

describe('binary, upload and action stream helpers', () => {
  it('returns binary route bytes as blob/bytes', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      new Response(new Uint8Array([1, 2, 3]), {
        status: 200,
        headers: { 'content-type': 'image/png' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const blob = await requestBlob('chats.images.bytes', {
      params: { id: 'c1', imageID: 'img1' },
    });
    expect(blob.size).toBe(3);
    expect(blob.type).toBe('image/png');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/chats/c1/images/img1/bytes');
    expect(init.method).toBe('GET');
  });

  it('uploads entity media as multipart FormData and validates the asset response', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(entityAsset));
    vi.stubGlobal('fetch', fetchMock);
    const asset = await uploadEntityMedia('characters', 'ch1', {
      file: new Blob(['abc'], { type: 'image/png' }),
      tags: ['a', 'b'],
      note: 'n',
    });
    expect(asset.id).toBe('asset-1');
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/characters/ch1/media');
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    const form = init.body as FormData;
    expect(form.get('file')).toBeInstanceOf(Blob);
    expect(form.get('tags')).toBe('a,b');
    expect(form.get('note')).toBe('n');
    const headers = init.headers as Record<string, string>;
    expect(headers['Content-Type']).toBeUndefined();
  });

  it('uploads entity media as a raw image body with query tags/note', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(entityAsset));
    vi.stubGlobal('fetch', fetchMock);
    await uploadEntityMediaRaw('universes', 'u1', {
      data: new Uint8Array([9, 8]),
      contentType: 'image/png',
      tags: ['x'],
      note: 'z',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/universes/u1/media?tags=x&note=z');
    expect(init.method).toBe('POST');
    expect((init.headers as Record<string, string>)['Content-Type']).toBe('image/png');
    expect(init.body).toBeInstanceOf(Uint8Array);
  });

  it('submits an action with strict {type,payload}, Idempotency-Key and bare 202 ActionResponse', async () => {
    const action = makeAction({ state: 'queued', job_id: '' });
    const fetchMock = vi.fn().mockResolvedValueOnce(jsonResponse(action, 202));
    vi.stubGlobal('fetch', fetchMock);
    const result = await startActionStreamByPath(
      '/chats/c1/actions',
      { type: 'send', payload: { text: 'hi' } },
      'chat:c1:send:1',
    );
    expect(result.kind).toBe('accepted');
    if (result.kind === 'accepted') {
      expect((result.action as ActionResponse).id).toBe(action.id);
      expect(result.action.job_id).toBe('');
    }
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/chats/c1/actions');
    const headers = init.headers as Record<string, string>;
    expect(headers['Idempotency-Key']).toBe('chat:c1:send:1');
    expect(headers.Accept).toBe('text/event-stream');
    expect(JSON.parse(String(init.body))).toEqual({ type: 'send', payload: { text: 'hi' } });

    // Strict request validation and idempotency-key validation happen before fetch.
    fetchMock.mockClear();
    await expect(
      startActionStreamByPath('/chats/c1/actions', { type: 'send' } as never, 'k'),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'request' });
    await expect(
      startActionStreamByPath('/chats/c1/actions', { type: 'send', payload: {} }, '   '),
    ).rejects.toMatchObject({ name: 'ContractError', kind: 'request' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a wrapped 202 action body', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce(jsonResponse({ action: makeAction() }, 202)),
    );
    await expect(
      startActionStreamByPath(
        '/chats/c1/actions',
        { type: 'send', payload: {} },
        'key-1',
      ),
    ).rejects.toBeInstanceOf(ContractError);
  });

  it('streams an action response and sends Last-Event-ID on resubmission', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(
      sseResponse([
        'id: 5\nevent: job_done\ndata: {"job_id":"j1","outcome":{"ok":true}}\n\n',
      ]),
    );
    vi.stubGlobal('fetch', fetchMock);
    const submission = await startActionStreamByPath(
      '/chats/c1/actions',
      { type: 'send', payload: { text: 'hi' } },
      'chat:c1:send:2',
      { lastEventId: 4 },
    );
    expect(submission.kind).toBe('stream');
    if (submission.kind === 'stream') {
      const frames = [];
      for await (const frame of submission.connection.frames) frames.push(frame);
      expect(frames[0]?.event).toBe('job_done');
      expect(frames[0]?.id).toBe('5');
      submission.connection.abort();
    }
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Record<string, string>;
    expect(headers['Last-Event-ID']).toBe('4');
    expect(headers.Accept).toBe('text/event-stream');
  });

  it('attaches job events with Last-Event-ID and surfaces 410 job_lost', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        jsonResponse({ error: 'job not found', code: 'job_lost' }, 410),
      )
      .mockResolvedValueOnce(
        sseResponse([
          'id: 1\nevent: delta\ndata: {"stage":"main","sequence":1,"text":"hi"}\n\n',
        ]),
      );
    vi.stubGlobal('fetch', fetchMock);
    await expect(attachJobStream('j1', 5)).rejects.toMatchObject({
      name: 'ApiError',
      status: 410,
      code: 'job_lost',
    });
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/jobs/j1/events');
    expect((init.headers as Record<string, string>)['Last-Event-ID']).toBe('5');

    const conn = await attachJobStream('j1');
    expect(conn.response.status).toBe(200);
    conn.abort();
  });
});

describe('matchRoute', () => {
  it('matches templated paths by method and decodes params', () => {
    const matched = matchRoute('GET', '/chats/chat%201/rows');
    expect(matched?.route.id).toBe('chats.rows.list');
    expect(matched?.params.id).toBe('chat 1');
    expect(matchRoute('DELETE', '/chats/chat%201/rows')).toBeNull();
    expect(matchRoute('PUT', '/ui-state/nuxtui/ui.prefs/theme')?.route.id).toBe('uiState.rowPut');
  });
});

describe('entityMediaBytesUrl', () => {
  it('builds origin-root entity gallery byte paths with encoded ids', () => {
    expect(entityMediaBytesUrl('characters', 'ch1', 'asset1')).toBe(
      '/characters/ch1/media/asset1/bytes',
    );
    expect(entityMediaBytesUrl('universes', 'u1', 'asset 1')).toBe(
      '/universes/u1/media/asset%201/bytes',
    );
    expect(entityMediaBytesUrl('characters', 'ch 1', 'a/1')).toBe(
      '/characters/ch%201/media/a%2F1/bytes',
    );
  });

  it('fails loud when an id is empty', () => {
    expect(() => entityMediaBytesUrl('characters', '', 'asset1')).toThrow(/entityId/);
    expect(() => entityMediaBytesUrl('universes', 'u1', '')).toThrow(/assetId/);
  });
});
