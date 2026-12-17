<script setup lang="ts">
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import { Button, Dialog, Menu, useToast } from 'openvue';
import {
  AngleRightIcon,
  BlankIcon,
  ChevronDownIcon,
  InfoCircleIcon,
  RefreshIcon,
  TrashIcon,
} from '@/design';
import { useChatStore, type ImageRow, type TurnVM } from '@/stores';
import { openTurnDetail } from '@/surfaces';
import {
  compareConfirmCounts,
  turnDeleteCounts,
  turnTailCounts,
  type ConfirmCounts,
} from './chatHelpers';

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

const props = defineProps<{
  turn: TurnVM;
  images: ImageRow[];
}>();

const chat = useChatStore();
const router = useRouter();
const toast = useToast();

const menu = ref<{ toggle: (event: Event) => void } | null>(null);
const confirmState = ref<ConfirmState | null>(null);

const busy = computed(() => chat.isGenerating);

const tailCounts = computed(() => turnTailCounts(props.turn, props.images));
const deleteCounts = computed(() => turnDeleteCounts(props.turn, props.images));

const turnLabel = computed(() =>
  props.turn.orphan ? `Turn ${props.turn.turnOrdinal} (ungrouped)` : `Turn ${props.turn.turnOrdinal}`,
);

const canRegenPrimary = computed(() => {
  const turn = props.turn;
  return turn.boundary !== null && tailCounts.value.primary > 0 && !busy.value;
});

const canRegenParty = computed(() => {
  const turn = props.turn;
  if (busy.value || tailCounts.value.party <= 0) return false;
  if (turn.boundary !== null) return true;
  return turn.tailRows.some((row) => row.origin !== 'party');
});

const canRegenTurn = computed(
  () => props.turn.boundary !== null && tailCounts.value.rows > 0 && !busy.value,
);

const canDeleteResponse = computed(() => tailCounts.value.rows > 0 && !busy.value);

const canDeleteTurn = computed(() => props.turn.rows.length > 0 && !busy.value);

const canGenerateReply = computed(
  () =>
    props.turn.isTail &&
    props.turn.boundary !== null &&
    !busy.value &&
    chat.canGenerateReply,
);

const canContinue = computed(() => props.turn.isTail && !busy.value && chat.canContinue);

const regenItems = computed<Array<{ label: string; command: () => void }>>(() => {
  const items: Array<{ label: string; command: () => void }> = [];
  if (canRegenPrimary.value) {
    items.push({
      label: `Regenerate primary reply (${tailCounts.value.primary})`,
      command: () => openConfirm('regen_primary'),
    });
  }
  if (canRegenParty.value) {
    items.push({
      label: `Regenerate party block (${tailCounts.value.party})`,
      command: () => openConfirm('regen_party'),
    });
  }
  if (canRegenTurn.value) {
    items.push({
      label: `Regenerate whole turn (${tailCounts.value.rows})`,
      command: () => openConfirm('regen_turn'),
    });
  }
  if (canDeleteResponse.value) {
    items.push({
      label: `Delete response (${tailCounts.value.rows})`,
      command: () => openConfirm('delete_response'),
    });
  }
  return items;
});

function openMenu(event: Event): void {
  menu.value?.toggle(event);
}

function currentCounts(kind: ConfirmKind, turn: TurnVM): ConfirmCounts {
  return kind === 'delete_turn'
    ? turnDeleteCounts(turn, props.images)
    : turnTailCounts(turn, props.images);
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
      return `Delete turn (${label})`;
    default:
      return 'Confirm action';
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
  switch (kind) {
    case 'regen_primary':
      return `Regenerate the primary reply for this turn. ${rows} response row(s) will be replaced (${primary} primary, ${party} party).`;
    case 'regen_party':
      return `Regenerate the party block for this turn. ${party} party row(s) will be replaced.`;
    case 'regen_turn':
      return `Regenerate the whole response for this turn. ${rows} response row(s) will be replaced.`;
    case 'delete_response':
      return `Delete the response rows of this turn: ${rows} row(s) and ${images} image(s). This cannot be undone.`;
    case 'delete_turn':
      return `Delete this entire turn: ${rows} row(s) and ${images} image(s). This cannot be undone.`;
    default:
      return 'Are you sure?';
  }
}

const confirmVisible = computed(() => confirmState.value !== null);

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

