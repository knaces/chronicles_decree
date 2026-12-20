<script setup lang="ts">
// Canonical row presentation built on the vendor UChatMessage shell. Header
// owns selection/avatar/speaker/badges/timestamp/ids; content owns the single
// markdown owner, inline edit, guarded row actions, variant controls, and
// inline errors. Inline edit/move/delete confirm/copy feedback live in the
// chatRowUi Pinia store keyed (chatId,rowId) so virtual unmounts keep drafts,
// errors, and dialog state; confirm dialogs are hosted once by ChatRowUiHost.
// Never owns a vertical scroll.
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UAvatar from '@nuxt/ui/components/Avatar.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UChatMessage from '@nuxt/ui/components/ChatMessage.vue';
import UCheckbox from '@nuxt/ui/components/Checkbox.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import {
  detectPlatform,
  formatKeyCombo,
  matchesKeyCombo,
  shortcutBlocked,
  shortcutKeys,
} from '@/app/hotkeys';
import { useDisposed } from '@/composables/use-disposed';
import { icons } from '@/design/icons';
import { useChatRowUiStore, useChatStore } from '@/stores';
import type { Row, RowVariants } from '@/stores';
import {
  EMPTY_MESSAGE_PARTS,
  formatTimestamp,
  initials,
  rowBadges,
  speakerName,
  splitBadges,
} from './helpers';
import MarkdownProse from './MarkdownProse.vue';

const props = withDefaults(
  defineProps<{
    row: Row;
    selectionMode?: boolean;
    selected?: boolean;
    variantInfo?: RowVariants | null;
  }>(),
  {
    selectionMode: false,
    selected: false,
    variantInfo: null,
  },
);

const emit = defineEmits<{
  'toggle-select': [rowId: string];
}>();

const chat = useChatStore();
const rowUi = useChatRowUiStore();
const router = useRouter();
const guard = useDisposed();
const platform = detectPlatform();
// Inline edit save reuses the Mod+Enter combo; the hint label formats it for
// the current platform (Ctrl+Enter / Cmd+Enter).
const editSaveKeys = shortcutKeys('composer.forceSend');
const editCancelKeys = shortcutKeys('composer.escape');
const editSaveHint = formatKeyCombo(editSaveKeys, platform);
const editCancelHint = formatKeyCombo(editCancelKeys, platform);

const chatId = computed(() => chat.activeChatId ?? '');
const speaker = computed(() => speakerName(props.row));
const badgeParts = computed(() => splitBadges(rowBadges(props.row)));
const isUserRow = computed(() => props.row.role === 'user');
// Role mapping is explicit: party/universe/system/greeting rows render with the
// assistant presentation; only user rows use user presentation. The vendor
// `:role` prop is presentation-only (`data-role`), never an ARIA role/anchor.
const presentationRole = computed(() => (isUserRow.value ? 'user' : 'assistant'));
const timestamp = computed(() => formatTimestamp(props.row.created_at));

const saving = computed(() => chat.saving?.[`row:${props.row.id}`] === true);
const busy = computed(() => chat.isGenerating === true);
const rowError = computed(() => chat.rowErrors?.[props.row.id] ?? '');

const rowState = computed(() => rowUi.rowEntry(chatId.value, props.row.id));
const edit = computed(() => rowState.value?.edit ?? null);
const editing = computed(() => edit.value !== null);
const editText = computed(() => edit.value?.draft ?? '');
const editError = computed(() => edit.value?.error ?? '');
const copyFeedback = computed(() => rowState.value?.copyFeedback ?? '');
const inlineError = computed(() => rowState.value?.inlineError ?? '');

const editDisabled = computed(() => saving.value || busy.value);
const editDisabledReason = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (saving.value) return 'Saving changes...';
  return 'Edit message';
});
const moveDisabled = computed(
  () => saving.value || busy.value || (chat.rows?.length ?? 0) <= 1,
);
const moveDisabledReason = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (saving.value) return 'Saving changes...';
  if ((chat.rows?.length ?? 0) <= 1) return 'Move needs at least two messages';
  return 'Move message';
});
const deleteDisabled = computed(() => saving.value || busy.value);
const deleteDisabledReason = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (saving.value) return 'Saving changes...';
  return 'Delete message';
});
const branchDisabledReason = computed(() =>
  busy.value ? 'Unavailable during generation' : 'Branch chat from this message',
);

