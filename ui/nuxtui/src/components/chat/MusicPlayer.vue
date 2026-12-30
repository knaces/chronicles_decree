<script setup lang="ts">
// The player of the open chat: what sounds, the moods to choose from, and who
// chooses. Stands in a popover of the composer.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USlider from '@nuxt/ui/components/Slider.vue';
import FormField from '@/components/container/FormField.vue';
import MusicMaking from './MusicMaking.vue';
import CategoryPicker from '@/components/library/CategoryPicker.vue';
import { icons } from '@/design/icons';
import { MUSIC_MODE_OPTIONS, distinctWords, storyChooses } from '@/shared/music';
import { useChatStore, useMusicStore } from '@/stores';

const emit = defineEmits<{ close: [] }>();

const music = useMusicStore();
const chat = useChatStore();

const moods = computed(() => distinctWords(music.tracks.map((track) => track.moods)));
/** The mood that plays, by hand or by the story. */
const asked = computed(() => music.now?.play.toLowerCase() ?? '');
const isAsked = (mood: string): boolean => asked.value.split(',').some((word) => word.trim() === mood.toLowerCase());

const STATUS: Partial<Record<typeof music.status, string>> = {
  muted: 'All sound is muted. Press play to turn it on.',
  paused: 'Paused',
  blocked: 'Press play: the browser waits for a press before it makes a sound.',
  elsewhere: 'Plays in another window. Press play to hear it here.',
};
const line = computed(() => {
  if (music.current) return STATUS[music.status] ?? music.current.moods.join(', ');
  if (music.mode === 'off') return music.tracks.length > 0 ? 'Choose a mood to switch the music on.' : '';
  if (music.now?.play === 'none') return 'Silence, until another mood is chosen.';
  return storyChooses(music.mode) ? 'Waits for a mood from the story. You can choose one too.' : 'Choose a mood.';
});

const saving = ref(false);
async function save(change: Promise<unknown>): Promise<void> {
  saving.value = true;
  await change.finally(() => (saving.value = false));
}
</script>

<template>
  <section data-music-player aria-label="Music" class="flex w-80 max-w-[calc(100vw-1rem)] min-w-0 flex-col gap-3 overflow-y-auto overscroll-contain p-3">
    <div class="flex min-w-0 items-start gap-2">
      <div class="min-w-0 flex-1">
        <p data-music-track class="m-0 text-sm font-medium wrap-anywhere text-highlighted">{{ music.current?.name || 'Music' }}</p>
        <p v-if="line" data-music-line class="m-0 text-xs wrap-anywhere text-muted" role="status">{{ line }}</p>
      </div>
      <UButton
        :icon="icons.close"
        size="xs"
        color="neutral"
        variant="ghost"
        square
        class="touch-target touch-square"
        aria-label="Close the player"
        title="Close"
        @click="emit('close')"
      />
    </div>

    <div v-if="music.current" class="flex min-w-0 items-center gap-1">
      <UButton
        :icon="icons.skipBack"
        size="sm"
        color="neutral"
        variant="ghost"
        square
        class="touch-target touch-square"
        aria-label="Back to the start, or to the track before"
        title="Back"
        data-music-back
        @click="music.back()"
      />
      <UButton
        :icon="music.status === 'playing' ? icons.pause : icons.play"
        size="sm"
        square
        class="touch-target touch-square"
        :aria-label="music.status === 'playing' ? 'Pause the music' : 'Play the music'"
        :title="music.status === 'playing' ? 'Pause' : 'Play'"
        data-music-toggle
        @click="music.toggle()"
      />
      <UButton
        :icon="icons.skipForward"
        size="sm"
        color="neutral"
        variant="ghost"
        square
        class="touch-target touch-square"
        aria-label="Next track of this mood"
        :title="music.fitting.length > 1 ? 'Next track of this mood' : 'This mood has one track'"
        :disabled="music.fitting.length < 2"
        data-music-next
        @click="music.next()"
      />
      <USlider
        v-if="music.volumeWorks"
        v-model="music.volume"
        :min="0"
        :max="1"
        :step="0.01"
        size="sm"
        class="mx-2 min-w-0 flex-1"
        aria-label="Volume of the music"
        data-music-volume
      />
      <p v-else class="m-0 min-w-0 flex-1 text-xs text-muted">Use the volume buttons of this device.</p>
    </div>

    <div v-if="moods.length > 0" role="group" aria-label="Moods" class="flex min-w-0 flex-wrap gap-1.5" data-music-moods>
      <UButton
        v-for="mood in moods"
        :key="mood"
        :label="mood"
        size="xs"
        :color="isAsked(mood) ? 'primary' : 'neutral'"
        :variant="isAsked(mood) ? 'soft' : 'outline'"
        :aria-pressed="isAsked(mood)"
        class="touch-target max-w-full rounded-full"
        :data-music-mood="mood"
        @click="music.pick(mood)"
      />
      <UButton
        v-if="music.mode !== 'off'"
        label="Silence"
        size="xs"
        :color="asked === 'none' ? 'primary' : 'neutral'"
        :variant="asked === 'none' ? 'soft' : 'ghost'"
        :aria-pressed="asked === 'none'"
        class="touch-target rounded-full"
        data-music-mood="none"
        @click="music.pick('none')"
      />
    </div>
    <p v-else data-music-empty class="m-0 text-sm text-muted">
      <template v-if="music.tracks.length > 0">The tracks here have no mood yet.</template>
      <template v-else>No tracks for this chat yet.</template>
      Add tracks and their moods in the
      <RouterLink to="/library/music" class="text-primary underline" @click="emit('close')">library</RouterLink>
      or in the Gallery tab of the universe.
    </p>
    <p v-if="chat.commandError" class="m-0 text-xs text-error" role="alert">{{ chat.commandError.message }}</p>

    <MusicMaking v-if="music.mode !== 'off'" />

    <FormField
      label="Who chooses the music"
      help="The story chooses when a reply names a mood: by the feeling of the reply, or by a music tag that a card or the promptbook entry Music trigger asks for. What you choose plays until the story names the next mood. With new tracks, a mood that has none is made by the music connection."
    >
      <USelect
        :model-value="music.mode"
        :items="MUSIC_MODE_OPTIONS"
        :disabled="saving"
        class="w-full"
        data-music-mode
        @update:model-value="(value) => save(music.setMode(String(value)))"
      />
    </FormField>
    <CategoryPicker
      :model-value="music.state?.categories ?? []"
      :disabled="saving"
      help="Which of your own tracks this chat plays. Tracks of the universe always count."
      @update:model-value="(value) => save(music.setCategories(value))"
    />
  </section>
</template>
