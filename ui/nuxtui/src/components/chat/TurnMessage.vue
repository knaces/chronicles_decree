<script setup lang="ts">
// Canonical row presentation built on the vendor UChatMessage shell. One
// left-aligned layout for every role (naked/left, never a role-specific side
// bubble; user rows sit on a muted surface): a portrait renders only when the
// host supplies one; header owns selection/speaker/badges/timestamp and row
// actions (Edit direct, the rest in overflow); content owns the single markdown
// owner, inline edit, variant controls, and inline errors. The variant pager
// appears only once there is more than one variant; before that the newest reply
// offers "New variant". Inline edit/move/delete confirm/copy
// feedback live in the chatRowUi Pinia store keyed (chatId,rowId) so virtual
// unmounts keep drafts, errors, and dialog state; confirm dialogs are hosted
// once by ChatRowUiHost. Never owns a vertical scroll.
import { computed, nextTick, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UChatMessage from '@nuxt/ui/components/ChatMessage.vue';
import UChatReasoning from '@nuxt/ui/components/ChatReasoning.vue';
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
import { openChatTurnInfo } from '@/surfaces/openers';
import { useChatRowUiStore, useChatStore, useSpeechStore } from '@/stores';
import type { LiveStageVM, Row, RowVariants } from '@/stores';
import { joinContinuation } from '@/shared/turns';
import {
  EMPTY_MESSAGE_PARTS,
  avatarFor,
  formatTimestamp,
  rowBadges,
  speakerName,
  splitBadges,
} from './helpers';
import ChatProse from './ChatProse.vue';
import { injectViewExpressions } from '@/composables/view-expressions';
import { injectViewMacros } from '@/composables/view-macros';
import ExpressionPortrait from './ExpressionPortrait.vue';

const props = withDefaults(
  defineProps<{
    row: Row;
    selectionMode?: boolean;
    selected?: boolean;
    variantInfo?: RowVariants | null;
    /** Optional portrait source supplied by the host; no avatar when absent. */
    avatarSrc?: string | null;
    /** Live continue stage extending this reply, shown as part of its text. */
    continuation?: LiveStageVM | null;
  }>(),
  {
    selectionMode: false,
    selected: false,
    variantInfo: null,
    avatarSrc: null,
    continuation: null,
  },
);

const emit = defineEmits<{
  'toggle-select': [rowId: string];
}>();

const chat = useChatStore();
const rowUi = useChatRowUiStore();
const speech = useSpeechStore();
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
const names = injectViewMacros();
const speaker = computed(() => speakerName(props.row, names.value));

const expressions = injectViewExpressions();
const feeling = computed(() => expressions.value?.row(props.row.id) ?? null);
const feelingItems = computed<DropdownMenuItem[]>(() => {
  const view = feeling.value;
  if (!view) return [];
  const set = (name: string): void =>
    void chat.runCommand(`/expression turn=${props.row.id} ${name}`);
  return [
    ...view.choices.map((choice) => ({
      label: choice.name,
      avatar: { src: choice.src, alt: '' },
      onSelect: () => set(choice.name),
    })),
    { label: 'No expression', onSelect: () => set('none') },
  ];
});
const badgeParts = computed(() => splitBadges(rowBadges(props.row)));
const isUserRow = computed(() => props.row.role === 'user');
// Role mapping is explicit and presentation-only (`data-role`): user rows keep
// the user anchor, every other role maps to assistant; layout stays identical
// across roles (avatar, header, left-aligned plain body, action row).
const presentationRole = computed(() => (isUserRow.value ? 'user' : 'assistant'));
const avatar = computed(() => avatarFor(speaker.value, props.avatarSrc));
const timestamp = computed(() => formatTimestamp(props.row.created_at));

const bodyText = computed(() =>
  joinContinuation(props.row.text, props.continuation?.text ?? ''),
);
const displayTarget = computed(() =>
  isUserRow.value
    ? 'shown_user_message'
    : props.row.origin === 'party'
      ? 'shown_party_reply'
      : 'shown_reply',
);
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

// The row moved on under the editor: saving needs an explicit choice.
const editConflict = computed(
  () => edit.value !== null && !saving.value && edit.value.baseRevision !== props.row.revision,
);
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

// --- Hiding from the prompt ---------------------------------------------------

const hidden = computed(() => props.row.meta?.hidden === true);
const hideDescription = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (hidden.value) return undefined;
  return 'Stays in the chat, but no model reads it';
});

async function toggleHidden(): Promise<void> {
  const id = chatId.value;
  const rowId = props.row.id;
  rowUi.clearInlineError(id, rowId);
  const ok = await chat.setRowHidden(rowId, !hidden.value);
  if (guard.disposed || ok) return;
  rowUi.setInlineError(id, rowId, chat.actionError?.message ?? 'Could not change the message');
}

// --- Reading aloud -----------------------------------------------------------

const reading = computed(() =>
  speech.current?.rowId === props.row.id ? speech.current.status : null,
);
const readLabel = computed(() => {
  if (reading.value === 'blocked') return 'Start reading';
  return reading.value ? 'Stop reading' : 'Read aloud';
});

