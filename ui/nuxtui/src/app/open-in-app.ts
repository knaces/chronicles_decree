// Go somewhere in the app from any window. A surface in its own window never
// leaves its place: the window that opened it goes there and comes to the front.
import { onBeforeUnmount, onMounted } from 'vue';
import { useRouter } from 'vue-router';
import type { RouteLocationRaw } from 'vue-router';
import { useToast } from '@nuxt/ui/composables/useToast';

interface OpenInAppMessage {
  kind: 'open-in-app';
  path: string;
}

function isOpenInApp(data: unknown): data is OpenInAppMessage {
  if (!data || typeof data !== 'object') return false;
  const { kind, path } = data as { kind?: unknown; path?: unknown };
  return kind === 'open-in-app' && typeof path === 'string' && /^\/(?!\/)/.test(path);
}

export function useOpenInApp(): (to: RouteLocationRaw) => Promise<void> {
  const router = useRouter();
  const toast = useToast();
  return async (to) => {
    if (router.currentRoute.value.name !== 'popout') {
      await router.push(to);
      return;
    }
    const app = window.opener as Window | null;
    if (!app || app.closed) {
      if (window.open(router.resolve(to).href, '_blank')) return;
      toast.add({
        title: 'The window this one belongs to is closed',
        description: 'Open the app again to go there.',
        color: 'warning',
      });
      return;
    }
    const message: OpenInAppMessage = { kind: 'open-in-app', path: router.resolve(to).fullPath };
    app.postMessage(message, window.location.origin);
    app.focus();
  };
}

/** Installed once at the app root of every window. */
export function useOpenInAppHandler(): void {
  const openInApp = useOpenInApp();
  function onMessage(event: MessageEvent): void {
    if (event.origin !== window.location.origin || !isOpenInApp(event.data)) return;
    void openInApp(event.data.path).catch(() => undefined);
  }
  onMounted(() => window.addEventListener('message', onMessage));
  onBeforeUnmount(() => window.removeEventListener('message', onMessage));
}
