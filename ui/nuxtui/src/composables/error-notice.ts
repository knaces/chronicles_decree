// The one notice for everything that failed in this window. It stays until it
// is closed; further errors join it instead of piling up, the same one again
// only counts. Closing it closes them all.
import { h, ref, type VNode } from 'vue';
import type { useToast } from '@nuxt/ui/composables/useToast';
import ScrollPane from '@/components/container/ScrollPane.vue';
import { icons } from '@/design/icons';

type Toasts = ReturnType<typeof useToast>;

/** Something to do about an error, offered while it is the only one. */
export interface ErrorAction {
  label: string;
  icon?: string;
  run: () => void;
}

interface ReportedError {
  title: string;
  detail: string;
  count: number;
  action?: ErrorAction;
}

/** Newest first. */
const errors = ref<ReportedError[]>([]);
const expanded = ref(false);
// Each notice has an id of its own: Nuxt UI drops a closed toast a moment
// later, and with it a new one of the same id.
let noticeId = '';
let notices = 0;

function forget(): void {
  noticeId = '';
  errors.value = [];
  expanded.value = false;
}

const text = (error: ReportedError): string => (error.count > 1 ? `${error.title} (${error.count} times)` : error.title);

function line(error: ReportedError): VNode {
  return h('li', { key: `${error.title}\n${error.detail}` }, [
    h('span', { class: 'text-default' }, text(error)),
    error.detail ? h('span', { class: 'block text-xs' }, error.detail) : null,
  ]);
}

/** The newest error, or all of them. */
function body(): VNode {
  const shown = expanded.value ? errors.value : errors.value.slice(0, 1);
  return h(ScrollPane, { class: 'max-h-60' }, () =>
    h('ul', { 'data-error-list': '', class: 'm-0 flex list-none flex-col gap-2 p-0 break-words select-text' }, shown.map(line)),
  );
}

function show(toast: Toasts): void {
  const id = (noticeId ||= `errors:${(notices += 1)}`);
  const [newest] = errors.value;
  if (!newest) return;
  const several = errors.value.length > 1;
  toast.add({
    id,
    title: several ? `${errors.value.reduce((sum, error) => sum + error.count, 0)} errors` : text(newest),
    description: several ? body : newest.detail || undefined,
    color: 'error',
    icon: icons.alertCircle,
    duration: 0, // Nuxt UI keeps a toast of 0 until it is closed.
    actions: several
      ? [
          {
            label: expanded.value ? 'Show the newest' : 'Show all',
            color: 'neutral',
            variant: 'outline',
            closeOnClick: false,
            onClick: () => {
              expanded.value = !expanded.value;
              show(toast);
            },
          },
        ]
      : newest.action
        ? [{ label: newest.action.label, icon: newest.action.icon, color: 'neutral', variant: 'outline', onClick: newest.action.run }]
        : [],
    'onUpdate:open': (open: boolean) => {
      if (!open && id === noticeId) forget();
    },
  });
}

/** Adds an error to the notice. The result takes it out again. */
export function reportError(toast: Toasts, title: string, detail = '', action?: ErrorAction): () => void {
  const known = errors.value.find((error) => error.title === title && error.detail === detail);
  const entry: ReportedError = { title, detail, count: (known?.count ?? 0) + 1, action };
  errors.value = [entry, ...errors.value.filter((error) => error !== known)];
  show(toast);
  return () => {
    const left = errors.value.filter((error) => error.title !== title || error.detail !== detail);
    if (left.length === errors.value.length) return;
    errors.value = left;
    if (left.length > 0) {
      show(toast);
      return;
    }
    const id = noticeId;
    forget();
    toast.remove(id);
  };
}

/** For tests: starts without anything reported. */
export const resetErrorNotice = forget;