function toggleReading(): void {
  if (reading.value === 'blocked') speech.resume();
  else if (reading.value) speech.stop();
  else speech.play(props.row.id);
}

function openRowInfo(): void {
  const id = chatId.value;
  if (!id) return;
  openChatTurnInfo(id, props.row.turn_ordinal, props.row.id);
}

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
  {
    label: 'Message info',
    icon: icons.info,
    disabled: !chatId.value,
    onSelect: () => openRowInfo(),
  },
  { type: 'separator' },
  ...(feeling.value
    ? [{ label: 'Set expression', icon: icons.image, children: feelingItems.value }]
    : []),
  { label: 'Copy message text', icon: icons.copy, onSelect: () => void copyText() },
  { label: 'Copy row id', icon: icons.copy, onSelect: () => void copyRowId() },
  { label: 'Copy details', icon: icons.info, onSelect: () => void copyDetails() },
  { type: 'separator' },
  {
    label: hidden.value ? 'Show to the model again' : 'Hide from prompt',
    icon: hidden.value ? icons.eye : icons.eyeOff,
    disabled: deleteDisabled.value,
    description: hideDescription.value,
    onSelect: () => void toggleHidden(),
  },
  {
    label: 'Branch chat from this message',
    icon: icons.branch,
    disabled: busy.value,
    description: busy.value ? branchDisabledReason.value : undefined,
    onSelect: () => void branchFromRow(),
  },
  {
    label: 'Move message',
    icon: icons.arrowDown,
    disabled: moveDisabled.value,
    description: moveDisabled.value ? moveDisabledReason.value : undefined,
    onSelect: () => openMove(),
  },
  {
    label: 'Delete message',
    icon: icons.trash,
    color: 'error',
    disabled: deleteDisabled.value,
    description: deleteDisabled.value ? deleteDisabledReason.value : undefined,
    onSelect: () => openDelete(),
  },
]);

// --- Popover/dropdown open markers (pin while open) ------------------------

function setRowPopover(marker: string, open: boolean): void {
  rowUi.setRowPopover(chatId.value, props.row.id, marker, open);
}

function onBadgesOpen(open: boolean): void {
  setRowPopover('badges', open);
}

function onActionsOpen(open: boolean): void {
  setRowPopover('actions', open);
}

const POPOVER_MARKERS = ['badges', 'actions'] as const;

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

function keepEditText(): void {
  rowUi.rebaseEdit(chatId.value, props.row.id, props.row.revision);
}

