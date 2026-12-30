<script setup lang="ts">
// The one pause and go-on of a party chat, next to Send and on Ctrl+Space. It
// leaves the cursor where it is, so it can be pressed in the middle of a sentence.
import { computed } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { formatKeyCombo, modalDialogOpen, shortcutKeys } from '@/app/hotkeys';
import { useHotkeys } from '@/composables/hotkeys';
import { icons } from '@/design/icons';
import { usePartyRunStore } from '@/stores';

const props = defineProps<{ compact?: boolean }>();
const party = usePartyRunStore();

/** Without anyone who may speak there is nothing to start; the bar says why. */
const nobody = computed(() => !party.running && party.view.state === 'nobody');

const label = computed(() => {
  if (party.running) return 'Pause';
  if (party.view.state === 'idle' || nobody.value) return 'Start';
  return party.view.state === 'paused' && party.view.reason === 'your_turn' ? 'Next reply' : 'Go on';
});
const title = computed(() => {
  const does = !party.running
    ? 'Let the members go on'
    : party.brakes.cutOnPause
      ? 'Pause: cuts off the reply being written'
      : 'Pause: the reply being written finishes, then nobody starts a new one';
  return `${does} (${formatKeyCombo(shortcutKeys('chat.partyPause'))})`;
});

useHotkeys(
  {
    'chat.partyPause': (event) => {
      // Held down it still types nothing, and switches once.
      if (!event.repeat && !nobody.value) void party.toggle();
      return true;
    },
  },
  { scope: 'chat', enabled: () => !modalDialogOpen() },
);
</script>

<template>
  <UButton
    type="button"
    data-party-run-toggle
    :data-running="party.running"
    :label="props.compact ? undefined : label"
    :aria-label="label"
    :icon="party.running ? icons.pause : icons.play"
    :title="title"
    :disabled="nobody"
    size="sm"
    :color="party.running ? 'neutral' : 'primary'"
    :variant="party.running ? 'outline' : 'soft'"
    class="touch-target touch-square justify-center whitespace-nowrap"
    @mousedown.prevent
    @click="party.toggle()"
  />
</template>
