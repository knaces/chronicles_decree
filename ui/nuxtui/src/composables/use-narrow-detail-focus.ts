// Narrow master-detail focus lifecycle. A surface with a single-pane narrow
// layout (list inert + aria-hidden while detail covers it) captures the
// activated row/Create opener, moves focus to the detail root (tabindex=-1)
// only for a user-activated list->detail transition, and returns focus to the
// opener (or a row/Create fallback when the opener disconnected) on close.
// Wide layout, programmatic/pre-selected detail mounts, and unmount are
// no-ops; each surface instance owns its own frame + generation token so
// nested details (e.g. Lorebook-in-Library) restore only their own layer.
import { getCurrentScope, nextTick, onScopeDispose, ref, watch } from 'vue';
import type { Ref } from 'vue';

/** Breakpoint-aligned narrow media query (Tailwind `md` = 768px). */
export const NARROW_DETAIL_MEDIA_QUERY = '(max-width: 767px)';

export type NarrowDetailElementSource =
  | HTMLElement
  | null
  | Ref<HTMLElement | null>
  | (() => HTMLElement | null);

export interface NarrowDetailFallbackContext {
  /** Opener captured at activation (may be disconnected). */
  opener: HTMLElement | null;
  /** Root used to resolve selector/callback fallbacks. */
  scope: ParentNode | null;
}

export interface NarrowDetailFocusOptions {
  /** Narrow single-pane layout predicate (caller owns `useContainerWidth`/prop). */
  narrow: () => boolean;
  /** Detail open predicate (selection/entry present). */
  open: () => boolean;
  /** Detail root element, ref, or getter; receives `tabindex=-1` before focus. */
  detail: NarrowDetailElementSource;
  /** Root scope for fallback/active-element lookup; defaults to `document`. */
  scope?: () => ParentNode | null;
  /**
   * Fallback target when the opener is disconnected: a selector queried
   * within the scope, or a callback returning the row/Create element.
   */
  fallback?: string | ((context: NarrowDetailFallbackContext) => HTMLElement | null);
}

export interface NarrowDetailFocusController {
  /**
   * Capture the user-activated opener (explicit element or the current
   * non-body activeElement within scope) before selection opens the detail.
   * Returns a nonzero activation token only when narrow; wide is a no-op.
   */
  activate(opener?: HTMLElement | null): number;
  /** Drop a pending activation when a guarded navigation/selection is cancelled. */
  cancelPending(): void;
  /** Active user-activated frame token (0 when no frame is owned). */
  readonly activeToken: Readonly<Ref<number>>;
  /** Stop watchers and suppress pending focus/restore (also runs on scope dispose). */
  dispose(): void;
}

export function isHTMLElement(value: unknown): value is HTMLElement {
  return typeof HTMLElement !== 'undefined' && value instanceof HTMLElement;
}

function normalizeElement(value: HTMLElement | null | undefined): HTMLElement | null {
  return isHTMLElement(value) ? value : null;
}

function resolveElement(source: NarrowDetailElementSource): HTMLElement | null {
  if (source === null || source === undefined) return null;
  if (isHTMLElement(source)) return source;
  if (typeof source === 'function') return normalizeElement(source());
  return normalizeElement((source as Ref<HTMLElement | null>).value);
}

function resolveScope(scope: (() => ParentNode | null) | undefined): ParentNode | null {
  if (scope) return scope();
  return typeof document !== 'undefined' ? document : null;
}

function isConnectedElement(element: HTMLElement | null | undefined): element is HTMLElement {
  return isHTMLElement(element) && element.isConnected;
}

/**
 * Find the first connected element in `scope` matching `selector` and every
 * attribute pair. Avoids interpolating ids into CSS selectors.
 */
export function findElementByAttributes(
  scope: ParentNode | null | undefined,
  selector: string,
  attributes: Record<string, string> = {},
): HTMLElement | null {
  if (!scope || typeof scope.querySelectorAll !== 'function') return null;
  const pairs = Object.entries(attributes);
  for (const candidate of scope.querySelectorAll<HTMLElement>(selector)) {
    if (!isConnectedElement(candidate)) continue;
    if (pairs.every(([name, value]) => candidate.getAttribute(name) === value)) {
      return candidate;
    }
  }
  return null;
}

