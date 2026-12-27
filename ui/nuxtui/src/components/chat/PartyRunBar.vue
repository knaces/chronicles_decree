<script setup lang="ts">
// The bar of a party chat above the composer: who writes or comes next, the
// break that is left, and pause, go on and the world's turn. Its settings are
// what slows the members down.
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import { injectViewAvatars } from '@/composables/view-avatars';
import FormField from '@/components/container/FormField.vue';
import { icons } from '@/design/icons';
import { onPageVisibility, pageVisible } from '@/shared/page-visibility';
import { PACE_PICKS, PARTY_WATCH_MS } from '@/shared/party-run';
import { useChatStore, usePartyRunStore } from '@/stores';

const chat = useChatStore();
const party = usePartyRunStore();

const view = computed(() => party.view);
const running = computed(() => party.run !== null && party.run.paused === null);
const failed = computed(() => view.value.state === 'paused' && view.value.reason === 'error');

const avatars = injectViewAvatars();
/** Whoever writes, waits or would be next. */
const who = computed(() => {
  const at = view.value;
  if (!('memberId' in at) || !at.memberId || !at.name || !avatars.value) return null;
  return { name: at.name, src: avatars.value.member(at.memberId) };
});

const status = computed(() => {
  const at = view.value;
  switch (at.state) {
    case 'idle':
      return 'Write something, or let the members start.';
    case 'writing':
      return `${at.name || 'Someone'} is writing${at.pausing ? ', then it pauses' : ''}`;
    case 'choosing':
      return 'Choosing who is next';
    case 'held':
      return `${at.name} waits while you write`;
    case 'gap':
      return `${at.name} is next in ${at.seconds} s`;
    case 'paused':
      switch (at.reason) {
        case 'user':
          return at.name ? `Paused. ${at.name} would be next.` : 'Paused';
        case 'your_turn':
          return at.name ? `Your turn. ${at.name} would be next.` : 'Your turn';
        case 'limit':
          return `Paused after ${party.brakes.replyLimit} replies without you`;
        case 'quiet':
          return 'Nobody has more to say';
        case 'elsewhere':
          return 'Paused: the chat went on somewhere else';
        case 'restart':
          return 'Paused since the app was closed';
        default:
          return `Paused: ${at.error ?? 'a reply failed'}`;
      }
  }
  return '';
});
/** Changes every second: only the rest is announced. */
const announced = computed(() => (view.value.state === 'gap' ? `${view.value.name} is next` : status.value));

const goLabel = computed(() => {
  if (view.value.state === 'idle') return 'Start';
  return view.value.state === 'paused' && view.value.reason === 'your_turn' ? 'Next reply' : 'Go on';
});

const saveError = ref(false);
async function set(change: Parameters<typeof party.setBrakes>[0]): Promise<void> {
  saveError.value = !(await party.setBrakes(change));
}
const setNumber = (key: 'pace' | 'replyLimit', value: number | null | undefined): void => {
  if (typeof value === 'number') void set({ [key]: value });
};

// Nobody writes for an empty room: a visible window keeps the members going.
let timer: ReturnType<typeof setInterval> | undefined;
let unsubscribe = (): void => undefined;
function beat(): void {
  if (pageVisible()) void party.watching();
}
onMounted(() => {
  beat();
  timer = setInterval(beat, PARTY_WATCH_MS);
  unsubscribe = onPageVisibility(beat);
});
onBeforeUnmount(() => {
  clearInterval(timer);
  unsubscribe();
});
</script>