// --- Inline feedback ---------------------------------------------------------

async function writeClipboard(text: string, successMessage: string): Promise<boolean> {
  const id = chatId.value;
  const rowId = props.row.id;
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      throw new Error('Clipboard unavailable');
    }
    await navigator.clipboard.writeText(text);
    if (guard.disposed) return false;
    rowUi.clearInlineError(id, rowId);
    rowUi.setRowCopyFeedback(id, rowId, successMessage);
    return true;
  } catch {
    if (guard.disposed) return false;
    rowUi.clearRowCopyFeedback(id, rowId);
    rowUi.setInlineError(id, rowId, 'Copy failed');
    return false;
  }
}

async function copyText(): Promise<void> {
  await writeClipboard(props.row.text, 'Copied message text');
}

async function copyRowId(): Promise<void> {
  await writeClipboard(props.row.id, 'Copied row id');
}

function buildDetails(): string {
  return [
    `Row id: ${props.row.id}`,
    `Chat id: ${chat.activeChatId ?? 'unknown'}`,
    `Turn: ${props.row.turn_ordinal}`,
    `Position: ${props.row.position}`,
    `Revision: ${props.row.revision}`,
    `Origin: ${props.row.origin || 'assistant'}`,
    `Role: ${props.row.role}`,
    `Author: ${speaker.value}`,
  ].join('\n');
}

async function copyDetails(): Promise<void> {
  await writeClipboard(buildDetails(), 'Copied details');
}

const overflowItems = computed<DropdownMenuItem[]>(() => [
  { type: 'label', label: `Row id: ${props.row.id}` },
  { label: 'Copy row id', icon: icons.copy, onSelect: () => void copyRowId() },
  { label: 'Copy details', icon: icons.info, onSelect: () => void copyDetails() },
]);

// --- Popover/dropdown open markers (pin while open) ------------------------

function setRowPopover(marker: string, open: boolean): void {
  rowUi.setRowPopover(chatId.value, props.row.id, marker, open);
}

function onBadgesOpen(open: boolean): void {
  setRowPopover('badges', open);
}

function onDetailsOpen(open: boolean): void {
  setRowPopover('details', open);
}

function onActionsOpen(open: boolean): void {
  setRowPopover('actions', open);
}

const POPOVER_MARKERS = ['badges', 'details', 'actions'] as const;

// --- Inline edit (CAS on stored base revision) ------------------------------

const editField = ref<HTMLElement | null>(null);

async function startEdit(): Promise<void> {
  if (editDisabled.value) return;
  const id = chatId.value;
  rowUi.beginEdit(id, props.row.id, {
    text: props.row.text,
    baseRevision: props.row.revision,
  });
  await nextTick();
  if (guard.disposed) return;
  const textarea = editField.value?.querySelector('textarea');
  if (textarea) {
    textarea.focus();
    const len = editText.value.length;
    try {
      textarea.setSelectionRange(len, len);
    } catch {
      // selection range may be unavailable before layout; ignore
    }
    rowUi.updateFocusSelection(id, props.row.id, null, len, len);
  }
}

function cancelEdit(): boolean {
  if (saving.value) return false;
  rowUi.finishEdit(chatId.value, props.row.id);
  return true;
}

async function saveEdit(): Promise<void> {
  if (editDisabled.value) return;
  const current = edit.value;
  if (!current) return;
  const id = chatId.value;
  const draft = current.draft;
  if (draft === props.row.text) {
    rowUi.finishEdit(id, props.row.id);
    return;
  }
  rowUi.setEditError(id, props.row.id, null);
  const updated = await chat.updateRow(props.row.id, draft, current.baseRevision);
  if (guard.disposed) return;
  if (updated) {
    rowUi.finishEdit(id, props.row.id);
  } else {
    rowUi.setEditError(
      id,
      props.row.id,
      chat.rowErrors?.[props.row.id] ?? 'Could not save changes',
    );
  }
}