async function saveEdit(): Promise<void> {
  if (editDisabled.value || editConflict.value) return;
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

// --- Variant controls -----------------------------------------------------

const variantBusy = ref(false);
// At the last variant of the newest reply, "next" generates a new variant.
const canSwipe = computed(() => chat.canSwipeVariant?.(props.row.id) === true);
const nextVariantLabel = computed(() => (canSwipe.value ? 'Generate new variant' : 'Next variant'));

async function stepVariant(delta: -1 | 1): Promise<void> {
  const info = props.variantInfo;
  if (!info || variantBusy.value) return;
  const id = chatId.value;
  const rowId = props.row.id;
  if (delta === 1 && canSwipe.value) {
    variantBusy.value = true;
    rowUi.clearInlineError(id, rowId);
    const res = await chat.swipeVariant(rowId);
    if (guard.disposed) return;
    variantBusy.value = false;
    if (!res.ok) {
      rowUi.setInlineError(id, rowId, res.reason ?? res.error?.message ?? 'Could not generate a variant');
    }
    return;
  }
  const next = chat.nextVariantIndex(rowId, delta);
  if (next === null) return;
  variantBusy.value = true;
  rowUi.clearInlineError(id, rowId);
  const ok = await chat.selectVariant(rowId, next);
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
  const ok = await chat.removeVariant(rowId, info.index);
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
    :avatar="avatar"
    variant="naked"
    color="neutral"
    side="left"
    compact
    class="turn-message rounded-lg"
    :class="isUserRow ? '-mx-3 w-auto bg-muted px-3 py-2 max-md:rounded-none' : ''"
    :data-row-id="props.row.id"
    :data-selected="props.selected ? 'true' : undefined"
    :aria-label="`Message from ${speaker}`"
    :ui="{ header: 'mb-0.5 items-start gap-2', container: 'gap-2 pb-0', body: 'min-w-0 flex-1', content: 'space-y-1', leadingAvatarSize: 'md' }"
  >
    <template #header>
      <div class="flex min-h-7 min-w-0 flex-1 flex-wrap items-center gap-x-2">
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
            class="touch-target touch-square"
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
      <div class="ml-auto flex shrink-0 items-center gap-1 text-muted max-md:gap-3">
        <UTooltip v-if="speech.available || reading" :text="readLabel">
          <UButton
            :icon="reading && reading !== 'blocked' ? icons.stop : icons.readAloud"
            :aria-label="readLabel"
            :data-reading="reading ?? undefined"
            data-focus-field="read-aloud"
            size="xs"
            :color="reading ? 'primary' : 'neutral'"
            variant="ghost"
            square
            class="hit-target size-7 justify-center"
            :class="reading === 'loading' ? 'animate-pulse' : ''"
            @click="toggleReading"
          />
        </UTooltip>
        <UTooltip v-if="!editing" :text="editDisabledReason">
          <UButton
            :icon="icons.pencil"
            aria-label="Edit message"
            data-focus-field="edit-open"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            class="hit-target size-7 justify-center"
            :disabled="editDisabled"
            @click="startEdit"
          />
        </UTooltip>
        <UDropdownMenu :items="overflowItems" @update:open="onActionsOpen">
          <UButton
            :icon="icons.ellipsis"
            color="neutral"
            variant="ghost"
            size="xs"
            square
            class="hit-target size-7 justify-center"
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
            class="touch-target touch-square"
            data-focus-field="edit-save"
            :loading="saving"
            :disabled="editDisabled || editConflict"
            @click="saveEdit"
          />
          <UButton
            label="Cancel"
            size="xs"
            color="neutral"
            variant="ghost"
            class="touch-target touch-square"
            data-focus-field="edit-cancel"
            :disabled="saving"
            @click="cancelEdit"
          />
          <span class="text-meta text-muted">{{ editSaveHint }} saves, {{ editCancelHint }} cancels</span>
        </div>
        <UAlert
          v-if="editConflict"
          color="warning"
          variant="subtle"
          title="This message changed while you were editing"
          :description="`Current text: ${props.row.text}`"
          :ui="{ description: 'line-clamp-4 whitespace-pre-wrap' }"
          role="alert"
        >
          <template #actions>
            <UButton
              label="Keep my text"
              size="xs"
              class="touch-target touch-square"
              data-focus-field="edit-rebase"
              @click="keepEditText"
            />
            <UButton
              label="Discard my text"
              size="xs"
              color="neutral"
              variant="outline"
              class="touch-target touch-square"
              data-focus-field="edit-discard"
              @click="cancelEdit"
            />
          </template>
        </UAlert>
        <UAlert
          v-else-if="editError || rowError"
          color="error"
          variant="subtle"
          :title="editError || rowError"
          role="alert"
        />
      </div>

      <template v-else>
        <UChatReasoning
          v-if="props.continuation?.reasoning"
          :text="props.continuation.reasoning"
          :streaming="true"
          :auto-open="false"
          :default-open="false"
        />
        <div
          class="flex min-w-0 gap-3"
          :class="hidden ? 'border-l-2 border-dashed border-warning pl-3 opacity-70' : ''"
          :data-hidden-from-prompt="hidden ? 'true' : undefined"
        >
          <ExpressionPortrait
            v-if="feeling?.src"
            :src="feeling.src"
            :name="feeling.name"
            :speaker="speaker"
            :items="feelingItems"
          />
          <ChatProse
            class="flex-1"
            :text="bodyText"
            :target="displayTarget"
            :streaming="props.continuation !== null"
          />
        </div>
        <span v-if="props.continuation" class="text-meta text-muted" data-continuing>
          Continuing &middot; not saved yet
        </span>

        <div
          v-if="props.variantInfo && (props.variantInfo.total > 1 || canSwipe)"
          class="flex flex-wrap items-center gap-1 text-muted max-md:gap-3"
          role="group"
          aria-label="Message variants"
        >
          <template v-if="props.variantInfo.total > 1">
            <UButton
              :icon="icons.chevronLeft"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="hit-target size-7 justify-center"
              aria-label="Previous variant"
              data-focus-field="variant-prev"
              :disabled="props.variantInfo.index <= 0 || variantBusy"
              @click="stepVariant(-1)"
            />
            <span class="text-meta tabular-nums">
              {{ props.variantInfo.index + 1 }} / {{ props.variantInfo.total }}
            </span>
            <UButton
              :icon="canSwipe ? icons.plus : icons.chevronRight"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="hit-target size-7 justify-center"
              :aria-label="nextVariantLabel"
              :title="nextVariantLabel"
              data-focus-field="variant-next"
              :disabled="(!canSwipe && props.variantInfo.index >= props.variantInfo.total - 1) || variantBusy"
              @click="stepVariant(1)"
            />
            <UButton
              :icon="icons.trash"
              size="xs"
              color="neutral"
              variant="ghost"
              square
              class="hit-target size-7 justify-center"
              aria-label="Remove variant"
              title="Remove this variant"
              data-focus-field="variant-remove"
              :disabled="variantBusy"
              @click="removeVariant"
            />
          </template>
          <!-- A single reply has nothing to page: offer only the next variant. -->
          <UButton
            v-else
            :icon="icons.plus"
            label="New variant"
            size="xs"
            color="neutral"
            variant="ghost"
            class="touch-target touch-square -ml-2"
            :aria-label="nextVariantLabel"
            title="Generate another version of this reply and keep this one"
            data-focus-field="variant-next"
            :disabled="variantBusy"
            @click="stepVariant(1)"
          />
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
