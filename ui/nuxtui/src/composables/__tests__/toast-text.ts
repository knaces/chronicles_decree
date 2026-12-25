import { useToast } from '@nuxt/ui/composables/useToast';

/** Everything the app is telling the user in toasts right now, for assertions. */
export function toastText(): string {
  return useToast()
    .toasts.value.map((toast) => [toast.title, toast.description].filter(Boolean).join(': '))
    .join('\n');
}
