<script setup lang="ts">
// Per-turn action bar. The newest turn shows its one applicable next step
// (Continue, or Generate reply on a user-ended tail) as a labeled button; the
// rest sits in one overflow menu. A new version of the last reply comes from the
// arrow under it, so its menu entry is the one that takes a direction. Server-supported operations only, live
// counts in menu labels, greeting guards, confirm dialogs recomputed against
// live turn counts on confirm, inline/aria-live feedback only (no global
// toasts), and branch navigation on success.
import { computed, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import FormField from '@/components/container/FormField.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import BranchVersionDialog from './BranchVersionDialog.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useDisposed } from '@/composables/use-disposed';
import { icons } from '@/design/icons';
import { openChatTurnInfo } from '@/surfaces/openers';
import { useChatRowUiStore, useChatStore } from '@/stores';
import type { ImageRow, Row, TurnVM } from '@/stores';
import { canGenerateReplyTurn, isGreetingBoundary, replacedRows } from '@/stores/chat-core';
import {
  CONFIRM_LABELS,
  compareConfirmCounts,
  turnDeleteCounts,
  turnTailCounts,
  type ConfirmCounts,
} from './helpers';

type ConfirmKind =
  | 'regen_primary'
  | 'regen_party'
  | 'regen_turn'
  | 'delete_response'
  | 'delete_turn';

interface ConfirmState {
  kind: ConfirmKind;
  turnKey: string;
  turnLabel: string;
  shown: ConfirmCounts;
  message: string | null;
  running: boolean;
}

const props = withDefaults(
  defineProps<{
    turn: TurnVM;
    images?: ImageRow[];
  }>(),
  { images: () => [] },
);

const chat = useChatStore();
const rowUi = useChatRowUiStore();
const router = useRouter();
const guard = useDisposed();

const chatId = computed(() => chat.activeChatId ?? '');
const turnKey = computed(() => props.turn.key);
const turnState = computed(() => rowUi.turnEntry(chatId.value, turnKey.value));
const busy = computed(() => chat.isGenerating === true);
const greetingTurn = computed(() => isGreetingBoundary(props.turn));
const turnImages = computed(() => props.images ?? []);
const tailCounts = computed(() => turnTailCounts(props.turn, turnImages.value));
/** What a regenerate replaces, and what the user asked for and so stays. */
function regenCounts(turn: TurnVM): ConfirmCounts {
  const tailRows = replacedRows(turn);
  return { ...turnTailCounts({ tailRows }), asked: turn.tailRows.length - tailRows.length };
}
const replacedCounts = computed(() => regenCounts(props.turn));
const deleteCounts = computed(() => turnDeleteCounts(props.turn, turnImages.value));

const turnLabel = computed(() =>
  props.turn.orphan
    ? `Turn ${props.turn.turnOrdinal} (ungrouped)`
    : `Turn ${props.turn.turnOrdinal}`,
);

const tailRowCount = computed(() => tailCounts.value.rows ?? 0);
const tailPrimaryCount = computed(() => tailCounts.value.primary ?? 0);
const tailPartyCount = computed(() => replacedCounts.value.party ?? 0);

// Structural eligibility (ignores busy; live enabled checks add !busy).
const structuralPrimary = computed(
  () => !greetingTurn.value && props.turn.boundary !== null && tailPrimaryCount.value > 0,
);
const structuralParty = computed(
  () =>
    !greetingTurn.value &&
    tailPartyCount.value > 0 &&
    (props.turn.boundary !== null ||
      props.turn.tailRows.some((row) => row.origin !== 'party')),
);
const structuralTurn = computed(
  () => !greetingTurn.value && props.turn.boundary !== null && tailRowCount.value > 0,
);
const structuralDeleteResponse = computed(() => tailRowCount.value > 0);
const structuralGenerateReply = computed(
  () =>
    !greetingTurn.value &&
    props.turn.isTail &&
    props.turn.boundary !== null &&
    canGenerateReplyTurn(props.turn),
);

