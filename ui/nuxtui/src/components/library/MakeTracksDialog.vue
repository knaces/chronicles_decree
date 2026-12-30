<script setup lang="ts">
// Has tracks made for a universe or the user's own music: say what is wanted,
// read and change the prompts, then hear each finished track and keep it or
// throw it away. Closing it stops nothing; the store goes on (stores/trackMaker).
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormField from '@/components/container/FormField.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { icons } from '@/design/icons';
import type { TrackKind } from '@/shared/entity-kinds';
import { useLibraryStore, useMusicStore, useSettingsStore, useTrackMakerStore } from '@/stores';
import type { MadeTrack } from '@/stores';

const props = defineProps<{
  kind: TrackKind;
  ownerId: string;
  moodWords: readonly string[];
  categoryWords: readonly string[];
}>();
const open = defineModel<boolean>('open', { required: true });

const MOST_AT_ONCE = 20;

const library = useLibraryStore();
const maker = useTrackMakerStore();
const music = useMusicStore();
const settings = useSettingsStore();
const loaded = ref(false);
onMounted(() => settings.ensureLoaded().then(() => (loaded.value = true)));

const own = computed(() => props.kind === 'music');
const owner = computed(() => (own.value ? null : props.ownerId));
const shop = computed(() => maker.workshop(owner.value));

const words = ref('');
const moods = ref<string[]>([]);
const count = ref(1);
const wish = computed(() => ({ words: words.value, moods: moods.value, count: count.value }));
const canWrite = computed(() => (words.value.trim() !== '' || moods.value.length > 0) && !shop.value.writing);

const categories = ref<string[]>([]);
const seconds = ref<number | null>(null);
const chosen = ref<string | null>(null);
const connectionId = computed(() => chosen.value ?? maker.defaultConnection ?? maker.connections[0]?.id ?? null);
const connectionItems = computed(() => maker.connections.map((entry) => ({ label: entry.name || entry.model, value: entry.id })));
const usual = computed(() => {
  const length = maker.connections.find((entry) => entry.id === connectionId.value)?.options?.seconds;
  return typeof length === 'number' ? `${length}` : 'Auto';
});

const sending = ref(false);
const canMake = computed(
  () => shop.value.prompts.length > 0 && shop.value.prompts.every((one) => one.prompt.trim() !== '') && connectionId.value !== null && !sending.value,
);
async function make(): Promise<void> {
  if (!canMake.value) return;
  sending.value = true;
  await maker.make(owner.value, { categories: own.value ? categories.value : [], seconds: seconds.value, connectionId: connectionId.value });
  sending.value = false;
}

const STATE_WORDS: Record<MadeTrack['state'], string> = { waiting: 'Waits', making: 'Is being made', done: 'Ready', failed: 'Failed' };
const throwError = ref('');
async function throwAway(track: MadeTrack): Promise<void> {
  if (music.listening === track.assetId) music.stopListening();
  await library.loadEntityMedia(props.kind, props.ownerId);
  const gallery = library.galleryFor(props.kind, props.ownerId);
  const asset = gallery.assets.find((one) => one.id === track.assetId);
  const gone = !asset || (await library.deleteEntityMedia(props.kind, props.ownerId, asset.id, asset.revision));
  throwError.value = gone ? '' : (library.galleryFor(props.kind, props.ownerId).error?.message ?? 'The track could not be deleted.');
  if (gone) maker.settle(owner.value, track);
}
</script>

