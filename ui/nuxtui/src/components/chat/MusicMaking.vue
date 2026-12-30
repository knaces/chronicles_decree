<script setup lang="ts">
// New tracks in the player: what the story asked for and nobody made yet, what
// is being made, a track on request, and what happens to a track of this chat.
import { computed, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { icons } from '@/design/icons';
import { OWN_MUSIC_ID } from '@/shared/entity-kinds';
import { COMMON_MOODS, distinctWords, splitTrackTags } from '@/shared/music';
import type { MoodSound } from '@/shared/music';
import { useChatStore, useJobsStore, useLibraryStore, useMusicStore, useSettingsStore } from '@/stores';

const music = useMusicStore();
const chat = useChatStore();
const library = useLibraryStore();
const jobs = useJobsStore();
const settings = useSettingsStore();
onMounted(() => void settings.ensureLoaded());

const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();

const canMake = computed(() => {
  const id = chat.settings?.values?.['music.connection_id'];
  return typeof id === 'string' && id !== '';
});
const wanted = computed(() => music.state?.wanted ?? []);
const making = computed(() => music.state?.making ?? []);

// --- One on request ---------------------------------------------------------------

const moods = computed(() => {
  const { music: set } = (settings.effectiveValues.prompting ?? {}) as { music?: { moods?: MoodSound[] } };
  const known = set?.moods?.length ? set.moods.map((mood) => mood.name) : [...COMMON_MOODS];
  return distinctWords([known, ...music.tracks.map((track) => track.moods)]);
});
const chosen = ref<string | null>(null);
/** Another one of what plays, unless a mood was chosen here. */
const mood = computed(() => {
  const asked = music.now?.play.split(',')[0]?.trim() ?? '';
  return chosen.value ?? moods.value.find((one) => same(one, asked)) ?? moods.value[0] ?? '';
});
const sending = ref(false);
async function make(name: string, words = ''): Promise<void> {
  sending.value = true;
  await music.make(name, words).finally(() => (sending.value = false));
}

const trackJobs = computed(() => library.trackJobs('chat', chat.activeChatId ?? ''));
const running = computed(() => trackJobs.value.filter((job) => job.state === 'queued' || job.state === 'running'));
/** Why the last one did not come, until another is asked for. */
const failure = computed(() => {
  if (music.makeError) return music.makeError;
  const last = [...trackJobs.value].sort((a, b) => b.created_at - a.created_at)[0];
  if (last?.state === 'error') return `No track: ${last.error || 'the music service gave none.'}`;
  return last?.state === 'done' ? (last.attempt_errors?.at(-1)?.message ?? '') : '';
});

// --- The track that plays, when it was made here ------------------------------------

const track = computed(() => {
  const now = music.tracks.find((one) => one.id === music.current?.id);
  return now?.entity_kind === 'chat' ? now : null;
});
const keeping = ref(false);
const categories = ref<string[]>([]);
const busy = ref(false);
watch(() => track.value?.id, () => (keeping.value = false));
const own = computed(() => library.galleryFor('music', OWN_MUSIC_ID));
const categoryWords = computed(() => distinctWords(own.value.assets.map((asset) => splitTrackTags(asset.tags).categories)));

function startKeeping(): void {
  keeping.value = true;
  if (!own.value.loaded) void library.loadEntityMedia('music', OWN_MUSIC_ID);
}
async function act(change: Promise<boolean>): Promise<void> {
  busy.value = true;
  await change.finally(() => (busy.value = false));
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3" data-music-making>
    <div v-if="track" class="flex min-w-0 flex-col gap-2 rounded-md bg-elevated/50 p-2" data-music-made>
      <p class="m-0 text-xs text-muted">Made for this chat, and deleted with it.</p>
      <template v-if="keeping">
        <TagListInput v-model="categories" :suggestions="categoryWords" aria-label="Categories in your music" placeholder="Categories, if you like" data-music-keep-categories />
        <div class="flex flex-wrap gap-2">
          <UButton label="Add" size="xs" :loading="busy" class="touch-target" data-music-keep-save @click="act(music.keep(track, categories))" />
          <UButton label="Cancel" size="xs" color="neutral" variant="ghost" class="touch-target" @click="keeping = false" />
        </div>
      </template>
      <div v-else class="flex flex-wrap gap-2">
        <UButton label="Add to my music" title="Every chat can play it then" size="xs" variant="outline" class="touch-target" data-music-keep @click="startKeeping" />
        <UButton label="Delete track" size="xs" color="error" variant="ghost" :loading="busy" class="touch-target" data-music-drop @click="act(music.drop(track))" />
      </div>
    </div>

    <div v-for="want in wanted" :key="want.mood" class="flex min-w-0 items-center gap-2" data-music-wanted>
      <p class="m-0 min-w-0 flex-1 text-xs wrap-anywhere text-muted">The story asked for {{ want.mood }} music.</p>
      <UButton v-if="canMake" label="Make now" size="xs" variant="outline" :disabled="sending" class="touch-target" data-music-make-wanted @click="make(want.mood, want.words)" />
    </div>
    <p v-if="wanted.length > 0 && !canMake" class="m-0 text-xs text-muted">
      Choose a connection for music in the Sound tab of the chat settings to have it made.
    </p>

    <div v-if="making.length > 0" class="flex min-w-0 items-center gap-2" role="status" data-music-being-made>
      <p class="m-0 min-w-0 flex-1 text-xs wrap-anywhere text-muted">Being made: {{ making.join(', ') }}. You can go on; it plays when it is ready and still fits.</p>
      <UButton v-if="running.length > 0" label="Stop" size="xs" color="neutral" variant="ghost" class="touch-target" @click="running.forEach((job) => jobs.cancelJob(job))" />
    </div>

    <div v-if="canMake" class="flex min-w-0 items-center gap-2">
      <USelect :model-value="mood" :items="moods" size="sm" aria-label="Mood of a new track" class="min-w-0 flex-1" data-music-make-mood @update:model-value="(value) => (chosen = String(value))" />
      <UButton label="Make a track" title="A new one of this mood, for this chat" :icon="icons.draftMessage" size="sm" color="neutral" variant="outline" :loading="sending" class="touch-target" data-music-make @click="make(mood)" />
    </div>
    <p v-if="failure" class="m-0 text-xs text-error" role="alert" data-music-make-error>{{ failure }}</p>
  </div>
</template>
