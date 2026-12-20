// Pure per-surface / per-editor view-state helpers over the UI-state store
// readers/writers (ui.surfaces / ui.editor). View state is UI-only persisted
// data keyed by surface id + context scope; malformed/absent rows fall back to
// the supplied defaults without creating rows on read.

export type ViewStateKind = 'surface' | 'editor';

export interface ViewStateStoreLike {
  getSurfaceState<T>(
    surfaceId: string,
    contextScope?: string,
    defaultValue?: T,
  ): T | undefined;
  getEditorState<T>(
    surfaceId: string,
    contextScope?: string,
    defaultValue?: T,
  ): T | undefined;
  setSurfaceState(surfaceId: string, contextScope: string, value: unknown): Promise<boolean>;
  recordEditorState(surfaceId: string, value: unknown, contextScope?: string): Promise<boolean>;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Merge a persisted view-state value over defaults (objects merge shallowly). */
export function mergeViewState<T>(stored: unknown, defaults: T): T {
  if (stored === undefined || stored === null) return defaults;
  if (isPlainRecord(stored) && isPlainRecord(defaults)) {
    return { ...defaults, ...stored } as T;
  }
  if (typeof stored === typeof defaults) return stored as T;
  return defaults;
}

/** Read persisted view state for a surface/editor, merged over defaults. */
export function readViewState<T>(
  store: ViewStateStoreLike,
  kind: ViewStateKind,
  surfaceId: string,
  contextScope: string,
  defaults: T,
): T {
  const stored =
    kind === 'editor'
      ? store.getEditorState<unknown>(surfaceId, contextScope)
      : store.getSurfaceState<unknown>(surfaceId, contextScope);
  return mergeViewState(stored, defaults);
}

/** Persist view state for a surface/editor in its context scope. */
export function writeViewState(
  store: ViewStateStoreLike,
  kind: ViewStateKind,
  surfaceId: string,
  contextScope: string,
  value: unknown,
): Promise<boolean> {
  return kind === 'editor'
    ? store.recordEditorState(surfaceId, value, contextScope)
    : store.setSurfaceState(surfaceId, contextScope, value);
}

/** Pick a persisted tab value only when it is one of the valid tab ids. */
export function persistedTab<T extends string>(
  stored: unknown,
  valid: readonly T[],
  fallback: T,
): T {
  if (typeof stored === 'string' && (valid as readonly string[]).includes(stored)) {
    return stored as T;
  }
  return fallback;
}

/** Pick a persisted selection only when still present in the current item set. */
export function persistedSelection(
  stored: unknown,
  validIds: readonly string[],
  fallback: string | null = null,
): string | null {
  if (typeof stored === 'string' && stored.length > 0 && validIds.includes(stored)) return stored;
  return fallback;
}
