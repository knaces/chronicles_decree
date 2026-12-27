import { mount } from '@vue/test-utils';
import type { VNode } from 'vue';
import { useToast } from '@nuxt/ui/composables/useToast';

const read = (part: unknown): unknown => (typeof part === 'function' ? mount(part as () => VNode).text() : part);

/** Everything the app is telling the user in toasts right now, for assertions. */
export function toastText(): string {
  return useToast()
    .toasts.value.map((toast) => [toast.title, read(toast.description)].filter(Boolean).join(': '))
    .join('\n');
}
