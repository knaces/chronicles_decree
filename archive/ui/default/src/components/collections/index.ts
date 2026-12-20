/**
 * Reusable library/collections UI kit (import path: `@/components/collections`).
 *
 * `CollectionWorkspace.vue` (props/slots)
 * ---------------------------------------
 * Drives list/detail editing for one collections-store `kind` (or derived
 * `items`). It owns one workspace header (title/count/search/sort/actions),
 * the single primary New action, filter chips, fixed-height rows with title +
 * one meta line + <=2 badges + kebab menu, windowed virtualization above 50
 * rows, opt-in bulk selection with hidden-selected notes, loading/error/
 * empty/filter-empty states, and row/create switch guards (Save/Discard/Stay
 * + unload guard); empty/no-selection text never duplicates the toolbar New.
 *
 * Props:
 *   kind: CollectionKind                     store kind (required)
 *   title: string                            list heading (required)
 *   singular?: string                        noun for "New <singular>"
 *   items?: CollectionEntity[] | null        override list (default store filtered)
 *   totalCount?: number | null               override total count
 *   loading?: boolean | null                 override loading
 *   error?: UiError | null                   override error
 *   searchPlaceholder?: string
 *   filterChips?: FilterChipDef[]            [{ key, label, options: [{label,value}] }]
 *   sortOptions?: SortOptionDef[]            [{ label, key, dir: 'asc'|'desc' }]
 *   rowMeta?: (entity) => string             one meta line per row
 *   rowBadges?: (entity) => RowBadge[]       max 2 shown ({ label, severity? })
 *   rowMenu?: (entity) => RowMenuItem[]      extra kebab items ({ label, command, disabled?, separator? })
 *   bulkActions?: BulkActionDef[]            opt-in: [{ id, label, severity?, confirm?(count) }]
 *   createInitial?: () => Record<string, unknown>
 *   canCreate?: boolean                      default true
 *   emptyTitle?: string  emptyText?: string  searchEmptyText?: string
 *   createLabel?: string
 *   deleteNote?: (entity) => string          confirm copy naming content/blast radius
 *
 * Slots:
 *   toolbar                  extra header actions (left of Add)
 *   editor { draft, selectedId }  detail pane; render CollectionEditorShell here
 *   empty                    replaces the empty/filter-empty block
 *
 * Related components:
 *   CollectionEditorShell.vue   header title/badges, optional section rail,
 *                               body slot, footer save status + secondary
 *                               commands + delete, Cancel(dirty)/Save(clean,
 *                               Ctrl/Cmd+S), validation summary + focus first
 *                               invalid, conflict Reload/Overwrite, error retry
 *                               + copyable request id, section/tab rail.
 *   JsonFormEditor.vue          segmented Form/JSON whole-entity editor slot.
 *   JsonFieldEditor.vue         JSON text editor for one object/array field.
 *   BundleImportExportDialog.vue  server bundle/archive export + import (mode,
 *                               tally/unresolved) and shipped template import.
 *   SillyTavernImportDialog.vue  SillyTavern card/world-info upload, preview
 *                               review (warnings/existing actions), mode +
 *                               lorebook target, and atomic import result.
 *   ExportResultDialog.vue      read-only JSON result with copy/download.
 *   EntityGallery.vue           universe/character gallery via media store.
 *   EmbeddedLoreList.vue        embedded `{key, position, spec}` lore entries.
 *   CharacterEntryFields.vue    character.Entry description/notes block editor.
 *   DirtyGuardDialog.vue        Save/Discard/Stay + multi-dirty sheet.
 *   useCollectionGuard.ts       guard state + beforeunload for dirty drafts.
 *   collection-helpers.ts       pure helpers (JSON sync, draft status,
 *                               validation/focus, selection, windowing, tally).
 */

export { default as CollectionWorkspace } from './CollectionWorkspace.vue';
export { default as CollectionEditorShell } from './CollectionEditorShell.vue';
export { default as CanonicalNameFields } from './CanonicalNameFields.vue';
export { default as JsonFormEditor } from './JsonFormEditor.vue';
export { default as JsonFieldEditor } from './JsonFieldEditor.vue';
export { default as BundleImportExportDialog } from './BundleImportExportDialog.vue';
export { default as SillyTavernImportDialog } from './SillyTavernImportDialog.vue';
export { default as ExportResultDialog } from './ExportResultDialog.vue';
export { default as EntityGallery } from './EntityGallery.vue';
export { default as EmbeddedLoreList } from './EmbeddedLoreList.vue';
export { default as CharacterEntryFields } from './CharacterEntryFields.vue';
export { default as DirtyGuardDialog } from './DirtyGuardDialog.vue';
export { useCollectionGuard } from './useCollectionGuard';
export type { CollectionGuardApi } from './useCollectionGuard';
export * from './collection-helpers';
