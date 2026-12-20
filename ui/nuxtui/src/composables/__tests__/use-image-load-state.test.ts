import { describe, expect, it } from 'vitest';
import { effectScope, nextTick, ref } from 'vue';
import { useImageLoadState } from '../use-image-load-state';

describe('useImageLoadState', () => {
  it('derives retry URLs, tracks load/error, and resets on id/status/chat key change', async () => {
    const scope = effectScope();
    const imageId = ref('i1');
    const status = ref('ready');
    const chatId = ref<string | null>('c1');
    const baseUrl = ref<string | null>('/chats/c1/images/i1/bytes');
    const state = scope.run(() =>
      useImageLoadState({ imageId, status, chatId, baseUrl }),
    )!;

    expect(state.key.value).toBe('i1:ready:c1');
    expect(state.src.value).toBe('/chats/c1/images/i1/bytes');
    expect(state.loaded.value).toBe(false);
    expect(state.failed.value).toBe(false);

    state.onLoad();
    expect(state.loaded.value).toBe(true);
    expect(state.failed.value).toBe(false);

    state.retry();
    expect(state.retryNonce.value).toBe(1);
    expect(state.src.value).toBe('/chats/c1/images/i1/bytes?retry=1');
    expect(state.loaded.value).toBe(false);
    expect(state.failed.value).toBe(false);

    state.onError();
    expect(state.failed.value).toBe(true);
    expect(state.loaded.value).toBe(false);

    // Status change resets retry/loaded/failed for the same image id.
    status.value = 'generating';
    await nextTick();
    expect(state.key.value).toBe('i1:generating:c1');
    expect(state.retryNonce.value).toBe(0);
    expect(state.failed.value).toBe(false);
    expect(state.loaded.value).toBe(false);

    state.retry();
    state.onError();
    // Chat id change resets state; null chat id keeps a stable empty key segment.
    chatId.value = 'c2';
    await nextTick();
    expect(state.key.value).toBe('i1:generating:c2');
    expect(state.retryNonce.value).toBe(0);
    expect(state.failed.value).toBe(false);

    chatId.value = null;
    await nextTick();
    expect(state.key.value).toBe('i1:generating:');

    // Image id change also resets and updates the base URL.
    status.value = 'ready';
    imageId.value = 'i2';
    baseUrl.value = '/chats/c2/images/i2/bytes';
    await nextTick();
    expect(state.key.value).toBe('i2:ready:');
    expect(state.retryNonce.value).toBe(0);
    expect(state.src.value).toBe('/chats/c2/images/i2/bytes');
    state.onLoad();
    expect(state.loaded.value).toBe(true);

    scope.stop();
  });

  it('preserves retry nonce across onLoad/onError transitions', () => {
    const state = useImageLoadState({
      imageId: 'i1',
      status: 'ready',
      chatId: 'c1',
      baseUrl: '/chats/c1/images/i1/bytes',
    });
    state.retry();
    state.onError();
    expect(state.retryNonce.value).toBe(1);
    state.onLoad();
    expect(state.retryNonce.value).toBe(1);
    expect(state.src.value).toBe('/chats/c1/images/i1/bytes?retry=1');
    expect(state.loaded.value).toBe(true);
    expect(state.failed.value).toBe(false);
  });
});