const canRegenPrimary = computed(() => structuralPrimary.value && !busy.value);
const canRegenParty = computed(() => structuralParty.value && !busy.value);
const canRegenTurn = computed(() => structuralTurn.value && !busy.value);
const canDeleteResponse = computed(() => structuralDeleteResponse.value && !busy.value);
const canDeleteTurn = computed(() => props.turn.rows.length > 0 && !busy.value);
const canGenerateReply = computed(
  () => structuralGenerateReply.value && !busy.value && chat.canGenerateReply === true,
);
const canContinue = computed(
  () => props.turn.isTail && !busy.value && chat.canContinue === true,
);

const continueReason = computed(() => {
  if (busy.value) return 'Generation in progress';
  if (chat.canContinue !== true) return 'Nothing to continue';
  return 'Continue the last reply';
});

// Continue and Generate reply are mutually exclusive next steps for the tail.
const showGenerateReply = structuralGenerateReply;
const showContinue = computed(
  () =>
    props.turn.isTail &&
    !showGenerateReply.value &&
    (busy.value || chat.canContinue === true),
);
const generateReason = computed(() => {
  if (busy.value) return 'Generation in progress';
  if (chat.canGenerateReply !== true) {
    return 'Generate reply is only available on an empty user-ended tail';
  }
  return 'Generate reply';
});


const branchReason = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (props.turn.rows.length === 0) return 'This turn has no messages to branch from';
  return 'Branch chat from this turn';
});
const deleteTurnReason = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (props.turn.rows.length === 0) return 'This turn has no messages to delete';
  return 'Delete turn';
});
const copyReason = computed(() =>
  props.turn.rows.length === 0 ? 'This turn has no text to copy' : 'Copy turn text',
);

// --- Inline feedback (durable store state keyed chatId+turnKey) --------------

const actionFeedback = computed(() => turnState.value?.actionFeedback ?? '');
const actionErrorText = computed(() => turnState.value?.actionError ?? '');

function clearFeedback(): void {
  rowUi.clearTurnFeedback(chatId.value, turnKey.value);
}

function setFeedback(message: string): void {
  rowUi.setTurnActionFeedback(chatId.value, turnKey.value, message);
}

function setFeedbackError(message: string): void {
  rowUi.setTurnActionError(chatId.value, turnKey.value, message);
}

async function writeClipboard(text: string, successMessage: string): Promise<void> {
  const id = chatId.value;
  const key = turnKey.value;
  rowUi.clearTurnFeedback(id, key);
  try {
    if (
      typeof navigator === 'undefined' ||
      !navigator.clipboard ||
      typeof navigator.clipboard.writeText !== 'function'
    ) {
      throw new Error('Clipboard unavailable');
    }
    await navigator.clipboard.writeText(text);
    if (guard.disposed) return;
    rowUi.setTurnActionFeedback(id, key, successMessage);
  } catch {
    if (guard.disposed) return;
    rowUi.setTurnActionError(id, key, 'Copy failed');
  }
}

function sortedRows(): TurnVM['rows'] {
  return [...props.turn.rows].sort((a, b) => {
    if (a.position !== b.position) return a.position - b.position;
    return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
  });
}

async function copyTurn(): Promise<void> {
  const rows = sortedRows();
  if (rows.length === 0) {
    clearFeedback();
    setFeedbackError('This turn has no text to copy');
    return;
  }
  await writeClipboard(rows.map((row) => row.text).join('\n\n'), 'Turn copied');
}

function buildTurnDetails(): string {
  const rows = sortedRows();
  return [
    `Turn ${props.turn.turnOrdinal}`,
    `Turn key: ${props.turn.key}`,
    `Chat id: ${chat.activeChatId ?? 'unknown'}`,
    `Boundary row: ${props.turn.boundary?.id ?? 'none'}`,
    `Row ids: ${rows.map((row) => row.id).join(', ') || 'none'}`,
    `Rows: ${rows.length}`,
    `Images: ${turnImages.value.length}`,
  ].join('\n');
}

async function copyDetails(): Promise<void> {
  await writeClipboard(buildTurnDetails(), 'Turn details copied');
}

