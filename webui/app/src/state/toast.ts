// Tiny app-wide toast queue (success/error/info) consumed by toast-host.

export type ToastKind = "success" | "error" | "info";

export interface ToastItem {
  id: number;
  message: string;
  kind: ToastKind;
}

const items: ToastItem[] = [];
const listeners = new Set<(items: ToastItem[]) => void>();
let seq = 0;
const timers = new Map<number, ReturnType<typeof setTimeout>>();
const MAX_TOASTS = 4;

function emit(): void {
  const snapshot = items.slice();
  for (const listener of listeners) listener(snapshot);
}

export function dismissToast(id: number): void {
  const index = items.findIndex((t) => t.id === id);
  if (index >= 0) items.splice(index, 1);
  const timer = timers.get(id);
  if (timer) {
    clearTimeout(timer);
    timers.delete(id);
  }
  emit();
}

/** Shows a toast (bottom-right) and returns its id. */
export function toast(message: string, kind: ToastKind = "info", duration = 3500): number {
  const text = message.trim();
  if (!text) return -1;
  const id = ++seq;
  items.push({ id, message: text, kind });
  while (items.length > MAX_TOASTS) {
    const dropped = items.shift();
    if (dropped) {
      const timer = timers.get(dropped.id);
      if (timer) clearTimeout(timer);
      timers.delete(dropped.id);
    }
  }
  const timer = setTimeout(() => dismissToast(id), Math.max(800, duration));
  timers.set(id, timer);
  emit();
  return id;
}

export function subscribeToasts(listener: (items: ToastItem[]) => void): () => void {
  listeners.add(listener);
  listener(items.slice());
  return () => listeners.delete(listener);
}

export function currentToasts(): ToastItem[] {
  return items.slice();
}