function onEditInput(value: string | null | undefined): void {
  rowUi.updateEditDraft(chatId.value, props.row.id, value ?? '');
}

function matchesEditSave(event: KeyboardEvent): boolean {
  // Accept exact Ctrl+Enter or Meta+Enter on any platform; matchesKeyCombo
  // enforces exact modifiers, so Shift/Alt/other modifiers are rejected.
  return (
    matchesKeyCombo(event, editSaveKeys, 'other') ||
    matchesKeyCombo(event, editSaveKeys, 'mac')
  );
}

function onEditKeydown(event: KeyboardEvent): void {
  if (shortcutBlocked(event)) return;
  if (!shortcutBlocked(event, editCancelKeys, { platform })) {
    if (!cancelEdit()) return;
    event.preventDefault();
    event.stopPropagation();
    return;
  }
  if (matchesEditSave(event)) {
    event.preventDefault();
    void saveEdit();
  }
}

// --- Row confirm triggers (dialogs hosted by ChatRowUiHost) ------------------

function openDelete(): void {
  if (deleteDisabled.value) return;
  rowUi.openRowConfirm(chatId.value, props.row.id, 'delete');
}

function openMove(): void {
  if (moveDisabled.value) return;
  rowUi.openRowConfirm(chatId.value, props.row.id, 'move');
}

// --- Branch from row ---------------------------------------------------------

async function branchFromRow(): Promise<void> {
  if (busy.value) return;
  const id = chatId.value;
  const rowId = props.row.id;
  rowUi.clearInlineError(id, rowId);
  const info = await chat.branchFrom(rowId);
  if (guard.disposed) return;
  if (!info) {
    rowUi.setInlineError(
      id,
      rowId,
      chat.actionError?.message ?? chat.error?.message ?? 'Could not branch chat',
    );
    return;
  }
  try {
    await router.push(`/chat/${encodeURIComponent(info.id)}`);
  } catch {
    if (guard.disposed) return;
    rowUi.setInlineError(id, rowId, 'Branch created, but opening it failed.');
  }
}

// --- Variant controls (server stage candidates) ------------------------------

const variantBusy = ref(false);

async function stepVariant(delta: -1 | 1): Promise<void> {
  const info = props.variantInfo;
  if (!info || variantBusy.value) return;
  const next = chat.nextVariantIndex(props.row.id, delta);
  if (next === null) return;
  const id = chatId.value;
  const rowId = props.row.id;
  variantBusy.value = true;
  rowUi.clearInlineError(id, rowId);
  const ok = await chat.selectStageCandidate(info.group.stage, next);
  if (guard.disposed) return;
  variantBusy.value = false;
  if (!ok) rowUi.setInlineError(id, rowId, chat.actionError?.message ?? 'Could not switch variant');
}

async function removeVariant(): Promise<void> {
  const info = props.variantInfo;
  if (!info || variantBusy.value) return;
  const id = chatId.value;
  const rowId = props.row.id;
  variantBusy.value = true;
  rowUi.clearInlineError(id, rowId);
  const ok = await chat.removeStageCandidate(info.group.stage, info.index);
  if (guard.disposed) return;
  variantBusy.value = false;
  if (!ok) rowUi.setInlineError(id, rowId, chat.actionError?.message ?? 'Could not remove variant');
}

onBeforeUnmount(() => {
  const id = chatId.value;
  const rowId = props.row.id;
  for (const marker of POPOVER_MARKERS) rowUi.setRowPopover(id, rowId, marker, false);
  // Copy feedback is a short-lived store timer; a real component teardown
  // clears it (pinned scroll unmounts do not happen while it is active).
  rowUi.clearRowCopyFeedback(id, rowId);
});
</script>