function openTurnInfo(): void {
  const id = chatId.value;
  if (!id) return;
  openChatTurnInfo(id, props.turn.turnOrdinal);
}

async function branchTurn(): Promise<void> {
  if (busy.value) return;
  clearFeedback();
  const rows = sortedRows();
  const target = rows[rows.length - 1];
  if (!target) {
    setFeedbackError('This turn has no messages to branch from');
    return;
  }
  const info = await chat.branchFrom(target.id);
  if (guard.disposed) return;
  if (!info) {
    setFeedbackError(chat.actionError?.message ?? 'Could not branch chat');
    return;
  }
  try {
    await router.push(`/chat/${encodeURIComponent(info.id)}`);
  } catch {
    if (guard.disposed) return;
    setFeedbackError('Branch created, but opening it failed.');
  }
}

async function generateReply(): Promise<void> {
  if (!canGenerateReply.value || busy.value) return;
  clearFeedback();
  const res = await chat.generateReply(props.turn.key);
  if (guard.disposed) return;
  if (res.ok) setFeedback('Reply generation queued');
  else setFeedbackError(res.reason ?? res.error?.message ?? 'Could not generate reply');
}

async function continueTail(): Promise<void> {
  if (!canContinue.value || busy.value) return;
  clearFeedback();
  const res = await chat.continueTail();
  if (guard.disposed) return;
  if (res.ok) setFeedback('Continuation queued');
  else setFeedbackError(res.reason ?? res.error?.message ?? 'Could not continue');
}

// --- Regenerate / delete menus + live-count confirm dialog --------------------

const regenItems = computed<DropdownMenuItem[]>(() => {
  if (greetingTurn.value) return [];
  const items: DropdownMenuItem[] = [];
  if (structuralPrimary.value) {
    items.push({
      label: props.turn.isTail ? 'New version with a direction' : 'Regenerate reply',
      icon: icons.rotateCcw,
      onSelect: () => openConfirm('regen_primary'),
    });
  }
  if (structuralParty.value) {
    items.push({
      label: `Regenerate party replies (${tailPartyCount.value})`,
      icon: icons.rotateCcw,
      onSelect: () => openConfirm('regen_party'),
    });
  }
  if (structuralTurn.value) {
    items.push({
      label: replacedCounts.value.rows
        ? `Regenerate everything after your message (${replacedCounts.value.rows})`
        : 'Generate the main reply',
      icon: icons.rotateCcw,
      onSelect: () => openConfirm('regen_turn'),
    });
  }
  if (structuralDeleteResponse.value) {
    items.push({
      label: `Delete replies (${tailRowCount.value})`,
      icon: icons.trash,
      onSelect: () => openConfirm('delete_response'),
    });
  }
  return items;
});

// --- Overflow menu ------------------------------------------------------------

/** Message to branch from with one of its other versions. */
const versionOf = ref<Row | null>(null);
// The last turn switches in place. Greeting versions belong to the newest one.
const versionItems = computed<DropdownMenuItem[]>(() => {
  if (props.turn.isTail) return [];
  const newestGreeting = [...chat.turns].reverse().find(isGreetingBoundary);
  const rows = props.turn.rows.filter((row) =>
    row.origin === 'greeting'
      ? newestGreeting?.key === props.turn.key && chat.greetingVariants.length > 1
      : row.variants.length > 1,
  );
  return rows.map((row) => ({
    label:
      rows.length > 1 && row.author
        ? `Branch from here with another version of ${row.author}`
        : 'Branch from here with another version',
    icon: icons.branch,
    disabled: busy.value,
    onSelect: () => {
      versionOf.value = row;
    },
  }));
});

