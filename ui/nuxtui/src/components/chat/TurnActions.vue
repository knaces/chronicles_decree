<script setup lang="ts">
// Per-turn action bar: icon-first and collapsible (primary actions as icon
// buttons; secondary actions in overflow; Hide/Show toggle collapses the
// cluster into one all-actions menu), server-supported operations only, live
// counts in menu labels, greeting guards, confirm dialogs recomputed against
// live turn counts on confirm, inline/aria-live feedback only (no global
// toasts), and branch navigation on success.
import { computed, onBeforeUnmount, ref } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import type { DropdownMenuItem } from '@nuxt/ui/components/DropdownMenu.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useDisposed } from '@/composables/use-disposed';
import { icons } from '@/design/icons';
import { openChatTurnInfo } from '@/surfaces/openers';
import { useChatRowUiStore, useChatStore } from '@/stores';
import type { ImageRow, TurnVM } from '@/stores';
import { canGenerateReplyTurn, isGreetingBoundary } from '@/stores/chat-core';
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
const deleteCounts = computed(() => turnDeleteCounts(props.turn, turnImages.value));

const turnLabel = computed(() =>
  props.turn.orphan
    ? `Turn ${props.turn.turnOrdinal} (ungrouped)`
    : `Turn ${props.turn.turnOrdinal}`,
);

const tailRowCount = computed(() => tailCounts.value.rows ?? 0);
const tailPrimaryCount = computed(() => tailCounts.value.primary ?? 0);
const tailPartyCount = computed(() => tailCounts.value.party ?? 0);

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
  if (!props.turn.isTail) return 'Continue is only available on the last turn';
  if (busy.value) return 'Generation in progress';
  if (chat.canContinue !== true) return 'Nothing to continue';
  return 'Continue the last reply';
});

const showGenerateReply = computed(
  () => !greetingTurn.value && props.turn.isTail && props.turn.boundary !== null,
);
const generateReason = computed(() => {
  if (busy.value) return 'Generation in progress';
  if (!canGenerateReplyTurn(props.turn)) {
    return 'Generate reply is only available on an empty user-ended tail';
  }
  if (chat.canGenerateReply !== true) {
    return 'Generate reply is only available on an empty user-ended tail';
  }
  return 'Generate reply';
});

const showRegenMenu = computed(
  () =>
    !greetingTurn.value &&
    (structuralPrimary.value ||
      structuralParty.value ||
      structuralTurn.value ||
      structuralDeleteResponse.value),
);
const regenTriggerDisabled = computed(() => busy.value || regenItems.value.length === 0);
const regenReason = computed(() =>
  busy.value ? 'Generation in progress' : 'Regenerate options',
);

const branchReason = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (props.turn.rows.length === 0) return 'This turn has no rows to branch from';
  return 'Branch chat from this turn';
});
const deleteTurnReason = computed(() => {
  if (busy.value) return 'Unavailable during generation';
  if (props.turn.rows.length === 0) return 'This turn has no rows to delete';
  return 'Delete turn';
});
const copyReason = computed(() =>
  props.turn.rows.length === 0 ? 'This turn has no text to copy' : 'Copy turn text',
);

const collapsed = ref(false);

function toggleCollapsed(): void {
  collapsed.value = !collapsed.value;
}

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
    setFeedbackError('This turn has no rows to branch from');
    return;
  }
  const info = await chat.branchFrom(target.id);
  if (guard.disposed) return;
  if (!info) {
    setFeedbackError(chat.error?.message ?? 'Could not branch chat');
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
      label: `Regenerate primary reply (${tailPrimaryCount.value})`,
      icon: icons.rotateCcw,
      onSelect: () => openConfirm('regen_primary'),
    });
  }
  if (structuralParty.value) {
    items.push({
      label: `Regenerate party block (${tailPartyCount.value})`,
      icon: icons.rotateCcw,
      onSelect: () => openConfirm('regen_party'),
    });
  }
  if (structuralTurn.value) {
    items.push({
      label: `Regenerate whole turn (${tailRowCount.value})`,
      icon: icons.rotateCcw,
      onSelect: () => openConfirm('regen_turn'),
    });
  }
  if (structuralDeleteResponse.value) {
    items.push({
      label: `Delete response (${tailRowCount.value})`,
      icon: icons.trash,
      onSelect: () => openConfirm('delete_response'),
    });
  }
  return items;
});