function onDialogVisible(value: boolean): void {
  if (value) return;
  if (confirmState.value?.running) return;
  confirmState.value = null;
}

function closeConfirmDialog(): void {
  if (confirmState.value?.running) return;
  confirmState.value = null;
}

async function runConfirmed(confirm: ConfirmState, turn: TurnVM): Promise<void> {
  switch (confirm.kind) {
    case 'regen_primary': {
      const res = await chat.regeneratePrimary(turn.key);
      finishResult(confirm, res.ok, res.error?.message ?? res.reason ?? null, 'Regeneration queued');
      return;
    }
    case 'regen_party': {
      const res = await chat.regenerateParty(turn.key);
      finishResult(confirm, res.ok, res.error?.message ?? res.reason ?? null, 'Party regeneration queued');
      return;
    }
    case 'regen_turn': {
      const res = await chat.regenerateTurn(turn.key);
      finishResult(confirm, res.ok, res.error?.message ?? res.reason ?? null, 'Turn regeneration queued');
      return;
    }
    case 'delete_response': {
      const ids = turn.tailRows.map((row) => row.id);
      const ok = await chat.deleteRowsRange(ids);
      finishResult(confirm, ok, ok ? null : chat.error?.message ?? 'Delete failed', 'Response deleted');
      return;
    }
    case 'delete_turn': {
      const ids = turn.rows.map((row) => row.id);
      const ok = await chat.deleteRowsRange(ids);
      finishResult(confirm, ok, ok ? null : chat.error?.message ?? 'Delete failed', 'Turn deleted');
      return;
    }
    default:
      finishResult(confirm, false, 'Unsupported action', '');
  }
}

function finishResult(
  confirm: ConfirmState,
  ok: boolean,
  errorMessage: string | null,
  successMessage: string,
): void {
  if (confirmState.value !== confirm) return;
  confirm.running = false;
  if (ok) {
    confirmState.value = null;
    toast.add({ severity: 'success', summary: successMessage, life: 2500 });
  } else {
    confirm.message = errorMessage ?? 'Action failed';
  }
}

async function confirmAction(): Promise<void> {
  const state = confirmState.value;
  if (!state || state.running) return;
  const liveTurn = chat.turns.find((turn) => turn.key === state.turnKey);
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
  await runConfirmed(state, liveTurn);
}

async function generateReply(): Promise<void> {
  if (busy.value) return;
  const res = await chat.generateReply(props.turn.key);
  if (res.ok) {
    toast.add({ severity: 'info', summary: 'Reply generation queued', life: 2500 });
  } else {
    toast.add({
      severity: 'error',
      summary: 'Could not generate reply',
      detail: res.reason ?? res.error?.message ?? 'Unknown error',
      life: 5000,
    });
  }
}

async function continueTail(): Promise<void> {
  if (busy.value) return;
  const res = await chat.continueTail();
  if (res.ok) {
    toast.add({ severity: 'info', summary: 'Continuation queued', life: 2500 });
  } else {
    toast.add({
      severity: 'error',
      summary: 'Could not continue',
      detail: res.reason ?? res.error?.message ?? 'Unknown error',
      life: 5000,
    });
  }
}

async function copyTurn(): Promise<void> {
  const rows = [...props.turn.rows].sort((a, b) => a.position - b.position);
  const text = rows.map((row) => row.text).join('\n\n');
  try {
    await navigator.clipboard.writeText(text);
    toast.add({ severity: 'success', summary: 'Turn copied', life: 2000 });
  } catch {
    toast.add({ severity: 'error', summary: 'Copy failed', life: 4000 });
  }
}

function openDetails(): void {
  openTurnDetail(chat.activeChatId, props.turn.turnOrdinal);
}

async function branchTurn(): Promise<void> {


  const rows = [...props.turn.rows].sort((a, b) => a.position - b.position);
  const target = rows[rows.length - 1];
  if (!target) {
    toast.add({ severity: 'error', summary: 'This turn has no rows to branch from', life: 4000 });
    return;
  }
  const info = await chat.branchFrom(target.id);
  if (info) {
    toast.add({ severity: 'success', summary: 'Branch created', life: 2000 });
    await router.push(`/chat/${encodeURIComponent(info.id)}`);
  } else {
    toast.add({
      severity: 'error',
      summary: 'Could not branch chat',
      detail: chat.error?.message ?? 'Unknown error',
      life: 5000,
    });
  }
}
</script>

