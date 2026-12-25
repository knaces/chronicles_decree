<script setup lang="ts">
// Single host for durable row-level confirm dialogs (move destination and
// delete confirmation). Lives beside the timeline list (not inside rows), so
// virtualization/remount and row unmounts never drop an open dialog or its
// busy/error state; the store owns open/payload/busy/error and row components
// only trigger store actions. Busy blocks dismiss/cancel; failures keep the
// dialog open with an inline error; success clears the store state.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useChatRowUiStore, useChatStore } from '@/stores';
import { moveDestinationOptions, moveNeighbors } from './helpers';

const chat = useChatStore();
const rowUi = useChatRowUiStore();

const chatId = computed(() => chat.activeChatId ?? '');
const active = computed(() => rowUi.activeRowConfirm(chatId.value));
const moveTarget = computed(() =>
  active.value && active.value.state.kind === 'move' ? active.value : null,
);
const deleteTarget = computed(() =>
  active.value && active.value.state.kind === 'delete' ? active.value : null,
);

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
  const ok = await chat.deleteRow(target.rowId);
  if (chatId.value !== id) return;
  rowUi.setRowConfirmBusy(id, target.rowId, false);
  if (ok) {
    rowUi.removeRow(id, target.rowId);
  } else {
    rowUi.setRowConfirmError(
      id,
      target.rowId,
      chat.rowErrors?.[target.rowId] ?? chat.actionError?.message ?? 'Could not delete message',
    );
  }
}
</script>

<template>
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
    title="Delete message"
    message="Delete this message? This removes 1 row and cannot be undone."
    confirm-label="Delete"
    destructive
    :busy="deleteTarget?.state.busy === true"
    :error="deleteTarget?.state.error ?? null"
    @update:open="onDeleteOpen"
    @confirm="confirmDelete"
    @cancel="closeDelete"
  />
</template>