const secondaryItems = computed<DropdownMenuItem[]>(() => [
  {
    label: 'Copy turn text',
    icon: icons.copy,
    disabled: props.turn.rows.length === 0,
    description: props.turn.rows.length === 0 ? copyReason.value : undefined,
    onSelect: () => void copyTurn(),
  },
  {
    label: 'Copy turn details',
    icon: icons.info,
    onSelect: () => void copyDetails(),
  },
  {
    label: 'Turn info',
    icon: icons.info,
    disabled: !chatId.value,
    description: !chatId.value ? 'No active chat' : undefined,
    onSelect: () => openTurnInfo(),
  },
  { type: 'separator' },
  {
    label: 'Branch chat from this turn',
    icon: icons.branch,
    disabled: busy.value || props.turn.rows.length === 0,
    description:
      busy.value || props.turn.rows.length === 0 ? branchReason.value : undefined,
    onSelect: () => void branchTurn(),
  },
  ...versionItems.value,
  {
    label: 'Delete turn',
    icon: icons.trash,
    color: 'error',
    disabled: !canDeleteTurn.value,
    description: !canDeleteTurn.value ? deleteTurnReason.value : undefined,
    onSelect: () => openConfirm('delete_turn'),
  },
]);

const overflowItems = computed<DropdownMenuItem[]>(() => {
  if (regenItems.value.length === 0) return secondaryItems.value;
  const regen = regenItems.value.map((item) => ({ ...item, disabled: busy.value }));
  return [...regen, { type: 'separator' }, ...secondaryItems.value];
});

const confirmState = ref<ConfirmState | null>(null);
/** One-off guidance for the main reply about to be regenerated. */
const direction = ref('');
const takesDirection = computed(
  () => confirmState.value?.kind === 'regen_primary' || confirmState.value?.kind === 'regen_turn',
);
const confirmVisible = computed(() => confirmState.value !== null);

// Every regenerate kind deletes all rows after its kept row on the server,
// later turns included; delete_response/delete_turn stay inside one turn.
function deletesLaterTurns(kind: ConfirmKind): boolean {
  return kind === 'regen_primary' || kind === 'regen_party' || kind === 'regen_turn';
}

function laterTurnCount(turn: TurnVM): number {
  const list = chat.turns ?? [];
  const index = list.findIndex((candidate) => candidate.key === turn.key);
  return index < 0 ? 0 : list.length - 1 - index;
}

function currentCounts(kind: ConfirmKind, turn: TurnVM): ConfirmCounts {
  if (kind === 'delete_turn') return turnDeleteCounts(turn, turnImages.value);
  return deletesLaterTurns(kind)
    ? { ...regenCounts(turn), laterTurns: laterTurnCount(turn) }
    : turnTailCounts(turn, turnImages.value);
}

function openConfirm(kind: ConfirmKind): void {
  if (busy.value) return;
  direction.value = '';
  confirmState.value = {
    kind,
    turnKey: props.turn.key,
    turnLabel: turnLabel.value,
    shown: currentCounts(kind, props.turn),
    message: null,
    running: false,
  };
}

function confirmTitle(kind: ConfirmKind, label: string): string {
  switch (kind) {
    case 'regen_primary':
      return `Write a new version (${label})`;
    case 'regen_party':
      return `Regenerate party replies (${label})`;
    case 'regen_turn':
      return `Regenerate everything after your message (${label})`;
    case 'delete_response':
      return `Delete replies (${label})`;
    case 'delete_turn':
    default:
      return `Delete turn (${label})`;
  }
}

function confirmActionLabel(kind: ConfirmKind): string {
  switch (kind) {
    case 'regen_primary':
    case 'regen_party':
    case 'regen_turn':
      return 'Regenerate';
    case 'delete_response':
    case 'delete_turn':
    default:
      return 'Delete';
  }
}

/** "1 row", "2 party rows": the shared labels are plural. */
function countLabel(kind: string, count: number): string {
  const label = CONFIRM_LABELS[kind] ?? kind;
  return `${count} ${count === 1 ? label.replace(/s$/, '') : label}`;
}

function parts(rows: number, images: number): string {
  return [countLabel('rows', rows), ...(images > 0 ? [countLabel('images', images)] : [])].join(' and ');
}