<template>
  <section data-party-run :data-state="view.state" aria-label="Free-form party" class="flex min-w-0 flex-col gap-1 rounded-md border border-default bg-elevated/40 px-2 py-1">
    <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <EntityAvatar v-if="who" :src="who.src" :name="who.name" openable class="size-10" />
      <p data-party-run-status class="m-0 min-w-0 flex-1 basis-40 text-sm wrap-anywhere" :class="failed ? 'text-error' : 'text-toned'" aria-hidden="true">
        {{ status }}
      </p>
      <span class="sr-only" role="status">{{ announced }}</span>
      <div class="flex shrink-0 items-center gap-1">
        <UButton
          v-if="view.state === 'gap'"
          data-party-run-now
          label="Now"
          title="Skip the break"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="party.skipGap()"
        />
        <UButton
          v-if="running"
          data-party-run-pause
          label="Pause"
          :icon="icons.pause"
          :title="party.brakes.cutOnPause ? 'Cuts off the reply being written' : 'The reply being written finishes, then nobody starts a new one'"
          size="xs"
          color="neutral"
          variant="soft"
          class="touch-target"
          @click="party.pause()"
        />
        <UButton
          v-else
          data-party-run-go
          :label="goLabel"
          :icon="icons.play"
          title="Let the members go on"
          size="xs"
          color="primary"
          variant="soft"
          class="touch-target"
          @click="party.resume()"
        />
        <UButton
          data-party-run-world
          label="World reacts"
          :icon="icons.globe"
          :disabled="chat.isGenerating"
          :title="chat.isGenerating ? 'Wait until the running reply is done' : 'The world around you changes now, in one short reply'"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="party.worldReacts()"
        />
        <UPopover :content="{ side: 'top', align: 'end' }">
          <UButton
            data-party-run-settings
            :icon="icons.settings"
            aria-label="Pace of the party"
            title="Pace, limit and pause"
            size="xs"
            square
            color="neutral"
            variant="ghost"
            class="touch-target touch-square justify-center"
          />
          <template #content>
            <div data-party-run-brakes class="flex w-80 max-w-[calc(100vw-2rem)] flex-col gap-3 p-3">
              <FormField
                label="Break after each reply"
                name="party-chat-pace"
                help="Times the time it takes to read the reply, so a long one leaves you more time. 0 is no break."
              >
                <div class="flex flex-wrap items-center gap-1">
                  <UButton
                    v-for="pick in PACE_PICKS"
                    :key="pick.label"
                    :data-party-pace="pick.value"
                    :label="pick.label"
                    :aria-pressed="party.brakes.pace === pick.value"
                    size="xs"
                    :color="party.brakes.pace === pick.value ? 'primary' : 'neutral'"
                    :variant="party.brakes.pace === pick.value ? 'soft' : 'outline'"
                    class="touch-target"
                    :disabled="party.brakes.waitForMe"
                    @click="set({ pace: pick.value })"
                  />
                  <UInputNumber
                    data-party-pace-number
                    aria-label="Break, times the reading time"
                    :model-value="party.brakes.pace"
                    :min="0"
                    :step="0.25"
                    :step-snapping="false"
                    :disabled="party.brakes.waitForMe"
                    class="w-28"
                    @update:model-value="setNumber('pace', $event)"
                  />
                </div>
              </FormField>
              <USwitch
                data-party-wait-for-me
                label="Wait for me after each reply"
                description="The next one writes when you press Next reply or send a message."
                :model-value="party.brakes.waitForMe"
                @update:model-value="set({ waitForMe: $event === true })"
              />
              <FormField label="Replies without you" name="party-chat-limit" help="Then the members pause until you write or let them go on.">
                <UInputNumber
                  data-party-limit
                  :model-value="party.brakes.replyLimit"
                  :min="1"
                  class="w-28"
                  @update:model-value="setNumber('replyLimit', $event)"
                />
              </FormField>
              <USwitch
                data-party-cut-on-pause
                label="Pause cuts the reply off"
                description="Off: the reply being written finishes first. Stop always cuts it off and keeps what is written."
                :model-value="party.brakes.cutOnPause"
                @update:model-value="set({ cutOnPause: $event === true })"
              />
              <p v-if="saveError" class="m-0 text-meta text-error" role="alert">
                {{ chat.error?.message ?? 'The setting could not be saved.' }}
              </p>
            </div>
          </template>
        </UPopover>
      </div>
    </div>
    <UProgress v-if="view.state === 'gap'" data-party-run-gap :model-value="view.done" size="2xs" aria-label="Break before the next reply" />
    <p v-if="party.worldError" data-party-run-world-error class="m-0 text-meta text-error" role="alert">{{ party.worldError }}</p>
  </section>
</template>
