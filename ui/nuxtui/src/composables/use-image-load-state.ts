import { computed, ref, toValue, watch } from 'vue';
import type { ComputedRef, MaybeRefOrGetter, Ref } from 'vue';
import { imageUrlWithRetry } from '@/components/media/media-helpers';

// Shared image byte load-state owner for tiles and lightbox viewers. The
// reset key is id + status + chat id: switching image/chat/status or retrying
// resets loaded/failed and bumps the `?retry=N` nonce so both components share
// one reset/retry contract instead of drifting local watchers.

export interface ImageLoadStateOptions {
  imageId: MaybeRefOrGetter<string>;
  status: MaybeRefOrGetter<string>;
  chatId: MaybeRefOrGetter<string | null | undefined>;
  baseUrl: MaybeRefOrGetter<string | null | undefined>;
}

export interface ImageLoadState {
  readonly retryNonce: Ref<number>;
  readonly loaded: Ref<boolean>;
  readonly failed: Ref<boolean>;
  readonly src: ComputedRef<string>;
  key: ComputedRef<string>;
  onLoad(): void;
  onError(): void;
  retry(): void;
  reset(): void;
}

export function useImageLoadState(options: ImageLoadStateOptions): ImageLoadState {
  const retryNonce = ref(0);
  const loaded = ref(false);
  const failed = ref(false);

  const key = computed(
    () =>
      `${toValue(options.imageId)}:${toValue(options.status)}:${toValue(options.chatId) ?? ''}`,
  );
  const src = computed<string>(() =>
    imageUrlWithRetry(toValue(options.baseUrl) ?? '', retryNonce.value),
  );

  function reset(): void {
    retryNonce.value = 0;
    loaded.value = false;
    failed.value = false;
  }

  watch(key, reset);

  function onLoad(): void {
    loaded.value = true;
    failed.value = false;
  }

  function onError(): void {
    loaded.value = false;
    failed.value = true;
  }

  function retry(): void {
    failed.value = false;
    loaded.value = false;
    retryNonce.value += 1;
  }

  return { retryNonce, loaded, failed, src, key, onLoad, onError, retry, reset };
}
