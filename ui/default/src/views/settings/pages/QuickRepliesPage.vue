<script setup lang="ts">
import { computed, onMounted, ref } from 'vue';
import { Fieldset, InputText, Message, Textarea } from 'openvue';
import { useCollectionsStore } from '@/stores';
import type { CollectionDraft, CollectionEntity, UiError } from '@/stores';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';
import { CollectionEditorShell, CollectionWorkspace } from '@/components/collections';
import type { EditorCommandDef, RowBadge, ValidationIssue } from '@/components/collections';
import { fieldDomId } from '@/components/collections/collection-helpers';
import {
  RESERVED_SHORTCUTS,
  normalizeShortcut,
  validateQuickReplyShortcut,
} from '@/components/settings/settings-helpers';

// Quick replies page (Data): CollectionWorkspace + CollectionEditorShell for
// quickReplies with shortcut normalization, reserved-command rejection,
// reorder controls, per-item bulk delete (opt-in), and the send/insert
// semantics note (no quick-reply bundle import/export route).

const collections = useCollectionsStore();

const ws = computed(() => collections.workspace('quickReplies'));
const draft = computed<CollectionDraft | null>(() => ws.value.draft);
const value = computed<Record<string, unknown>>(() => draft.value?.value ?? {});
const commandBusy = ref(false);
const commandError = ref<UiError | null>(null);
const saveNote = ref<string | null>(null);

function setField(path: string, next: unknown): void {
  collections.setField('quickReplies', path, next);
}

const shortcutValidation = computed(() => validateQuickReplyShortcut(String(value.value.shortcut ?? '')));
const issues = computed<ValidationIssue[]>(() => {
  const list: ValidationIssue[] = [];
  if (String(value.value.name ?? '').trim().length === 0) {
    list.push({ path: 'name', message: 'Name is required' });
  }
  if (shortcutValidation.value.error) {
    list.push({ path: 'shortcut', message: shortcutValidation.value.error });
  }
  if (String(value.value.text ?? '').trim().length === 0) {
    list.push({ path: 'text', message: 'Text is required' });
  }
  return list;
});

const editableName = computed(() => {
  const display = String(value.value.display_name ?? '').trim();
  if (display.length > 0) return display;
  return String(value.value.name ?? '');
});

function setName(next: string | undefined): void {
  const text = next ?? '';
  setField('name', text);
  setField('display_name', text);
}

const title = computed(() => {
  if (!draft.value) return 'Quick reply';
  if (!draft.value.entityId) return 'New quick reply';
  const name = String(value.value.display_name ?? value.value.name ?? '').trim();
  const shortcut = String(value.value.shortcut ?? '').trim();
  if (name.length > 0) return name;
  if (shortcut.length > 0) return shortcut;
  return 'Untitled quick reply';
});

const badges = computed<RowBadge[]>(() => {
  const list: RowBadge[] = [];
  const shortcut = String(value.value.shortcut ?? '').trim();
  if (shortcut.length > 0) list.push({ label: shortcut, severity: 'info' });
  const category = String(value.value.category ?? '').trim();
  if (category.length > 0) list.push({ label: category, severity: 'secondary' });
  return list;
});

const cleanPersisted = computed(
  () =>
    Boolean(draft.value?.entityId) &&
    !draft.value?.dirty &&
    !draft.value?.saving &&
    !commandBusy.value,
);
const cleanReason = computed(() => {
  if (!draft.value?.entityId) return 'Save the quick reply before moving it';
  if (draft.value?.dirty) return 'Save or discard edits before moving it';
  return undefined;
});

const orderedItems = computed(() =>
  [...collections.listFor('quickReplies')].sort((a, b) => {
    const ao = typeof a.order === 'number' ? a.order : 0;
    const bo = typeof b.order === 'number' ? b.order : 0;
    if (ao !== bo) return ao - bo;
    return String(a.name ?? '').localeCompare(String(b.name ?? ''));
  }),
);
const currentIndex = computed(() => {
  const id = draft.value?.entityId;
  if (!id) return -1;
  return orderedItems.value.findIndex((entity) => entity.id === id);
});
const canMoveUp = computed(() => cleanPersisted.value && currentIndex.value > 0);
const canMoveDown = computed(
  () => cleanPersisted.value && currentIndex.value >= 0 && currentIndex.value < orderedItems.value.length - 1,
);

async function moveItem(dir: -1 | 1): Promise<void> {
  if (!cleanPersisted.value || commandBusy.value) return;
  const index = currentIndex.value;
  const target = index + dir;
  const list = orderedItems.value;
  if (index < 0 || target < 0 || target >= list.length) return;
  const ids = list.map((entity) => entity.id);
  const currentId = ids[index] as string;
  const swapped = ids[target] as string;
  ids[index] = swapped;
  ids[target] = currentId;
  commandBusy.value = true;
  commandError.value = null;
  saveNote.value = null;
  try {
    const updated = await collections.reorderQuickReplies(ids);
    if (!updated) {
      commandError.value = ws.value.error ?? { message: 'Reorder failed', code: 'error' };
    } else {
      collections.select('quickReplies', currentId);
      collections.beginEdit('quickReplies', currentId);
    }
  } finally {
    commandBusy.value = false;
  }
}