<template>
  <DialogContainer v-model:open="open" mode="modal" title="Make tracks" wide>
    <template #body>
      <div data-make-tracks class="flex min-w-0 flex-col gap-4 p-3">
        <UAlert
          v-if="loaded && maker.connections.length === 0"
          data-make-tracks-no-connection
          color="info"
          variant="subtle"
          title="No connection makes music yet"
          description="Add one of the type Music in Connections, for a cloud service or for KoboldCpp on your computer."
        >
          <template #actions>
            <UButton label="Open Connections" to="/connections" size="xs" color="neutral" variant="outline" class="touch-target" @click="open = false" />
          </template>
        </UAlert>

        <section v-if="shop.made.length > 0" aria-labelledby="make-tracks-made" class="flex min-w-0 flex-col gap-2">
          <h3 id="make-tracks-made" class="m-0 text-sm font-semibold text-highlighted">Your new tracks</h3>
          <p class="m-0 text-xs text-muted">They are made one after the other, also while this window is closed. A finished one is in the list at once.</p>
          <ul class="m-0 flex min-w-0 list-none flex-col gap-1 p-0">
            <li
              v-for="track in shop.made"
              :key="track.key"
              :data-made-track="track.state"
              class="flex min-w-0 flex-wrap items-center gap-2 rounded-md border border-default px-2 py-1.5"
            >
              <UButton
                v-if="track.assetId"
                :icon="music.listening === track.assetId ? icons.stop : icons.play"
                size="sm"
                color="neutral"
                variant="ghost"
                square
                class="touch-target touch-square"
                :aria-label="music.listening === track.assetId ? `Stop ${track.name}` : `Play ${track.name}`"
                @click="music.listen(kind, ownerId, track.assetId)"
              />
              <UIcon v-else-if="track.state !== 'failed'" :name="icons.loading" class="size-4 shrink-0 text-muted" :class="track.state === 'making' ? 'animate-spin' : ''" />
              <span class="min-w-0 flex-1 basis-32 text-sm wrap-anywhere">
                <span class="font-medium text-highlighted">{{ track.name }}</span>
                <span class="ms-2 text-xs" :class="track.state === 'failed' ? 'text-error' : 'text-muted'" role="status">{{ track.error || STATE_WORDS[track.state] }}</span>
              </span>
              <template v-if="track.state === 'done'">
                <UButton label="Keep" size="xs" class="touch-target" data-made-keep @click="maker.settle(owner, track)" />
                <UButton label="Throw away" size="xs" color="error" variant="outline" class="touch-target" data-made-drop @click="throwAway(track)" />
              </template>
              <UButton v-else-if="track.state === 'failed'" label="Dismiss" size="xs" color="neutral" variant="ghost" class="touch-target" @click="maker.settle(owner, track)" />
              <UButton v-else label="Stop" size="xs" color="neutral" variant="outline" class="touch-target" data-made-stop @click="maker.stop(owner, track)" />
            </li>
          </ul>
          <p v-if="throwError" class="m-0 text-xs text-error" role="alert">{{ throwError }}</p>
        </section>

        <section aria-labelledby="make-tracks-wish" class="flex min-w-0 flex-col gap-3">
          <h3 id="make-tracks-wish" class="m-0 text-sm font-semibold text-highlighted">What you want</h3>
          <FormField label="How should it sound?" help="The kind of music, instruments, a place or a time. Moods alone are enough too.">
            <UTextarea v-model="words" :rows="2" autoresize :maxrows="8" placeholder="Such as medieval folk for a quiet village, lute and flute" class="w-full" data-make-words />
          </FormField>
          <div class="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
            <FormField label="Moods" help="When the story or you ask for one of these, its track may play. With several, the tracks are shared out among them." class="min-w-0 flex-1 basis-52">
              <TagListInput v-model="moods" :suggestions="moodWords" aria-label="Moods" placeholder="Such as calm" data-make-moods />
            </FormField>
            <FormField label="How many">
              <UInputNumber v-model="count" :min="1" :max="MOST_AT_ONCE" aria-label="How many" class="w-28" data-make-count />
            </FormField>
          </div>
          <div class="flex min-w-0 flex-wrap items-center gap-2">
            <UButton
              label="Write the prompts with AI"
              title="One call to the model of guided add"
              :icon="icons.draftMessage"
              size="sm"
              :loading="shop.writing"
              :disabled="!canWrite"
              class="touch-target"
              data-make-write
              @click="maker.writePrompts(owner, wish)"
            />
            <UButton
              label="Simple prompts"
              title="Your words with the sound of each mood from Settings > Prompts. No call."
              size="sm"
              color="neutral"
              variant="outline"
              :disabled="!canWrite"
              class="touch-target"
              data-make-plain
              @click="maker.plainPrompts(owner, wish)"
            />
          </div>
        </section>

        <UAlert v-if="shop.error" color="error" variant="subtle" :title="shop.error" role="alert" data-make-error />

        <section v-if="shop.prompts.length > 0" aria-labelledby="make-tracks-prompts" class="flex min-w-0 flex-col gap-3">
          <h3 id="make-tracks-prompts" class="m-0 text-sm font-semibold text-highlighted">The prompts</h3>
          <p class="m-0 text-xs text-muted">Sent exactly as written here. Nothing is made before you press Make.</p>
          <div
            v-for="(one, at) in shop.prompts"
            :key="one.key"
            :data-track-prompt="at"
            class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-2"
          >
            <!-- On a phone the moods take a line of their own. -->
            <div class="flex min-w-0 flex-wrap items-start gap-2 sm:flex-nowrap">
              <UInput v-model="one.name" :aria-label="`Name of track ${at + 1}`" placeholder="Name" class="min-w-0 flex-1" />
              <TagListInput v-model="one.moods" :suggestions="moodWords" :aria-label="`Moods of track ${at + 1}`" :placeholder="one.moods.length > 0 ? '' : 'Moods'" class="order-last min-w-0 basis-full sm:order-none sm:flex-1 sm:basis-0" />
              <UButton
                :icon="icons.trash"
                size="sm"
                color="neutral"
                variant="ghost"
                square
                class="touch-target touch-square"
                :aria-label="`Remove track ${at + 1}`"
                title="Remove"
                @click="maker.removePrompt(owner, one.key)"
              />
            </div>
            <UTextarea v-model="one.prompt" :rows="2" autoresize :maxrows="8" :aria-label="`Prompt of track ${at + 1}`" class="w-full" />
          </div>
          <div class="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2">
            <FormField v-if="own" label="Categories" help="Groups of your own, such as Fantasy. A chat can play from some of them only." class="min-w-0 flex-1 basis-52">
              <TagListInput v-model="categories" :suggestions="categoryWords" aria-label="Categories" placeholder="Such as Fantasy" data-make-categories />
            </FormField>
            <FormField label="Length in seconds" help="Longer tracks take longer and cost more. Empty uses the length of the connection, or the model decides.">
              <UInputNumber v-model="seconds" :min="1" :max="600" :step="10" :step-snapping="false" :placeholder="usual" aria-label="Length in seconds" class="w-56 max-w-full" data-make-seconds />
            </FormField>
            <FormField v-if="connectionItems.length > 1" label="Connection">
              <USelect :model-value="connectionId ?? undefined" :items="connectionItems" aria-label="Connection" class="w-52" @update:model-value="(id) => (chosen = String(id))" />
            </FormField>
          </div>
        </section>
      </div>
    </template>
    <template #footer="{ close }">
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton label="Close" color="neutral" variant="ghost" class="touch-target" @click="close" />
        <UButton
          v-if="shop.prompts.length > 0"
          :label="shop.prompts.length === 1 ? 'Make 1 track' : `Make ${shop.prompts.length} tracks`"
          :loading="sending"
          :disabled="!canMake"
          class="touch-target"
          data-make-send
          @click="make"
        />
      </div>
    </template>
  </DialogContainer>
</template>