<template>
  <UChatMessage
    as="article"
    :id="props.row.id"
    :role="presentationRole"
    :parts="EMPTY_MESSAGE_PARTS"
    :variant="isUserRow ? 'soft' : 'naked'"
    color="neutral"
    :side="isUserRow ? 'right' : 'left'"
    compact
    class="turn-message border-b border-default py-2 last:border-b-0"
    :data-row-id="props.row.id"
    :data-selected="props.selected ? 'true' : undefined"
    :aria-label="`Message from ${speaker}`"
    :ui="{ body: 'min-w-0 flex-1', content: 'space-y-1' }"
  >
    <template #leading>
      <UAvatar :text="initials(speaker)" :alt="speaker" size="sm" />
    </template>

    <template #header>
      <div class="flex min-w-0 flex-1 flex-wrap items-center gap-2">
        <UCheckbox
          v-if="props.selectionMode"
          :model-value="props.selected === true"
          :aria-label="`Select message from ${speaker}`"
          data-focus-field="select"
          @update:model-value="emit('toggle-select', props.row.id)"
        />
        <span class="text-control font-semibold text-highlighted">{{ speaker }}</span>
        <UBadge
          v-for="badge in badgeParts.visible"
          :key="badge.label"
          :label="badge.label"
          :color="badge.severity"
          variant="subtle"
          size="sm"
        />
        <UPopover v-if="badgeParts.hidden.length > 0" @update:open="onBadgesOpen">
          <UButton
            :label="`+${badgeParts.hidden.length}`"
            size="xs"
            color="neutral"
            variant="ghost"
            class="min-h-11 min-w-11"
            data-focus-field="badges"
            :aria-label="`Show ${badgeParts.hidden.length} more badges`"
          />
          <template #content>
            <div class="flex flex-col gap-2 p-2" aria-label="More badges">
              <UBadge
                v-for="badge in badgeParts.hidden"
                :key="badge.label"
                :label="badge.label"
                :color="badge.severity"
                variant="subtle"
                size="sm"
              />
            </div>
          </template>
        </UPopover>
        <span v-if="timestamp" class="text-meta text-muted">{{ timestamp }}</span>
      </div>
      <div class="ml-auto flex shrink-0 items-center gap-1">
        <UPopover @update:open="onDetailsOpen">
          <UButton
            :icon="icons.info"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="min-h-11 min-w-11"
            aria-label="Message details"
            data-focus-field="details"
          />
          <template #content>
            <div class="flex max-w-xs flex-col gap-1 p-3 text-meta text-muted">
              <span>
                Row id: <code class="font-mono text-highlighted">{{ props.row.id }}</code>
              </span>
              <span>Turn {{ props.row.turn_ordinal }} &middot; Position {{ props.row.position }}</span>
              <span>Revision {{ props.row.revision }}</span>
              <span v-if="props.row.origin">Origin {{ props.row.origin }}</span>
            </div>
          </template>
        </UPopover>
        <UDropdownMenu :items="overflowItems" @update:open="onActionsOpen">
          <UButton
            :icon="icons.ellipsis"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="min-h-11 min-w-11"
            aria-label="More message actions"
            data-focus-field="overflow"
          />
        </UDropdownMenu>
      </div>
    </template>

    <template #content>
      <div v-if="editing" class="flex flex-col gap-2">
        <div ref="editField">
          <UTextarea
            :model-value="editText"
            :rows="2"
            autoresize
            aria-label="Edit message text"
            data-focus-field="edit-textarea"
            :disabled="saving || busy"
            class="w-full"
            @update:model-value="onEditInput"
            @keydown="onEditKeydown"
          />
        </div>
        <div class="flex flex-wrap items-center gap-2">
          <UButton
            label="Save"
            size="xs"
            class="min-h-11 min-w-11"
            data-focus-field="edit-save"
            :loading="saving"
            :disabled="editDisabled"
            @click="saveEdit"
          />
          <UButton
            label="Cancel"
            size="xs"
            color="neutral"
            variant="ghost"
            class="min-h-11 min-w-11"
            data-focus-field="edit-cancel"
            :disabled="saving"
            @click="cancelEdit"
          />
          <span class="text-meta text-muted">{{ editSaveHint }} saves, {{ editCancelHint }} cancels</span>
        </div>
        <UAlert
          v-if="editError || rowError"
          color="error"
          variant="subtle"
          :title="editError || rowError"
          role="alert"
        />
      </div>

      <template v-else>
        <MarkdownProse :text="props.row.text" :streaming="false" />

        <div class="mt-2 flex flex-wrap items-center gap-1" role="group" aria-label="Message actions">
          <UTooltip :text="editDisabledReason">
            <UButton
              :icon="icons.pencil"
              label="Edit"
              aria-label="Edit message"
              data-focus-field="edit-open"
              size="xs"
              color="neutral"
              variant="ghost"
              class="min-h-11 min-w-11"
              :disabled="editDisabled"
              @click="startEdit"
            />
          </UTooltip>
          <UTooltip text="Copy message text">
            <UButton
              :icon="icons.copy"
              label="Copy"
              aria-label="Copy message text"
              data-focus-field="copy-text"
              size="xs"
              color="neutral"
              variant="ghost"
              class="min-h-11 min-w-11"
              @click="copyText"
            />
          </UTooltip>
          <UTooltip :text="branchDisabledReason">
            <UButton
              :icon="icons.branch"
              label="Branch"
              aria-label="Branch chat from this message"
              data-focus-field="branch"
              size="xs"
              color="neutral"
              variant="ghost"
              class="min-h-11 min-w-11"
              :disabled="busy"
              @click="branchFromRow"
            />
          </UTooltip>
          <UTooltip :text="moveDisabledReason">
            <UButton
              :icon="icons.arrowDown"
              label="Move"
              aria-label="Move message"
              data-focus-field="move"
              size="xs"
              color="neutral"
              variant="ghost"
              class="min-h-11 min-w-11"
              :disabled="moveDisabled"
              @click="openMove"
            />
          </UTooltip>
          <UTooltip :text="deleteDisabledReason">
            <UButton
              :icon="icons.trash"
              label="Delete"
              aria-label="Delete message"
              data-focus-field="delete"
              size="xs"
              color="error"
              variant="ghost"
              class="min-h-11 min-w-11"
              :disabled="deleteDisabled"
              @click="openDelete"
            />
          </UTooltip>

          <div
            v-if="props.variantInfo && props.variantInfo.total > 1"
            class="flex items-center gap-1"
            role="group"
            aria-label="Message variants"
          >
            <UButton
              :icon="icons.chevronLeft"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="min-h-11 min-w-11"
              aria-label="Previous variant"
              data-focus-field="variant-prev"
              :disabled="props.variantInfo.index <= 0 || variantBusy"
              @click="stepVariant(-1)"
            />
            <span class="text-meta text-muted tabular-nums">
              {{ props.variantInfo.index + 1 }} / {{ props.variantInfo.total }}
            </span>
            <UButton
              :icon="icons.chevronRight"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="min-h-11 min-w-11"
              aria-label="Next variant"
              data-focus-field="variant-next"
              :disabled="props.variantInfo.index >= props.variantInfo.total - 1 || variantBusy"
              @click="stepVariant(1)"
            />
            <UButton
              :icon="icons.trash"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="min-h-11 min-w-11"
              aria-label="Remove variant"
              data-focus-field="variant-remove"
              :disabled="variantBusy"
              @click="removeVariant"
            />
          </div>
        </div>

        <UAlert
          v-if="rowError"
          color="error"
          variant="subtle"
          :title="rowError"
          role="alert"
        />
        <UAlert
          v-if="inlineError"
          color="error"
          variant="subtle"
          :title="inlineError"
          role="alert"
        />
        <span v-if="copyFeedback" role="status" aria-live="polite" class="text-meta text-muted">
          {{ copyFeedback }}
        </span>
      </template>
    </template>
  </UChatMessage>
</template>