async function handleSave(): Promise<boolean> {
  if (issues.value.length > 0 || !draft.value) return false;
  saveNote.value = null;
  commandError.value = null;
  const validation = validateQuickReplyShortcut(String(value.value.shortcut ?? ''));
  if (!validation.error && validation.normalized !== value.value.shortcut) {
    collections.setField('quickReplies', 'shortcut', validation.normalized);
  }
  const result = await collections.save('quickReplies');
  if (result.ok) saveNote.value = 'Saved';
  else commandError.value = result.error ?? null;
  return result.ok;
}

function handleDiscard(): void {
  commandError.value = null;
  saveNote.value = null;
  const id = draft.value?.entityId ?? null;
  collections.discard('quickReplies');
  if (id) collections.beginEdit('quickReplies', id);
}

function handleClose(): void {
  collections.discard('quickReplies');
  collections.select('quickReplies', null);
}

async function handleReload(): Promise<void> {
  commandError.value = null;
  const ok = await collections.reload('quickReplies');
  if (!ok) commandError.value = ws.value.error;
}

async function handleOverwrite(): Promise<void> {
  commandError.value = null;
  const result = await collections.overwrite('quickReplies');
  if (!result.ok) commandError.value = result.error ?? null;
}

async function handleDelete(): Promise<void> {
  const id = draft.value?.entityId;
  if (!id || commandBusy.value) return;
  commandBusy.value = true;
  commandError.value = null;
  const result = await collections.deleteEntity('quickReplies', id);
  commandBusy.value = false;
  if (!result.ok) commandError.value = result.error ?? { message: 'Delete failed', code: 'error' };
}

const secondaryCommands = computed<EditorCommandDef[]>(() => [
  {
    id: 'move-up',
    label: 'Move up',
    disabled: !canMoveUp.value,
    reason: !cleanPersisted.value ? cleanReason.value : 'Already first',
    onClick: () => moveItem(-1),
  },
  {
    id: 'move-down',
    label: 'Move down',
    disabled: !canMoveDown.value,
    reason: !cleanPersisted.value ? cleanReason.value : 'Already last',
    onClick: () => moveItem(1),
  },
]);

const destructive = computed(() => ({
  label: 'Delete',
  confirmTitle: 'Delete quick reply',
  confirmMessage: `Delete quick reply "${title.value}"? Chats referencing its shortcut stop resolving it. This cannot be undone.`,
  disabled: !draft.value?.entityId || draft.value?.saving === true,
  disabledReason: !draft.value?.entityId ? 'Save the quick reply before deleting it' : undefined,
}));

const bulkActions = [
  {
    id: 'delete',
    label: 'Delete selected',
    severity: 'danger' as const,
    confirm: (count: number) =>
      `Delete ${count} selected quick repl${count === 1 ? 'y' : 'ies'}? This cannot be undone.`,
  },
];

function rowBadges(entity: CollectionEntity): RowBadge[] {
  const list: RowBadge[] = [];
  if (typeof entity.shortcut === 'string' && entity.shortcut.length > 0) {
    list.push({ label: entity.shortcut, severity: 'info' });
  }
  if (typeof entity.category === 'string' && entity.category.length > 0) {
    list.push({ label: entity.category, severity: 'secondary' });
  }
  return list.slice(0, 2);
}

function rowMeta(entity: CollectionEntity): string {
  const shortcut = typeof entity.shortcut === 'string' ? entity.shortcut : '';
  const category = typeof entity.category === 'string' ? entity.category : '';
  return category ? `${shortcut} - ${category}` : shortcut;
}

function createInitial(): Record<string, unknown> {
  const maxOrder = orderedItems.value.reduce(
    (max, entity) => (typeof entity.order === 'number' && entity.order > max ? entity.order : max),
    0,
  );
  return {
    name: '',
    shortcut: '',
    text: '',
    category: '',
    order: maxOrder + 1,
  };
}

function selectFirstIfNone(): void {
  if (ws.value.draft || ws.value.creating) return;
  const first = collections.filtered('quickReplies')[0];
  if (first) collections.beginEdit('quickReplies', first.id);
}

useSettingsDraftGuard({
  id: 'quick-replies',
  label: 'Quick reply draft',
  dirty: () => draft.value?.dirty === true,
  save: handleSave,
  discard: handleDiscard,
});

onMounted(async () => {
  await collections.ensureLoaded('quickReplies');
  selectFirstIfNone();
});
</script>

