// The fade of `ScrollPane` for a scrolling element a Nuxt UI component owns,
// such as the body of a dialog: text fades out at an edge it goes on past.
import { watchEffect } from 'vue';
import type { Ref } from 'vue';
import { useMutationObserver } from '@vueuse/core';
import { useScrollShadow } from '@nuxt/ui/composables/useScrollShadow';

export function useScrollFade(element: Readonly<Ref<HTMLElement | null>>): void {
  const { style } = useScrollShadow(element);
  // It looks again on scroll and on its own size, not when the content grows.
  useMutationObserver(element, () => element.value?.dispatchEvent(new Event('scroll')), {
    childList: true,
    subtree: true,
    characterData: true,
  });
  watchEffect(() => {
    if (element.value) element.value.style.maskImage = style.value?.maskImage ?? '';
  });
}
