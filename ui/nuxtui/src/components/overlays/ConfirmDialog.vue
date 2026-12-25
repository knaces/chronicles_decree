<script setup lang="ts">
// Shared controlled confirm dialog for destructive and guarded actions.
// Wraps the shared DialogContainer (modal) without touching the overlay stack:
// parents control `open`, set `busy` while an action runs, pass an inline
// `error` message, and may disable confirm with a precondition reason. Cancel,
// Esc, and the header close emit `cancel` only while not busy; confirm emits
// `confirm` (unless busy or confirm-disabled) and the parent closes on success.
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import { icons } from '@/design/icons';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    title?: string;
    message?: string;
    confirmLabel?: string;
    cancelLabel?: string;
    destructive?: boolean;
    busy?: boolean;
    error?: string | null;
    confirmDisabled?: boolean;
    confirmDisabledReason?: string | null;
  }>(),
  {
    open: false,
    title: 'Confirm',
    message: '',
    confirmLabel: 'Confirm',
    cancelLabel: 'Cancel',
    destructive: false,
    busy: false,
    error: null,
    confirmDisabled: false,
    confirmDisabledReason: null,
  },
);

const emit = defineEmits<{
  'update:open': [open: boolean];
  confirm: [];
  cancel: [];
}>();

function requestCancel(): void {
  if (props.busy) return;
  emit('cancel');
  emit('update:open', false);
}

function onOpen(open: boolean): void {
  if (!open) {
    requestCancel();
    return;
  }
  emit('update:open', true);
}

function confirm(): void {
  if (props.busy || props.confirmDisabled) return;
  emit('confirm');
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="open"
    :title="title"
    :closable="!busy"
    :dismissible="!busy"
    @update:open="onOpen"
  >
    <template #body>
      <div class="flex flex-col gap-3 p-3">
        <p v-if="message" class="text-sm text-default whitespace-pre-line">{{ message }}</p>
        <slot />
        <UAlert
          v-if="error"
          color="error"
          variant="subtle"
          :title="error"
          role="alert"
        />
        <p
          v-if="confirmDisabledReason"
          data-confirm-dialog-reason
          class="text-sm text-muted"
          role="status"
        >
          {{ confirmDisabledReason }}
        </p>
      </div>
    </template>
    <template #footer>
      <ContainerFooter>
        <UButton
          data-confirm-dialog-cancel
          :label="cancelLabel"
          color="neutral"
          variant="ghost"
          :disabled="busy"
          @click="requestCancel"
         class="touch-target touch-square"/>
        <UButton
          data-confirm-dialog-confirm
          :color="destructive ? 'error' : 'primary'"
          :disabled="busy || confirmDisabled"
          :aria-busy="busy ? 'true' : undefined"
          class="touch-target touch-square whitespace-nowrap"
          @click="confirm"
        >
          <span class="relative inline-flex items-center justify-center">
            <span :class="{ 'opacity-0': busy }">{{ confirmLabel }}</span>
            <UIcon
              v-if="busy"
              :name="icons.loading"
              class="absolute size-4 animate-spin"
              aria-hidden="true"
            />
          </span>
        </UButton>
      </ContainerFooter>
    </template>
  </DialogContainer>
</template>
