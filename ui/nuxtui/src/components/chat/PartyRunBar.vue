<script setup lang="ts">
// The bar of a party chat above the composer: who writes or comes next, the
// break that is left, and the world's turn. Its settings are what slows the
// members down. Pause and go on are next to Send (`PartyPauseButton.vue`).
import { computed, onBeforeUnmount, onMounted, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import EntityAvatar from '@/components/media/EntityAvatar.vue';
import { injectViewAvatars } from '@/composables/view-avatars';
import { useChatPanelToggle } from '@/components/chat/chat-panel-drawer';
import FormField from '@/components/container/FormField.vue';
import { icons } from '@/design/icons';
import { onPageVisibility, pageVisible } from '@/shared/page-visibility';
import { PARTY_WATCH_MS, READING_SPEED_PICKS } from '@/shared/party-run';
import { useChatStore, usePartyRunStore } from '@/stores';

const chat = useChatStore();
const party = usePartyRunStore();

const view = computed(() => party.view);
const failed = computed(() => view.value.state === 'paused' && view.value.reason === 'error');

const { showPanel } = useChatPanelToggle();
const openParty = (event: Event): void => {
  if (party.chatId) showPanel(party.chatId, 'chat.party', event.currentTarget as HTMLElement);
};
const noMembers = computed(() => chat.party?.members.length === 0);
const worldTitle = computed(() => {
  if (noMembers.value) return 'Add someone to the party first: the world reacts to them';
  return chat.isGenerating ? 'Wait until the running reply is done' : 'The world around you changes now, in one short reply';
});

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
    case 'nobody':
      if (at.why === 'asked_only') return 'All triggers are off: they reply only with Reply now';
      return at.why === 'empty' ? 'Nobody is in the party yet' : 'Everyone in the party is muted';
    case 'idle':
      return 'Write something, or let the members start.';
    case 'writing':
      return `${at.name || 'Someone'} is writing${at.pausing ? ', then it pauses' : ''}`;
    case 'choosing':
      return 'Choosing who is next';
    case 'held':
      return `${at.name} waits while you write`;
    case 'voice':
      return `${at.name} is next, after the voice`;
    case 'gap':
      return `${at.name} is next in ${at.seconds} s`;
    case 'paused':
      switch (at.reason) {
        case 'user':
          if (!at.name) return 'Paused';
          return at.seconds > 0 ? `Paused. ${at.name} is next, ${at.seconds} s after you go on.` : `Paused. ${at.name} would be next.`;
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

const saveError = ref(false);
async function set(change: Parameters<typeof party.setBrakes>[0]): Promise<void> {
  saveError.value = !(await party.setBrakes(change));
}
const setNumber = (key: 'readingSpeed' | 'replyLimit', value: number | null | undefined): void => {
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
          v-if="view.state === 'gap' || view.state === 'voice'"
          data-party-run-now
          label="Now"
          :title="view.state === 'voice' ? 'Do not wait for the voice' : 'Skip the break'"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target"
          @click="party.skipGap()"
        />
        <UButton
          v-if="view.state === 'nobody'"
          data-party-run-open
          :label="view.why === 'empty' ? 'Add someone' : 'Open the party'"
          :icon="view.why === 'empty' ? icons.plus : icons.users"
          size="xs"
          color="primary"
          variant="soft"
          class="touch-target"
          @click="openParty"
        />
        <UButton
          data-party-run-world
          label="World reacts"
          :icon="icons.globe"
          :disabled="chat.isGenerating || noMembers"
          :title="worldTitle"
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
                label="Reading speed, words a minute"
                name="party-chat-reading-speed"
                help="Words a minute. The next reply starts when you had time to read the last one, counted from its first words."
              >
                <div class="flex flex-wrap items-center gap-1">
                  <UButton
                    v-for="pick in READING_SPEED_PICKS"
                    :key="pick.value"
                    :data-party-speed="pick.value"
                    :label="pick.label"
                    :aria-pressed="party.brakes.readingSpeed === pick.value"
                    size="xs"
                    :color="party.brakes.readingSpeed === pick.value ? 'primary' : 'neutral'"
                    :variant="party.brakes.readingSpeed === pick.value ? 'soft' : 'outline'"
                    class="touch-target"
                    :disabled="party.brakes.waitForMe"
                    @click="set({ readingSpeed: pick.value })"
                  />
                  <UInputNumber
                    data-party-speed-number
                    aria-label="Reading speed in words a minute, 0 is no break"
                    :model-value="party.brakes.readingSpeed"
                    :min="0"
                    :step="10"
                    :step-snapping="false"
                    :disabled="party.brakes.waitForMe"
                    class="w-28"
                    @update:model-value="setNumber('readingSpeed', $event)"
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
