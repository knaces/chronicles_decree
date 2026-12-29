import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { previewCompression } from '../compressPreview';
import { selectManualCompression } from '../profile-config-core';
import type { ManualCompressionInput } from '../profile-config-core';

const mocks = vi.hoisted(() => ({
  preview: vi.fn(),
  compressText: vi.fn(),
  settings: {
    effectiveValues: {} as Record<string, unknown>,
    serverCompressionAvailable: true as boolean | null,
    serverCompressionReady: true as boolean | null,
    serverCompressionBlock: '',
    ensureLoaded: async () => undefined,
    refresh: async () => undefined,
  },
}));

vi.mock('@/sync', () => ({ sync: { compression: { preview: mocks.preview } } }));
vi.mock('../settings', () => ({ useSettingsStore: () => mocks.settings }));
vi.mock('../compression', () => ({
  useCompressionStore: () => ({ compressText: mocks.compressText }),
}));

type Id = 'server' | 'browser' | 'llm';

function values(
  order: Id[],
  extra: Record<string, unknown> = {},
  off: Id[] = [],
): Record<string, unknown> {
  return {
    compression: {
      engines: order.map((id) => ({ id, enabled: !off.includes(id) })),
      use_server: true,
      server_profile: 'balanced',
      llm: { connection_id: '' },
      ...extra,
    },
  };
}

const LLM = { llm: { connection_id: 'conn-1' } };

function input(over: Partial<ManualCompressionInput>): ManualCompressionInput {
  return {
    values: values(['server', 'browser', 'llm']),
    serverAvailable: true,
    serverReady: true,
    serverBlock: '',
    browserSupported: true,
    ...over,
  };
}

describe('manual compression method', () => {
  it.each<[string, Partial<ManualCompressionInput>, 'preview' | 'browser' | null]>([
    ['server first and working', {}, 'preview'],
    ['browser first', { values: values(['browser', 'server']) }, 'browser'],
    ['LLM first', { values: values(['llm', 'browser'], LLM) }, 'preview'],
    ['LLM without a connection', { values: values(['llm', 'browser']) }, 'browser'],
    ['server not working', { serverReady: false }, 'browser'],
    ['server switched off', { serverAvailable: false }, 'browser'],
    ['server declined', { values: values(['server', 'browser'], { use_server: false }) }, 'browser'],
    [
      'server profile off',
      { values: values(['server', 'browser'], { server_profile: 'off' }) },
      'browser',
    ],
    ['disabled entries', { values: values(['server', 'browser'], {}, ['server']) }, 'browser'],
    ['nothing enabled', { values: values(['server'], {}, ['server']) }, null],
    ['no browser support', { values: values(['browser']), browserSupported: false }, null],
    ['not loaded yet', { values: {}, serverAvailable: null }, 'preview'],
  ])('%s', (_name, over, method) => {
    expect(selectManualCompression(input(over)).method).toBe(method);
  });

  it('says what to set up', () => {
    const hint = (over: Partial<ManualCompressionInput>) => selectManualCompression(input(over)).hint;
    expect(hint({ values: values([]) })).toContain('Turn a compression method on');
    expect(hint({ values: values(['llm']) })).toContain('Pick a connection');
    expect(hint({ values: values(['server']), serverReady: false })).toContain('not working');
    const missing = { values: values(['server']), serverReady: false, serverBlock: 'not_installed' };
    expect(hint(missing)).toContain('not installed');
    const off = selectManualCompression(input({ ...missing, serverBlock: 'off' }));
    expect(off).toMatchObject({ block: 'off', hint: expect.stringContaining('switched off') });
    expect(hint(missing)).not.toContain('Try again later');
    expect(selectManualCompression(input(missing)).block).toBe('not_installed');
    expect(selectManualCompression(input({ ...missing, values: values(['server', 'browser']) })).block).toBe('');
    expect(hint({ values: values(['server']), serverAvailable: false })).toContain('administrator');
  });
});

describe('previewCompression', () => {
  beforeEach(() => {
    vi.stubGlobal('Worker', class {});
    mocks.preview.mockReset().mockResolvedValue({ text: 'server text', model: 's' });
    mocks.compressText.mockReset().mockResolvedValue({ text: 'browser text', model: 'b' });
    mocks.settings.serverCompressionReady = true;
  });
  afterEach(() => vi.unstubAllGlobals());

  it('calls the server for the server and LLM methods', async () => {
    mocks.settings.effectiveValues = values(['llm'], LLM);
    await expect(previewCompression('long')).resolves.toEqual({
      ok: true,
      text: 'server text',
      model: 's',
    });
    expect(mocks.preview).toHaveBeenCalledWith({ text: 'long' });
    expect(mocks.compressText).not.toHaveBeenCalled();
  });

  it('compresses in the browser when that is the first usable method', async () => {
    mocks.settings.effectiveValues = values(['server', 'browser']);
    mocks.settings.serverCompressionReady = false;
    await expect(previewCompression('long')).resolves.toEqual({
      ok: true,
      text: 'browser text',
      model: 'b',
    });
    expect(mocks.compressText).toHaveBeenCalledWith('long');
    expect(mocks.preview).not.toHaveBeenCalled();
  });

  it('returns failures and the missing setup as errors', async () => {
    mocks.settings.effectiveValues = values(['browser']);
    mocks.compressText.mockRejectedValue(new Error('model host is offline'));
    await expect(previewCompression('long')).resolves.toMatchObject({
      ok: false,
      error: { message: 'model host is offline' },
    });
    mocks.settings.effectiveValues = values([]);
    await expect(previewCompression('long')).resolves.toMatchObject({
      ok: false,
      error: { code: 'not_configured' },
    });
  });
});