function confirmMessage(kind: ConfirmKind, counts: ConfirmCounts): string {
  const rows = counts.rows ?? 0;
  const party = counts.party ?? 0;
  const images = counts.images ?? 0;
  const later = counts.laterTurns ?? 0;
  const laterText =
    later > 0
      ? ` ${later} later ${later === 1 ? 'turn' : 'turns'} after this one will be permanently deleted. This cannot be undone.`
      : '';
  const asked = counts.asked ?? 0;
  const askedText =
    asked > 0
      ? ` ${asked === 1 ? 'The reply' : `The ${asked} replies`} you asked for with Reply now ${asked === 1 ? 'stays' : 'stay'}.`
      : '';
  switch (kind) {
    case 'regen_primary':
      return `Writes the reply again and keeps the current one as another version.${party > 0 ? ` ${countLabel('party', party)} after it will be deleted.` : ''}${askedText}${laterText}`;
    case 'regen_party':
      return `Writes ${countLabel('party', party)} again and keeps the current text as another version.${askedText}${laterText}`;
    case 'regen_turn':
      if (rows === 0) return `Writes a reply to your message.${askedText}${laterText}`;
      return `Writes everything after your message again: ${countLabel('rows', rows)}. Whoever answers again keeps the current text as another version.${askedText}${laterText}`;
    case 'delete_response':
      return `Delete the replies of this turn: ${parts(rows, images)}. This cannot be undone.`;
    case 'delete_turn':
      return `Delete this whole turn: ${parts(rows, images)}. This cannot be undone.`;
    default:
      return 'Are you sure?';
  }
}

const confirmDialogTitle = computed(() => {
  const state = confirmState.value;
  if (!state) return '';
  return confirmTitle(state.kind, state.turnLabel);
});

const confirmDialogMessage = computed(() => {
  const state = confirmState.value;
  if (!state) return '';
  return confirmMessage(state.kind, state.shown);
});

const confirmDestructive = computed(() => {
  const state = confirmState.value;
  if (!state) return false;
  if (state.kind === 'delete_response' || state.kind === 'delete_turn') return true;
  return (state.shown.laterTurns ?? 0) > 0;
});

function onDialogOpen(open: boolean): void {
  if (open) return;
  if (confirmState.value?.running) return;
  confirmState.value = null;
}

function closeConfirmDialog(): void {
  if (confirmState.value?.running) return;
  confirmState.value = null;
}

async function confirmAction(): Promise<void> {
  const state = confirmState.value;
  if (!state || state.running) return;
  const liveTurn = (chat.turns ?? []).find((turn) => turn.key === state.turnKey);
  if (!liveTurn) {
    state.message = 'This turn is no longer available. Close this dialog.';
    return;
  }
  const fresh = currentCounts(state.kind, liveTurn);
  const diff = compareConfirmCounts(state.shown, fresh);
  if (diff) {
    state.message = diff;
    state.shown = fresh;
    return;
  }
  state.running = true;
  state.message = null;
  clearFeedback();
  await runConfirmed(state, liveTurn);
}

async function runConfirmed(confirm: ConfirmState, liveTurn: TurnVM): Promise<void> {
  switch (confirm.kind) {
    case 'regen_primary': {
      const res = await chat.regeneratePrimary(liveTurn.key, direction.value);
      finishConfirmed(
        confirm,
        res.ok,
        res.ok ? null : res.error?.message ?? res.reason ?? null,
        'Regeneration queued',
      );
      return;
    }
    case 'regen_party': {
      const res = await chat.regenerateParty(liveTurn.key);
      finishConfirmed(
        confirm,
        res.ok,
        res.ok ? null : res.error?.message ?? res.reason ?? null,
        'Party regeneration queued',
      );
      return;
    }
    case 'regen_turn': {
      const res = await chat.regenerateTurn(liveTurn.key, direction.value);
      finishConfirmed(
        confirm,
        res.ok,
        res.ok ? null : res.error?.message ?? res.reason ?? null,
        'Turn regeneration queued',
      );
      return;
    }
    case 'delete_response': {
      const ids = liveTurn.tailRows.map((row) => row.id);
      if (ids.length === 0) {
        finishConfirmed(confirm, false, 'There is no reply left to delete.', '');
        return;
      }
      const ok = await chat.deleteRowsRange(ids);
      finishConfirmed(confirm, ok, ok ? null : chat.error?.message ?? 'Delete failed', 'Response deleted');
      return;
    }
    case 'delete_turn': {
      const ids = liveTurn.rows.map((row) => row.id);
      if (ids.length === 0) {
        finishConfirmed(confirm, false, 'This turn has no messages left to delete.', '');
        return;
      }
      const ok = await chat.deleteRowsRange(ids);
      finishConfirmed(confirm, ok, ok ? null : chat.error?.message ?? 'Delete failed', 'Turn deleted');
      return;
    }
    default:
      finishConfirmed(confirm, false, 'This cannot be done here', '');
  }
}

