// What the library editors (universe, character, promptbook entry, quick reply)
// share: the edited record and its load state, the draft with its conflict
// handling, the footer actions, and deletion. An editor adds its fields, its
// validation and its tabs.
import { computed, ref, watch } from 'vue';
import type { DraftEcho } from '@/stores/drafts';
import { useCollectionsStore, useLibraryStore } from '@/stores';
import type { CollectionKind } from '@/stores/collections';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { errorWithReasons } from '@/shared/errors';
import { entityDisplayName, isForeignConflict } from '@/shared/entities';
import type { SurfaceContext } from '@/surfaces/types';
import { editorEntityId } from './editor-helpers';
import { useEditorDraft } from './use-editor-draft';

export interface LibraryEditorSource<T, E> {
  context: () => SurfaceContext | undefined;
  /** Draft kind, as in `draftKey(kind, id)`. */
  kind: string;
  collection: CollectionKind;
  list: () => readonly E[];
  /** The record in running text, such as `quick reply`. */
  noun: string;
  plural: string;
  toValue(entity: E): T;
  adopt(current: unknown): DraftEcho<T> | null;
  echo(entity: E): DraftEcho<T>;
  /** Saves through the library store; null leaves the reason in the store. */
  save(id: string, value: T, expectedRevision: number): Promise<E | null>;
  /** Error code when another record holds a name (or shortcut) of this draft. */
  duplicateCode?: (current: unknown, value: T) => string;
  remove(id: string, revision: number): Promise<boolean>;
  /** What else goes with the record, as a sentence for the confirmation. */
  removes?: string;
  saveDisabled: () => boolean;
}

/**
 * What a refused save throws, taken out of the store. A conflict with another
 * record is a taken name and not a newer version of this one, so nothing offers
 * to load that record into this editor.
 */
export function takeSaveError(
  library: ReturnType<typeof useLibraryStore>,
  id: string,
  fallback: string,
  duplicateCode?: (current: unknown) => string | undefined,
): { message: string; code?: string } {
  const error = library.error ?? { message: fallback, code: 'save_failed' };
  const conflict = library.conflict;
  library.clearError();
  if (!conflict || !isForeignConflict(conflict.current, id)) return error;
  return {
    message: conflict.message,
    code: duplicateCode?.(conflict.current) ?? 'duplicate_name',
  };
}

export function useLibraryEditor<T extends { name: string }, E extends { id: string; name: string; revision: number }>(
  source: LibraryEditorSource<T, E>,
) {
  const collections = useCollectionsStore();
  const library = useLibraryStore();
  const { collection, noun } = source;
  const label = noun.charAt(0).toUpperCase() + noun.slice(1);

  const entityId = computed(() => editorEntityId(source.context()));
  const entity = computed<E | null>(() => {
    const id = entityId.value;
    return id ? source.list().find((item) => item.id === id) ?? null : null;
  });
  const deleted = ref(false);

  watch(
    entityId,
    (id) => {
      deleted.value = false;
      if (id && !collections.loaded[collection] && !collections.loading[collection]) {
        void collections.ensureLoaded(collection);
      }
    },
    { immediate: true },
  );

  const draft = useEditorDraft<T, E>({
    kind: source.kind,
    entityId,
    entity,
    toValue: (item) => source.toValue(item),
    adopt: (current) => source.adopt(current),
    save: async (next, expectedRevision) => {
      const id = entityId.value;
      const updated = await source.save(id, next, expectedRevision);
      if (updated) return source.echo(updated);
      throw takeSaveError(library, id, `Failed to save ${noun}`, (current) =>
        source.duplicateCode?.(current, next),
      );
    },
  });
  const value = draft.value;

  // --- Load state ---

  const loadError = computed(
    () => collections.errors[collection]?.message ?? `Failed to load ${source.plural}.`,
  );
  const loadState = computed<'ready' | 'loading' | 'error' | 'missing'>(() => {
    if (deleted.value || !entityId.value) return 'missing';
    if (entity.value && value.value) return 'ready';
    if (collections.errors[collection]) return 'error';
    if (collections.loading[collection] || !collections.loaded[collection]) return 'loading';
    return entity.value ? 'loading' : 'missing';
  });
  const missingText = computed(() =>
    deleted.value
      ? `${label} was deleted.`
      : `${label} "${entityId.value || 'unknown'}" was not found.`,
  );

  function retryLoad(): void {
    if (deleted.value) return;
    collections.clearError(collection);
    void collections.refresh(collection);
  }

  const entityLabel = computed(
    () =>
      value.value?.name.trim() ||
      (entity.value ? entityDisplayName(entity.value) : '') ||
      entityId.value,
  );

  // --- Draft and footer ---

  /** The save was refused over one field, which shows the reason itself. */
  const fieldDraftError = computed(() => {
    const code = draft.error.value?.code;
    return code === 'duplicate_name' || code === 'duplicate_shortcut' ? draft.error.value : null;
  });
  const genericError = computed(() =>
    draft.error.value && !fieldDraftError.value ? errorWithReasons(draft.error.value) : '',
  );

  const conflictMessage = computed(() => {
    const conflict = draft.conflict.value;
    return conflict ? { message: conflict.message, current: conflict.current } : null;
  });

  function updateDraft(mutator: (prev: T) => T): void {
    draft.clearError();
    draft.update(mutator);
  }

  async function handleSave(): Promise<void> {
    if (!source.saveDisabled()) await draft.save();
  }

  async function handleReload(): Promise<void> {
    if (!draft.saving.value) await draft.reload();
  }

  async function handleOverwrite(): Promise<void> {
    if (!draft.saving.value) await draft.overwrite();
  }

  async function handleCancel(): Promise<void> {
    await draft.cancel();
  }

  /** The record went back to its source: the draft follows it, edits and all. */
  function handleSourceReset(): void {
    draft.close({ discard: true });
    draft.ensureOpen();
  }

  // --- Delete ---

  const deleteMessage = computed(() =>
    [`Delete ${noun} "${entityLabel.value}"?`, source.removes, 'This cannot be undone.']
      .filter(Boolean)
      .join(' '),
  );
  const failedDelete = `Failed to delete ${noun}`;
  const deletion = useConfirmDelete<void>({
    doneMessage: `${label} deleted`,
    fallbackMessage: failedDelete,
    revision: () => draft.revision.value,
    precondition: () => (entityId.value ? '' : 'Select a saved record before deleting.'),
    run: async (_payload, revision) => {
      const id = entityId.value;
      if (!id) return false;
      if (await source.remove(id, revision)) return true;
      return { ok: false, error: library.error ?? library.conflict ?? failedDelete };
    },
    onSuccess: () => {
      deleted.value = true;
      draft.close({ discard: true });
    },
  });

  return {
    entityId,
    entity,
    deleted,
    draft,
    value,
    loadError,
    loadState,
    missingText,
    retryLoad,
    entityLabel,
    conflictMessage,
    fieldDraftError,
    genericError,
    updateDraft,
    handleSave,
    handleReload,
    handleOverwrite,
    handleCancel,
    handleSourceReset,
    deleteMessage,
    deleteOpen: deletion.open,
    deleting: deletion.busy,
    deleteError: deletion.error,
    deleteDisabled: deletion.confirmDisabled,
    deleteDisabledReason: deletion.disabledReason,
    requestDelete: () => { deletion.request(); },
    cancelDelete: deletion.cancel,
    onDeleteOpen: deletion.onOpen,
    confirmDelete: deletion.confirm,
  };
}
