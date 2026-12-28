<script setup lang="ts">
// Single host for durable row-level confirm dialogs (move destination, delete
// confirmation, what to change in a rewording). Lives beside the timeline list (not inside rows), so
// virtualization/remount and row unmounts never drop an open dialog or its
// busy/error state; the store owns open/payload/busy/error and row components
// only trigger store actions. Busy blocks dismiss/cancel; failures keep the
// dialog open with an inline error; success clears the store state.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useChatRowUiStore, useChatStore } from '@/stores';
import type { Row } from '@/stores';
import {
  countRowImages,
  moveDestinationOptions,
  moveNeighbors,
  rowsAfter,
  rowsDeletedWith,
} from './helpers';

const chat = useChatStore();
const rowUi = useChatRowUiStore();

const chatId = computed(() => chat.activeChatId ?? '');
const active = computed(() => rowUi.activeRowConfirm(chatId.value));
const moveTarget = computed(() =>
  active.value && active.value.state.kind === 'move' ? active.value : null,
);
const deleteTarget = computed(() =>
  active.value && (active.value.state.kind === 'delete' || active.value.state.kind === 'deleteAfter')
    ? active.value
    : null,
);
const rewordTarget = computed(() =>
  active.value && active.value.state.kind === 'reword' ? active.value : null,
);
// Both keep their value while the delete runs and the dialog closes.
const goesBack = computed<boolean>((last) =>
  deleteTarget.value ? deleteTarget.value.state.kind === 'deleteAfter' : last === true,
);

/** What the open delete removes, always as the chat is now. */
const deletedRows = computed<Row[]>((last) => {
  const target = deleteTarget.value;
  if (!target || target.state.busy) return last ?? [];
  return goesBack.value
    ? rowsAfter(chat.rows ?? [], target.rowId)
    : rowsDeletedWith(chat.rows ?? [], chat.turns ?? [], target.rowId);
});