<template>
  <div class="turn-actions u-flex u-gap-1">
    <Button
      v-if="canContinue"
      size="small"
      text
      aria-label="Continue the last reply"
      v-tooltip.top="'Continue the last reply'"
      @click="continueTail"
    >
      <AngleRightIcon width="14" height="14" aria-hidden="true" />
      <span>Continue</span>
    </Button>

    <Button
      v-if="canGenerateReply"
      size="small"
      text
      aria-label="Generate a reply for this turn"
      v-tooltip.top="'Generate reply'"
      @click="generateReply"
    >
      <AngleRightIcon width="14" height="14" aria-hidden="true" />
      <span>Generate reply</span>
    </Button>

    <Button
      v-if="regenItems.length > 0"
      size="small"
      text
      aria-haspopup="menu"
      aria-label="Regenerate options"
      @click="openMenu"
    >
      <RefreshIcon width="14" height="14" aria-hidden="true" />
      <span>Regenerate</span>
      <ChevronDownIcon width="12" height="12" aria-hidden="true" />
    </Button>
    <Menu ref="menu" :model="regenItems" popup />

    <Button
      size="small"
      text
      :disabled="props.turn.rows.length === 0"
      aria-label="Copy turn text"
      v-tooltip.top="'Copy turn'"
      @click="copyTurn"
    >
      <BlankIcon width="14" height="14" aria-hidden="true" />
      <span>Copy</span>
    </Button>

    <Button
      size="small"
      text
      :disabled="!chat.activeChatId"
      aria-label="Open turn details"
      v-tooltip.top="'Turn details'"
      @click="openDetails"
    >
      <InfoCircleIcon width="14" height="14" aria-hidden="true" />
      <span>Details</span>
    </Button>

    <Button
      size="small"
      text
      :disabled="busy || props.turn.rows.length === 0"
      aria-label="Branch chat from this turn"
      v-tooltip.top="'Branch chat from here'"
      @click="branchTurn"
    >
      <AngleRightIcon width="14" height="14" aria-hidden="true" />
      <span>Branch</span>
    </Button>

    <Button
      size="small"
      text
      severity="danger"
      :disabled="!canDeleteTurn"
      aria-label="Delete turn"
      v-tooltip.top="'Delete turn'"
      @click="openConfirm('delete_turn')"
    >
      <TrashIcon width="14" height="14" aria-hidden="true" />
      <span>Delete turn</span>
    </Button>

    <Dialog
      :visible="confirmVisible"
      :header="confirmDialogTitle"
      :modal="true"
      :draggable="false"
      :style="{ width: 'min(30rem, 92vw)' }"
      @update:visible="onDialogVisible"
    >
      <div v-if="confirmState" class="u-col u-gap-2">
        <p class="turn-actions__message">{{ confirmDialogMessage }}</p>
        <p v-if="confirmState.message" class="turn-actions__abort" role="alert">
          {{ confirmState.message }}
        </p>
      </div>
      <template #footer>
        <div class="u-flex u-gap-2 turn-actions__footer">
          <Button
            label="Cancel"
            text
            severity="secondary"
            :disabled="confirmState?.running === true"
            @click="closeConfirmDialog"
          />
          <Button
            :label="confirmState ? confirmActionLabel(confirmState.kind) : 'Confirm'"
            :severity="confirmState && confirmState.kind.startsWith('delete') ? 'danger' : undefined"
            :loading="confirmState?.running === true"
            :disabled="confirmState?.running === true"
            @click="confirmAction"
          />
        </div>
      </template>
    </Dialog>
  </div>
</template>

<style scoped>
.turn-actions {
  align-items: center;
  flex-wrap: wrap;
}
.turn-actions__message {
  margin: 0;
  font-size: 0.9rem;
}
.turn-actions__abort {
  margin: 0;
  padding: 0.4rem 0.5rem;
  border-radius: 4px;
  border: 1px solid var(--p-message-warn-border-color, rgba(202, 138, 4, 0.45));
  background: var(--p-message-warn-background, rgba(234, 179, 8, 0.12));
  font-size: 0.82rem;
}
.turn-actions__footer {
  justify-content: flex-end;
}
</style>
