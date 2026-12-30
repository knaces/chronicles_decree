<script setup lang="ts">
// Global step-up prompt rendered through OverlayHost's useOverlay stack: bound
// to session.stepUpOpen; validation/submit delegate to the session store
// (single owner); cancel/close resolves waiters false; "Use a different
// account" shares the AuthView sign-out flow (which cancels step-up).
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useStepUpAccountSwitch } from '@/composables/use-step-up-account';
import { isInteractiveTarget, shortcutBlocked } from '@/app/hotkeys';
import { plainConnectionError, throttleRetryMessage } from '@/stores/helpers';
import { useSessionStore } from '@/stores';

const props = withDefaults(defineProps<{ open?: boolean }>(), { open: false });
const emit = defineEmits<{ 'update:open': [open: boolean] }>();

const session = useSessionStore();
const {
  submitting: accountSwitching,
  error: accountSwitchError,
  useDifferentAccount: switchAccount,
  clearError: clearAccountSwitchError,
} = useStepUpAccountSwitch();
const password = ref('');

const busy = computed(
  () =>
    session.stepUpBusy === true ||
    session.loading === true ||
    accountSwitching.value,
);

const displayError = computed(() => {
  const error = session.stepUpError;
  if (error) return throttleRetryMessage(error) ?? plainConnectionError(error);
  return accountSwitchError.value ?? null;
});

watch(
  () => props.open,
  (open) => {
    if (!open) password.value = '';
  },
);

watch(password, () => {
  if (accountSwitchError.value) clearAccountSwitchError();
  if (session.stepUpError) session.clearStepUpError();
});

async function submit(): Promise<void> {
  if (busy.value) return;
  await session.submitStepUp(password.value);
}

function cancel(): void {
  if (busy.value) return;
  session.cancelStepUp();
  emit('update:open', false);
}

async function useDifferentAccount(): Promise<void> {
  if (busy.value) return;
  await switchAccount();
}

function onOpen(open: boolean): void {
  emit('update:open', open);
  if (!open && !busy.value) session.cancelStepUp();
}

function onFormKeydown(event: KeyboardEvent): void {
  if (shortcutBlocked(event, 'Enter')) return;
  if (isInteractiveTarget(event.target)) return;
  event.preventDefault();
  void submit();
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="open"
    title="Verify your session"
    :closable="!busy"
    :dismissible="!busy"
    @update:open="onOpen"
  >
    <template #body>
      <form
        class="flex flex-col gap-3 p-3"
        novalidate
        @submit.prevent="submit"
        @keydown="onFormKeydown"
      >
        <p class="text-sm text-default">Verify your session to continue.</p>
        <p class="text-sm text-muted">
          Your session needs password verification before this action can complete.
        </p>
        <p
          v-if="!session.stepUpPasswordRequired"
          data-step-up-passwordless
          class="text-sm text-muted"
        >
          This account has no password set; leave the field empty and verify to continue.
        </p>
        <UInput
          v-model="password"
          type="password"
          name="step-up-password"
          autocomplete="current-password"
          placeholder="Password"
          aria-label="Password"
          :disabled="busy"
        />
        <UAlert
          v-if="displayError"
          data-step-up-error
          color="error"
          variant="subtle"
          :title="displayError"
          role="alert"
        />
      </form>
    </template>
    <template #footer>
      <div class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2">
        <UButton
          data-step-up-different-account
          label="Use a different account"
          color="neutral"
          variant="ghost"
          :loading="accountSwitching"
          :disabled="busy"
          class="me-auto touch-target touch-square"
          @click="useDifferentAccount"
        />
        <UButton
          data-step-up-cancel
          label="Cancel"
          color="neutral"
          variant="ghost"
          :disabled="busy"
          @click="cancel"
          class="touch-target touch-square"
        />
        <UButton
          data-step-up-verify
          label="Verify"
          :loading="session.stepUpBusy"
          :disabled="busy"
          @click="submit"
          class="touch-target touch-square"
        />
      </div>
    </template>
  </DialogContainer>
</template>