const deleteMessage = computed(() => {
  const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`;
  const rows = deletedRows.value;
  const images = countRowImages(chat.images ?? [], rows.map((row) => row.id));
  const what = [count(rows.length, 'message'), ...(images > 0 ? [count(images, 'image')] : [])].join(' and ');
  if (goesBack.value) {
    return `Deletes the ${what} after this one. This message becomes the last one, and tracked values that changed with the deleted messages go back, your own changes to them too. Lorebooks, party and settings stay as they are now. This cannot be undone; to keep the messages, branch the chat first.`;
  }
  if (rows.length > 1) return `Deletes this message and the replies to it: ${what}. This cannot be undone.`;
  return `Delete this message${images > 0 ? ` and ${count(images, 'image')}` : ''}? This cannot be undone.`;
});

const moveDestinationOptionsList = computed(() =>
  moveTarget.value ? moveDestinationOptions(chat.rows ?? [], moveTarget.value.rowId) : [],
);

const moveNeighborsForTarget = computed(() => {
  const target = moveTarget.value;
  if (!target) return null;
  return moveNeighbors(chat.rows ?? [], target.rowId, target.state.destination);
});

const canMove = computed(
  () => moveTarget.value !== null && !moveTarget.value.state.busy && moveNeighborsForTarget.value !== null,
);

function onMoveDestination(destination: string | undefined): void {
  const target = moveTarget.value;
  if (!target) return;
  rowUi.setRowConfirmDestination(chatId.value, target.rowId, destination ?? '');
}

function onMoveOpenChange(open: boolean): void {
  const target = moveTarget.value;
  if (open || !target || target.state.busy) return;
  rowUi.clearRowConfirm(chatId.value, target.rowId);
}

function closeMove(): void {
  const target = moveTarget.value;
  if (!target || target.state.busy) return;
  rowUi.clearRowConfirm(chatId.value, target.rowId);
}

async function confirmMove(): Promise<void> {
  const target = moveTarget.value;
  if (!target || target.state.busy) return;
  const id = chatId.value;
  const neighbors = moveNeighbors(chat.rows ?? [], target.rowId, target.state.destination);
  if (!neighbors) {
    rowUi.setRowConfirmError(id, target.rowId, 'Choose a destination');
    return;
  }
  rowUi.setRowConfirmBusy(id, target.rowId, true);
  rowUi.setRowConfirmError(id, target.rowId, null);
  const updated = await chat.moveRow(target.rowId, neighbors.before, neighbors.after);
  if (chatId.value !== id) return;
  rowUi.setRowConfirmBusy(id, target.rowId, false);
  if (updated) {
    rowUi.clearRowConfirm(id, target.rowId);
  } else {
    rowUi.setRowConfirmError(
      id,
      target.rowId,
      chat.rowErrors?.[target.rowId] ?? 'Move failed',
    );
  }
}

function onDeleteOpen(open: boolean): void {
  const target = deleteTarget.value;
  if (open || !target || target.state.busy) return;
  rowUi.clearRowConfirm(chatId.value, target.rowId);
}

function closeDelete(): void {
  const target = deleteTarget.value;
  if (!target || target.state.busy) return;
  rowUi.clearRowConfirm(chatId.value, target.rowId);
}

async function confirmDelete(): Promise<void> {
  const target = deleteTarget.value;
  if (!target || target.state.busy) return;
  const id = chatId.value;
  rowUi.setRowConfirmBusy(id, target.rowId, true);
  rowUi.setRowConfirmError(id, target.rowId, null);
  const back = goesBack.value;
  const ok = back
    ? await chat.deleteRowsRange(deletedRows.value.map((row) => row.id))
    : await chat.deleteRow(target.rowId);
  if (chatId.value !== id) return;
  rowUi.setRowConfirmBusy(id, target.rowId, false);
  if (ok && back) {
    rowUi.clearRowConfirm(id, target.rowId);
  } else if (ok) {
    rowUi.removeRow(id, target.rowId);
  } else if (back) {
    rowUi.setRowConfirmError(id, target.rowId, chat.error?.message ?? 'Could not delete the messages');
    chat.clearError();
  } else {
    rowUi.setRowConfirmError(
      id,
      target.rowId,
      chat.rowErrors?.[target.rowId] ?? chat.actionError?.message ?? 'Could not delete message',
    );
  }
}
// --- Rewording ---------------------------------------------------------------

/** What to change this once; the instruction of the profile holds the rest. */
const direction = ref('');
watch(
  () => rewordTarget.value?.rowId,
  () => {
    direction.value = '';
  },
);

function closeReword(): void {
  const target = rewordTarget.value;
  if (!target || target.state.busy) return;
  rowUi.clearRowConfirm(chatId.value, target.rowId);
}

async function confirmReword(): Promise<void> {
  const target = rewordTarget.value;
  if (!target || target.state.busy) return;
  const id = chatId.value;
  rowUi.setRowConfirmBusy(id, target.rowId, true);
  rowUi.setRowConfirmError(id, target.rowId, null);
  const failed = await chat.rewordRow(target.rowId, direction.value);
  rowUi.setRowConfirmBusy(id, target.rowId, false);
  if (failed) rowUi.setRowConfirmError(id, target.rowId, failed);
  else rowUi.clearRowConfirm(id, target.rowId);
}
</script>

<template>
  <ConfirmDialog
    :open="rewordTarget !== null"
    title="Reword this reply"
    message="The rewording model writes the same events in other words. The text you have now stays as another swipe."
    confirm-label="Reword"
    :busy="rewordTarget?.state.busy === true"
    :error="rewordTarget?.state.error ?? null"
    @update:open="(open) => !open && closeReword()"
    @confirm="confirmReword"
    @cancel="closeReword"
  >
    <FormField
      label="What to change (optional)"
      help="Only for this reply. The standing instruction is in Connections > Defaults > Prompt defaults."
    >
      <UTextarea
        v-model="direction"
        data-reword-direction
        class="w-full"
        :rows="2"
        autoresize
        :maxrows="8"
        placeholder="Less purple, shorter sentences"
        :disabled="rewordTarget?.state.busy === true"
        @keydown.ctrl.enter.prevent="confirmReword"
        @keydown.meta.enter.prevent="confirmReword"
      />
    </FormField>
  </ConfirmDialog>

  <DialogContainer
    mode="modal"
    :open="moveTarget !== null"
    title="Move message"
    :closable="moveTarget?.state.busy !== true"
    :dismissible="moveTarget?.state.busy !== true"
    @update:open="onMoveOpenChange"
  >
    <template #body>
      <div v-if="moveTarget" class="flex flex-col gap-3 p-3">
        <FormField label="Destination" help="Where in the chat the message goes." name="destination">
          <USelect
            :model-value="moveTarget.state.destination"
            :items="moveDestinationOptionsList"
            placeholder="Choose a position"
            :disabled="moveTarget.state.busy"
            class="w-full"
            @update:model-value="onMoveDestination"
          />
        </FormField>
        <UAlert
          v-if="moveTarget.state.error"
          color="error"
          variant="subtle"
          :title="moveTarget.state.error"
          role="alert"
        />
      </div>
    </template>
    <template #footer>
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          :disabled="moveTarget?.state.busy === true"
          @click="closeMove"
        />
        <UButton
          label="Move"
          :loading="moveTarget?.state.busy === true"
          :disabled="!canMove"
          @click="confirmMove"
        />
      </div>
    </template>
  </DialogContainer>

  <ConfirmDialog
    :open="deleteTarget !== null"
    :title="goesBack ? 'Delete everything after this message' : 'Delete message'"
    :message="deleteMessage"
    confirm-label="Delete"
    destructive
    :busy="deleteTarget?.state.busy === true"
    :error="deleteTarget?.state.error ?? null"
    @update:open="onDeleteOpen"
    @confirm="confirmDelete"
    @cancel="closeDelete"
  />
</template>
