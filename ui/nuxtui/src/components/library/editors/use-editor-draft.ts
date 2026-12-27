// Thin library-editor adapter over the shared draft binding: maps the
// entity-id/entity source into the shared target-aware binding and exposes the
// editor binding contract (including the built-in cancel leave guard).

import { computed } from 'vue';
import type { ComputedRef } from 'vue';
import { useDraftBinding } from '@/composables/use-draft-binding';
import type { DraftBinding, DraftBindingTarget } from '@/composables/use-draft-binding';
import type { DraftEcho } from '@/stores';

export interface EditorDraftSource<T, E extends { revision: number }> {
  kind: string;
  entityId: ComputedRef<string>;
  entity: ComputedRef<E | null>;
  toValue(entity: E): T;
  adopt(current: unknown): DraftEcho<T> | null;
  save(value: T, expectedRevision: number): Promise<DraftEcho<T>>;
  load?: () => Promise<DraftEcho<T>>;
}

export type EditorDraftBinding<T> = DraftBinding<T>;

export function useEditorDraft<T, E extends { revision: number }>(
  source: EditorDraftSource<T, E>,
): EditorDraftBinding<T> {
  const target = computed<DraftBindingTarget | null>(() => ({
    draftId: source.entityId.value,
    entityId: source.entityId.value,
    creating: false,
  }));
  return useDraftBinding<T, E>({
    kind: source.kind,
    target,
    entity: source.entity,
    toValue: (entity) => source.toValue(entity),
    adopt: (current) => source.adopt(current),
    save: (value, expectedRevision) => source.save(value, expectedRevision),
    ...(source.load ? { load: () => source.load!() } : {}),
  });
}
