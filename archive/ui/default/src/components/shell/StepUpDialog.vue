<script setup lang="ts">
// Global step-up prompt: bound to the session store. Opens when a step-up
// protected call hits 403 step_up_required; submit verifies and resolves all
// waiting callers, cancel/close resolves them false.
import { nextTick, ref, watch } from 'vue';
import type { ComponentPublicInstance } from 'vue';
import { Button, Dialog, Message, Password } from 'openvue';
import { useSessionStore } from '@/stores';

const session = useSessionStore();
const password = ref('');
const passwordRef = ref<ComponentPublicInstance | null>(null);

function focusPassword(): void {
  const root = passwordRef.value?.$el as unknown;
  if (root instanceof Element) {
    const input = root.querySelector('input');
    input?.focus();
  }
}

watch(
  () => session.stepUpOpen,
  (open) => {
    if (open) {
      void nextTick(() => focusPassword());
      return;
    }
    password.value = '';
  },
  { immediate: true },
);

async function submit(): Promise<void> {
  if (session.stepUpBusy) return;
  if (session.stepUpPasswordRequired && password.value.length === 0) return;
  await session.submitStepUp(password.value);
}

function cancel(): void {
  if (session.stepUpBusy) return;
  session.cancelStepUp();
}

function onVisible(value: boolean): void {
  if (value) return;
  if (session.stepUpBusy) return;
  session.cancelStepUp();
}
</script>

<template>
  <Dialog
    :visible="session.stepUpOpen"
    modal
    header="Verify your session"
    :closable="!session.stepUpBusy"
    :closeOnEscape="!session.stepUpBusy"
    :style="{ width: 'min(28rem, 92vw)' }"
    @update:visible="onVisible"
  >
    <form class="u-col u-gap-3" novalidate @submit.prevent="submit" @keydown.enter.prevent="submit">
      <p style="margin: 0">Verify your session to continue.</p>
      <p class="u-muted" style="margin: 0">
        Your session needs password verification before this action can complete.
      </p>
      <p v-if="!session.stepUpPasswordRequired" class="u-muted" style="margin: 0">
        This account has no password set; leave the field empty and verify to continue.
      </p>
      <div class="u-col u-gap-1">
        <label for="step-up-password">Password</label>
        <Password
          ref="passwordRef"
          v-model="password"
          inputId="step-up-password"
          name="step-up-password"
          :feedback="false"
          toggleMask
          :disabled="session.stepUpBusy"
          :inputProps="{ autocomplete: 'current-password' }"
          style="width: 100%"
        />
      </div>
      <Message v-if="session.stepUpError" severity="error" :closable="false" role="alert">
        {{ session.stepUpError.message }}
      </Message>
      <div class="u-flex u-gap-2" style="justify-content: flex-end">
        <Button
          type="button"
          label="Cancel"
          severity="secondary"
          text
          :disabled="session.stepUpBusy"
          @click="cancel"
        />
        <Button
          type="submit"
          label="Verify"
          :loading="session.stepUpBusy"
          :disabled="
            session.stepUpBusy || (session.stepUpPasswordRequired && password.length === 0)
          "
        />
      </div>
    </form>
  </Dialog>
</template>