// --- Icon-first action menus --------------------------------------------------

const primaryItems = computed<DropdownMenuItem[]>(() => {
  const items: DropdownMenuItem[] = [
    {
      label: 'Continue the last reply',
      icon: icons.play,
      disabled: !canContinue.value,
      description: !canContinue.value ? continueReason.value : undefined,
      onSelect: () => void continueTail(),
    },
  ];
  if (showGenerateReply.value) {
    items.push({
      label: 'Generate a reply for this turn',
      icon: icons.play,
      disabled: !canGenerateReply.value,
      description: !canGenerateReply.value ? generateReason.value : undefined,
      onSelect: () => void generateReply(),
    });
  }
  if (showRegenMenu.value) items.push(...regenItems.value);
  return items;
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
  {
    label: 'Delete turn',
    icon: icons.trash,
    color: 'error',
    disabled: !canDeleteTurn.value,
    description: !canDeleteTurn.value ? deleteTurnReason.value : undefined,
    onSelect: () => openConfirm('delete_turn'),
  },
]);

const collapsedItems = computed<DropdownMenuItem[]>(() => {
  const items: DropdownMenuItem[] = [...primaryItems.value];
  const secondary = secondaryItems.value;
  if (secondary.length > 0) items.push({ type: 'separator' }, ...secondary);
  return items;
});

const confirmState = ref<ConfirmState | null>(null);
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
  const counts = turnTailCounts(turn, turnImages.value);
  return deletesLaterTurns(kind) ? { ...counts, laterTurns: laterTurnCount(turn) } : counts;
}

