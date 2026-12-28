<script setup lang="ts">
// Mounted once in App.vue over the logout store: the question before unsent
// work is lost, the warning before the log out after inactivity, and the cover
// over the profile's content once its time is up. Also notes that this window
// is in use while such a time limit is on.
import { computed, onScopeDispose, watch } from 'vue';
import { useEventListener } from '@vueuse/core';
import UButton from '@nuxt/ui/components/Button.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import { useLogoutStore, useSessionStore } from '@/stores';

const logout = useLogoutStore();
const session = useSessionStore();
logout.listenToPeers();

const message = computed(() => `This would be lost: ${(logout.question ?? []).join(', ')}.`);
const seconds = computed(() => Math.max(0, Math.ceil((logout.timeLeft ?? 0) / 1000)));

let timer: ReturnType<typeof setInterval> | undefined;
watch(
  () => logout.limit > 0,
  (on) => {
    clearInterval(timer);
    timer = on ? setInterval(logout.tick, 1000) : undefined;
  },
  { immediate: true },
);
onScopeDispose(() => clearInterval(timer));

useEventListener(
  window,
  ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchmove'],
  () => logout.noteActivity(),
  { capture: true, passive: true },
);
useEventListener(document, 'visibilitychange', logout.tick);

async function logOutNow(): Promise<void> {
  logout.stay();
  await logout.logOut();
}
</script>

<template>
  <ConfirmDialog
    v-if="logout.question"
    open
    title="Log out and lose this?"
    :message="message"
    confirm-label="Log out anyway"
    cancel-label="Stay"
    destructive
    data-logout-question
    @confirm="logout.answer(true)"
    @cancel="logout.answer(false)"
  />
  <DialogContainer
    v-if="logout.warning && !logout.over"
    mode="modal"
    open
    title="Still there?"
    :closable="false"
    :dismissible="false"
  >
    <template #body>
      <p data-idle-warning class="p-3 text-sm text-default">
        Nobody used the app for a while. {{ session.displayName }} is logged out in
        <span class="tabular-nums">{{ seconds }}</span> {{ seconds === 1 ? 'second' : 'seconds' }}, and the data is
        removed from this browser. Unsaved changes are lost.
      </p>
    </template>
    <template #footer>
      <!-- Stay comes first, so it has the focus: a stray Enter must not log out. -->
      <div class="flex flex-row-reverse flex-wrap gap-2 border-t border-default p-2">
        <UButton label="Stay logged in" class="touch-target" data-idle-stay @click="logout.stay()" />
        <UButton
          label="Log out now"
          color="neutral"
          variant="ghost"
          class="touch-target"
          data-idle-logout-now
          @click="logOutNow"
        />
      </div>
    </template>
  </DialogContainer>
  <Teleport v-if="logout.over" to="body">
    <div
      data-idle-over
      role="status"
      class="pointer-events-auto fixed inset-0 z-50 flex flex-col items-center justify-center gap-3 bg-default"
    >
      <UProgress class="w-48" />
      <p class="text-sm text-muted">Logging out...</p>
    </div>
  </Teleport>
</template>
