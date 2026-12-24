import { afterEach, describe, expect, it, vi } from 'vitest';
import { CompressionNotSupportedError } from '../manifest';
import { loadCompressionRuntime, probeWebGpuAdapter } from '../runtime';

function stubNavigator(value: unknown): void {
  vi.stubGlobal('navigator', value);
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('probeWebGpuAdapter (adapter probe decides tier only)', () => {
  it('no navigator.gpu -> false', async () => {
    stubNavigator({});
    await expect(probeWebGpuAdapter()).resolves.toBe(false);
  });

  it('gpu without requestAdapter -> false', async () => {
    stubNavigator({ gpu: {} });
    await expect(probeWebGpuAdapter()).resolves.toBe(false);
  });

  it('adapter resolves -> true', async () => {
    stubNavigator({ gpu: { requestAdapter: async () => ({}) } });
    await expect(probeWebGpuAdapter()).resolves.toBe(true);
  });

  it('adapter resolves null -> false', async () => {
    stubNavigator({ gpu: { requestAdapter: async () => null } });
    await expect(probeWebGpuAdapter()).resolves.toBe(false);
  });

  it('adapter request rejects -> false', async () => {
    stubNavigator({
      gpu: {
        requestAdapter: async () => {
          throw new Error('no adapter');
        },
      },
    });
    await expect(probeWebGpuAdapter()).resolves.toBe(false);
  });

  it('adapter request never settles -> false after the bounded timeout', async () => {
    stubNavigator({ gpu: { requestAdapter: () => new Promise(() => {}) } });
    await expect(probeWebGpuAdapter(20)).resolves.toBe(false);
  });
});

describe('loadCompressionRuntime fp16 gate (pre-import)', () => {
  it('fp16 with only WASM available fails not_supported before any model load', async () => {
    stubNavigator({ gpu: { requestAdapter: async () => null } });
    await expect(loadCompressionRuntime({ quantize: 'fp16' })).rejects.toBeInstanceOf(
      CompressionNotSupportedError,
    );
  });
});