function openConfirm(kind: ConfirmKind): void {
  if (busy.value) return;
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
      return `Regenerate primary reply (${label})`;
    case 'regen_party':
      return `Regenerate party block (${label})`;
    case 'regen_turn':
      return `Regenerate whole turn (${label})`;
    case 'delete_response':
      return `Delete response (${label})`;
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

function confirmMessage(kind: ConfirmKind, counts: ConfirmCounts): string {
  const rows = counts.rows ?? 0;
  const primary = counts.primary ?? 0;
  const party = counts.party ?? 0;
  const images = counts.images ?? 0;
  const later = counts.laterTurns ?? 0;
  const laterText =
    later > 0
      ? ` ${later} later ${later === 1 ? 'turn' : 'turns'} after this one will be permanently deleted. This cannot be undone.`
      : '';
  switch (kind) {
    case 'regen_primary':
      return `Regenerate the primary reply for this turn. ${rows} ${CONFIRM_LABELS.rows} will be replaced (${primary} ${CONFIRM_LABELS.primary}, ${party} ${CONFIRM_LABELS.party}).${laterText}`;
    case 'regen_party':
      return `Regenerate the party block for this turn. ${party} ${CONFIRM_LABELS.party} will be replaced.${laterText}`;
    case 'regen_turn':
      return `Regenerate the whole response for this turn. ${rows} ${CONFIRM_LABELS.rows} will be replaced.${laterText}`;
    case 'delete_response':
      return `Delete the response rows of this turn: ${rows} ${CONFIRM_LABELS.rows} and ${images} ${CONFIRM_LABELS.images}. This cannot be undone.`;
    case 'delete_turn':
      return `Delete this entire turn: ${rows} ${CONFIRM_LABELS.rows} and ${images} ${CONFIRM_LABELS.images}. This cannot be undone.`;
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
    state.message = 'This turn is no longer available. Close this dialog and refresh.';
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
      const res = await chat.regeneratePrimary(liveTurn.key);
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
      const res = await chat.regenerateTurn(liveTurn.key);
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
        finishConfirmed(confirm, false, 'No response rows remain to delete.', '');
        return;
      }
      const ok = await chat.deleteRowsRange(ids);
      finishConfirmed(confirm, ok, ok ? null : chat.error?.message ?? 'Delete failed', 'Response deleted');
      return;
    }
    case 'delete_turn': {
      const ids = liveTurn.rows.map((row) => row.id);
      if (ids.length === 0) {
        finishConfirmed(confirm, false, 'This turn no longer has rows to delete.', '');
        return;
      }
      const ok = await chat.deleteRowsRange(ids);
      finishConfirmed(confirm, ok, ok ? null : chat.error?.message ?? 'Delete failed', 'Turn deleted');
      return;
    }
    default:
      finishConfirmed(confirm, false, 'Unsupported action', '');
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

function onRegenOpen(open: boolean): void {
  rowUi.setTurnPopover(chatId.value, turnKey.value, 'regen', open);
}

function onActionsOpen(open: boolean): void {
  rowUi.setTurnPopover(chatId.value, turnKey.value, 'actions', open);
}

onBeforeUnmount(() => {
  rowUi.setTurnPopover(chatId.value, turnKey.value, 'regen', false);
  rowUi.setTurnPopover(chatId.value, turnKey.value, 'actions', false);
});
</script>

<template>
  <div class="flex flex-wrap items-center gap-1" role="group" aria-label="Turn actions">
    <template v-if="!collapsed">
      <UTooltip :text="continueReason">
        <UButton
          :icon="icons.play"
          aria-label="Continue the last reply"
          size="xs"
          color="neutral"
          variant="ghost"
          class="min-h-11 min-w-11"
          :disabled="!canContinue"
          @click="continueTail"
        />
      </UTooltip>

      <UTooltip v-if="showGenerateReply" :text="generateReason">
        <UButton
          :icon="icons.play"
          aria-label="Generate a reply for this turn"
          size="xs"
          color="neutral"
          variant="ghost"
          class="min-h-11 min-w-11"
          :disabled="!canGenerateReply"
          @click="generateReply"
        />
      </UTooltip>

      <UDropdownMenu
        v-if="showRegenMenu"
        :items="regenItems"
        :disabled="regenTriggerDisabled"
        @update:open="onRegenOpen"
      >
        <UButton
          :icon="icons.rotateCcw"
          :trailing-icon="icons.chevronDown"
          aria-label="Regenerate options"
          :title="regenReason"
          size="xs"
          color="neutral"
          variant="ghost"
          class="min-h-11 min-w-11"
          :disabled="regenTriggerDisabled"
        />
      </UDropdownMenu>

      <UDropdownMenu :items="secondaryItems" @update:open="onActionsOpen">
        <UButton
          :icon="icons.ellipsis"
          aria-label="More turn actions"
          size="xs"
          color="neutral"
          variant="ghost"
          square
          class="min-h-11 min-w-11"
          data-focus-field="overflow"
        />
      </UDropdownMenu>
    </template>

    <UDropdownMenu v-else :items="collapsedItems" @update:open="onActionsOpen">
      <UButton
        :icon="icons.ellipsis"
        aria-label="Turn actions menu"
        size="xs"
        color="neutral"
        variant="ghost"
        square
        class="min-h-11 min-w-11"
        data-focus-field="overflow"
      />
    </UDropdownMenu>

    <UTooltip :text="collapsed ? 'Show turn actions' : 'Hide turn actions'">
      <UButton
        :icon="collapsed ? icons.chevronDown : icons.chevronUp"
        :aria-label="collapsed ? 'Show turn actions' : 'Hide turn actions'"
        :aria-expanded="!collapsed"
        size="xs"
        color="neutral"
        variant="ghost"
        square
        class="min-h-11 min-w-11"
        data-focus-field="collapse"
        @click="toggleCollapsed"
      />
    </UTooltip>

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
  />
</template>