function finishConfirmed(
  confirm: ConfirmState,
  ok: boolean,
  errorMessage: string | null,
  successMessage: string,
): void {
  if (guard.disposed) return;
  if (confirmState.value !== confirm) return;
  confirm.running = false;
  if (ok) {
    confirmState.value = null;
    if (successMessage) setFeedback(successMessage);
  } else {
    confirm.message = errorMessage ?? 'Action failed';
  }
}

function onActionsOpen(open: boolean): void {
  rowUi.setTurnPopover(chatId.value, turnKey.value, 'actions', open);
}

defineExpose({ askRegenerateTurn: () => openConfirm('regen_turn') });

onBeforeUnmount(() => {
  rowUi.setTurnPopover(chatId.value, turnKey.value, 'actions', false);
});
</script>

<template>
  <div
    class="flex flex-wrap items-center justify-end gap-1 text-muted"
    role="group"
    aria-label="Turn actions"
  >
    <UTooltip v-if="showContinue" :text="continueReason">
      <UButton
        :icon="icons.play"
        label="Continue"
        aria-label="Continue the last reply"
        size="xs"
        color="neutral"
        variant="ghost"
        class="touch-target"
        :disabled="!canContinue"
        @click="continueTail"
      />
    </UTooltip>

    <UTooltip v-if="showGenerateReply" :text="generateReason">
      <UButton
        :icon="icons.messageSquare"
        label="Generate reply"
        aria-label="Generate a reply for this turn"
        size="xs"
        color="neutral"
        variant="ghost"
        class="touch-target"
        :disabled="!canGenerateReply"
        @click="generateReply"
      />
    </UTooltip>

    <UDropdownMenu :items="overflowItems" @update:open="onActionsOpen">
      <UButton
        :icon="icons.ellipsis"
        aria-label="More turn actions"
        title="More turn actions"
        size="xs"
        color="neutral"
        variant="ghost"
        square
        class="hit-target size-7 justify-center"
        data-focus-field="overflow"
      />
    </UDropdownMenu>

    <span v-if="actionFeedback" role="status" aria-live="polite" class="text-meta text-muted">
      {{ actionFeedback }}
    </span>
    <UAlert
      v-if="actionErrorText"
      color="error"
      variant="subtle"
      :title="actionErrorText"
      role="alert"
    />
  </div>

  <BranchVersionDialog v-if="versionOf" :row="versionOf" @close="versionOf = null" />

  <ConfirmDialog
    :open="confirmVisible"
    :title="confirmDialogTitle"
    :message="confirmDialogMessage"
    :confirm-label="confirmState ? confirmActionLabel(confirmState.kind) : 'Confirm'"
    :destructive="confirmDestructive"
    :busy="confirmState?.running === true"
    :error="confirmState?.message ?? null"
    @update:open="onDialogOpen"
    @confirm="confirmAction"
    @cancel="closeConfirmDialog"
  >
    <FormField
      v-if="takesDirection"
      label="Direction (optional)"
      help="Guides this one reply. It is not saved in the chat."
    >
      <UTextarea
        v-model="direction"
        data-regen-direction
        class="w-full"
        :rows="2"
        autoresize
        :maxrows="8"
        placeholder="Shorter, and let her refuse the offer"
        :disabled="confirmState?.running === true"
        @keydown.ctrl.enter.prevent="confirmAction"
        @keydown.meta.enter.prevent="confirmAction"
      />
    </FormField>
  </ConfirmDialog>
</template>