<template>
  <div class="u-col u-gap-2" style="min-height: 0; height: 100%">
    <Message severity="info" :closable="false">
      Quick replies insert into the composer or send immediately according to the quick-reply
      preference in Profile UI preferences. Shortcuts are normalized to lowercase with one leading
      slash; reserved commands
      ({{ RESERVED_SHORTCUTS.join(', ') }}) are rejected client-side and by the server.
    </Message>
    <Message v-if="commandError" severity="error" :closable="false" role="alert">
      {{ commandError.message }}
      <span v-if="commandError.requestId" class="u-muted">(request id {{ commandError.requestId }})</span>
    </Message>

    <CollectionWorkspace
      kind="quickReplies"
      title="Quick reply list"
      singular="quick reply"
      search-placeholder="Search quick replies"
      :row-meta="rowMeta"
      :row-badges="rowBadges"
      :bulk-actions="bulkActions"
      :create-initial="createInitial"
      :delete-note="(entity) => `Delete quick reply &quot;${String(entity.name ?? entity.id)}&quot;? Chats referencing its shortcut stop resolving it. This cannot be undone.`"
      empty-title="No quick replies yet"
      empty-text="Create a quick reply to reuse snippets from the composer slash menu and chips."
    >
      <template #editor>
        <div v-if="draft" class="u-col u-gap-2" style="min-height: 0; height: 100%">
          <CollectionEditorShell
            :title="title"
            :badges="badges"
            :draft="draft"
            :issues="issues"
            :secondary-commands="secondaryCommands"
            :destructive="destructive"
            :command-busy="commandBusy"
            @save="handleSave"
            @reload="handleReload"
            @overwrite="handleOverwrite"
            @delete="handleDelete"
            @discard="handleDiscard"
            @close="handleClose"
          >
            <Fieldset legend="Quick reply">
              <div class="u-col u-gap-3">
                <div class="u-col u-gap-1">
                  <label :for="fieldDomId('name')">Name <span aria-hidden="true">*</span></label>
                  <InputText
                    :id="fieldDomId('name')"
                    :model-value="editableName"
                    @update:model-value="setName"
                  />
                </div>
                <div class="u-col u-gap-1" style="max-width: 24rem">
                  <label :for="fieldDomId('shortcut')">Shortcut <span aria-hidden="true">*</span></label>
                  <InputText
                    :id="fieldDomId('shortcut')"
                    :model-value="String(value.shortcut ?? '')"
                    placeholder="/shortcut"
                    :invalid="Boolean(shortcutValidation.error)"
                    :aria-invalid="Boolean(shortcutValidation.error)"
                    @update:model-value="(next: string | undefined) => setField('shortcut', next ?? '')"
                  />
                  <small class="u-muted">
                    Protocol: {{ shortcutValidation.normalized || '(enter a shortcut)' }}
                    <template v-if="normalizeShortcut(String(value.shortcut ?? '')) !== String(value.shortcut ?? '')">
                      (normalized on save)
                    </template>
                  </small>
                  <Message v-if="shortcutValidation.error" severity="error" :closable="false" role="alert">
                    {{ shortcutValidation.error }}
                  </Message>
                </div>
                <div class="u-col u-gap-1">
                  <label :for="fieldDomId('text')">Text <span aria-hidden="true">*</span></label>
                  <Textarea
                    :id="fieldDomId('text')"
                    :model-value="String(value.text ?? '')"
                    :rows="5"
                    style="width: 100%"
                    @update:model-value="(next: string | undefined) => setField('text', next ?? '')"
                  />
                </div>
                <div class="u-grid-fields">
                  <div class="u-col u-gap-1">
                    <label :for="fieldDomId('category')">Category</label>
                    <InputText
                      :id="fieldDomId('category')"
                      :model-value="String(value.category ?? '')"
                      @update:model-value="(next: string | undefined) => setField('category', next ?? '')"
                    />
                  </div>
                  <div class="u-col u-gap-1">
                    <label :for="fieldDomId('order')">Order</label>
                    <InputText
                      :id="fieldDomId('order')"
                      type="number"
                      step="1"
                      :model-value="String(value.order ?? '')"
                      @update:model-value="(next: string | undefined) => setField('order', next === undefined || next === '' ? undefined : Number(next))"
                    />
                  </div>
                </div>
                <Message v-if="saveNote" severity="success" :closable="false" role="status">
                  {{ saveNote }}
                </Message>
              </div>
            </Fieldset>
          </CollectionEditorShell>
        </div>
        <p v-else class="u-muted" style="margin: 0">
          Select a quick reply or create a new one to edit it here.
        </p>
      </template>
    </CollectionWorkspace>
  </div>
</template>

<style scoped>
.u-grid-fields {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(10rem, 1fr));
  gap: 0.75rem;
}
</style>