export function useNarrowDetailFocus(
  options: NarrowDetailFocusOptions,
): NarrowDetailFocusController {
  const activeToken = ref(0);
  let generation = 0;
  let pendingToken = 0;
  let pendingOpener: HTMLElement | null = null;
  let frameToken = 0;
  let frameOpener: HTMLElement | null = null;
  let disposed = false;

  function captureActiveElement(): HTMLElement | null {
    if (typeof document === 'undefined') return null;
    const active = document.activeElement;
    if (!isHTMLElement(active)) return null;
    if (active === document.body || active === document.documentElement) return null;
    const scope = resolveScope(options.scope);
    if (scope && typeof scope.contains === 'function' && !scope.contains(active)) return null;
    return active;
  }

  function ensureDetailFocus(token: number): boolean {
    if (disposed || token !== frameToken) return false;
    if (!options.narrow() || !options.open()) return false;
    const detail = resolveElement(options.detail);
    if (!isConnectedElement(detail)) return false;
    if (!detail.hasAttribute('tabindex')) detail.setAttribute('tabindex', '-1');
    detail.focus();
    return true;
  }

  function scheduleDetailFocus(token: number): void {
    if (ensureDetailFocus(token)) return;
    void nextTick(() => {
      ensureDetailFocus(token);
    });
  }

  function resolveFallback(context: NarrowDetailFallbackContext): HTMLElement | null {
    const fallback = options.fallback;
    if (!fallback) return null;
    if (typeof fallback === 'string') {
      const scope = context.scope;
      if (!scope || typeof scope.querySelector !== 'function') return null;
      return normalizeElement(scope.querySelector<HTMLElement>(fallback));
    }
    return normalizeElement(fallback(context));
  }

  function restoreFocus(token: number, opener: HTMLElement | null): void {
    if (disposed || token === 0) return;
    const scope = resolveScope(options.scope);
    const target = isConnectedElement(opener) ? opener : resolveFallback({ opener, scope });
    if (!isConnectedElement(target)) return;
    target.focus();
  }

  const stopWatch = watch(
    () => options.open(),
    (isOpen, wasOpen) => {
      if (disposed) return;
      if (isOpen && !wasOpen) {
        if (pendingToken === 0) return;
        const token = pendingToken;
        const opener = pendingOpener;
        pendingToken = 0;
        pendingOpener = null;
        if (!options.narrow()) return;
        frameToken = token;
        frameOpener = opener;
        activeToken.value = token;
        scheduleDetailFocus(token);
        return;
      }
      if (!isOpen && wasOpen) {
        pendingToken = 0;
        pendingOpener = null;
        if (frameToken === 0) return;
        const token = frameToken;
        const opener = frameOpener;
        frameToken = 0;
        frameOpener = null;
        activeToken.value = 0;
        if (options.narrow()) restoreFocus(token, opener);
      }
    },
    { flush: 'post' },
  );

  function activate(triggerEl?: HTMLElement | null): number {
    if (disposed || !options.narrow()) return 0;
    const token = ++generation;
    const opener = normalizeElement(triggerEl) ?? captureActiveElement();
    pendingToken = token;
    pendingOpener = opener;
    if (options.open()) {
      pendingToken = 0;
      pendingOpener = null;
      frameToken = token;
      frameOpener = opener;
      activeToken.value = token;
      scheduleDetailFocus(token);
    }
    return token;
  }

  function cancelPending(): void {
    if (pendingToken === 0) return;
    pendingToken = 0;
    pendingOpener = null;
    generation += 1;
  }

  function dispose(): void {
    if (disposed) return;
    disposed = true;
    generation += 1;
    pendingToken = 0;
    pendingOpener = null;
    frameToken = 0;
    frameOpener = null;
    activeToken.value = 0;
    stopWatch();
  }

  if (getCurrentScope()) onScopeDispose(dispose);

  return { activate, cancelPending, activeToken, dispose };
}
