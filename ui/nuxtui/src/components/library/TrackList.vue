<script setup lang="ts">
// The tracks of a universe or of the user: add files, hear one, and give it a
// name, moods and categories. A change is saved as soon as a field is left.
// Data goes through the gallery actions of the library store.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import MakeTracksDialog from './MakeTracksDialog.vue';
import DragGrip from '@/components/container/DragGrip.vue';
import FormField from '@/components/container/FormField.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { useConfirmDelete } from '@/composables/use-confirm-delete';
import { placeBefore, useDragOrder } from '@/composables/use-drag-order';
import type { EntityMediaAssetResponse } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import type { TrackKind } from '@/shared/entity-kinds';
import {
  COMMON_MOODS, TRACK_ACCEPT, distinctWords, joinTrackTags, splitTrackTags, trackFileError, trackLength,
} from '@/shared/music';
import type { MoodSound, TrackTags } from '@/shared/music';
import { useLibraryStore, useMusicStore, useSettingsStore, useTrackMakerStore } from '@/stores';
import { cleanGalleryId, galleryIdError, galleryNoteError, galleryTagsError } from './gallery-helpers';
import { formatBytes } from '@/shared/units';

const props = defineProps<{ kind: TrackKind; ownerId: string }>();

const library = useLibraryStore();
const music = useMusicStore();
const own = computed(() => props.kind === 'music');

const gallery = computed(() => library.galleryFor(props.kind, props.ownerId));
const reload = (): void => void library.loadEntityMedia(props.kind, props.ownerId);
watch(() => [props.kind, props.ownerId], reload, { immediate: true });

// --- Tracks being made ----------------------------------------------------------

const maker = useTrackMakerStore();
const settings = useSettingsStore();
const makerOpen = ref(false);
const jobs = computed(() => library.trackJobs(own.value ? 'guided' : 'universe', props.ownerId));
const shop = computed(() => maker.workshop(own.value ? null : props.ownerId));
const making = computed(() => {
  const here = shop.value.made.filter((track) => track.state === 'waiting' || track.state === 'making').length;
  return Math.max(here, jobs.value.filter((job) => job.state === 'queued' || job.state === 'running').length);
});
const ready = computed(() => shop.value.made.filter((track) => track.state === 'done').length);
const failed = computed(() => shop.value.made.filter((track) => track.state === 'failed').length);
const madeLine = computed(() =>
  [
    ...(making.value > 0 ? [making.value === 1 ? '1 track is being made.' : `${making.value} tracks are being made.`] : []),
    ...(failed.value > 0 ? [failed.value === 1 ? '1 track failed.' : `${failed.value} tracks failed.`] : []),
    ...(ready.value > 0 ? [ready.value === 1 ? '1 new track to hear.' : `${ready.value} new tracks to hear.`] : []),
  ].join(' '),
);
watch(() => jobs.value.filter((job) => job.state === 'done').map((job) => job.id).join(), reload);

const rows = computed(() =>
  gallery.value.assets.map((asset) => ({
    asset,
    name: asset.note || asset.short_id,
    tags: splitTrackTags(asset.tags),
    sound: music.measured.get(asset.id) ?? asset.sound,
  })),
);
/** The moods of Settings > Prompts, else the usual ones. */
const knownMoods = computed(() => {
  const { music: set } = (settings.effectiveValues.prompting ?? {}) as { music?: { moods?: MoodSound[] } };
  return set?.moods?.length ? set.moods.map((mood) => mood.name) : COMMON_MOODS;
});
const moodWords = computed(() => distinctWords([knownMoods.value, ...rows.value.map((row) => row.tags.moods)]));
const categoryWords = computed(() => distinctWords(rows.value.map((row) => row.tags.categories)));

const opened = ref<string | null>(null);
const saving = ref(false);
const failure = ref<string | null>(null);

// --- Adding -------------------------------------------------------------------

const newMoods = ref<string[]>([]);
const newCategories = ref<string[]>([]);
const uploading = ref(false);

async function add(files: File[]): Promise<void> {
  if (files.length === 0 || uploading.value) return;
  failure.value = files.map(trackFileError).find((error) => error !== null) ?? null;
  if (failure.value) return;
  uploading.value = true;
  const { kind, ownerId } = props;
  const added = await library.bulkUploadEntityMedia(kind, ownerId, {
    files,
    tags: joinTrackTags({ moods: newMoods.value, categories: own.value ? newCategories.value : [], others: [] }),
  });
  uploading.value = false;
  if (!added) return;
  if (added.length === 1) opened.value = added[0]!.id;
  for (const asset of added) void music.measure({ kind, id: ownerId }, asset);
}

/** Always empty again, so that the same file can be chosen twice. */
const picked = ref<File[]>([]);
function onFiles(files: File | File[] | null | undefined): void {
  picked.value = [];
  void add(files ? [files].flat() : []);
}

const dragOver = ref(false);
function onDrop(event: DragEvent): void {
  dragOver.value = false;
  void add([...(event.dataTransfer?.files ?? [])]);
}
function onDragOver(event: DragEvent): void {
  if (!event.dataTransfer?.types.includes('Files')) return;
  event.preventDefault();
  dragOver.value = true;
}

// --- Changing -----------------------------------------------------------------

async function change(asset: EntityMediaAssetResponse, next: { note?: string; tags?: string[]; shortId?: string }): Promise<void> {
  const body = { note: next.note ?? asset.note, tags: next.tags ?? asset.tags };
  const shortId = next.shortId === undefined ? asset.short_id : cleanGalleryId(next.shortId);
  const others = gallery.value.assets.filter((other) => other.id !== asset.id).map((other) => other.short_id);
  failure.value = galleryNoteError(body.note) ?? galleryTagsError(body.tags) ?? (shortId === asset.short_id ? null : galleryIdError(shortId, others));
  if (failure.value) return;
  if (body.note === asset.note && shortId === asset.short_id && body.tags.join('\n') === asset.tags.join('\n')) return;
  saving.value = true;
  await library.updateEntityMedia(props.kind, props.ownerId, asset.id, {
    ...body,
    ...(shortId === asset.short_id ? {} : { short_id: shortId }),
    expected_revision: asset.revision,
  });
  saving.value = false;
}
const changeTags = (asset: EntityMediaAssetResponse, part: Partial<TrackTags>): Promise<void> =>
  change(asset, { tags: joinTrackTags({ ...splitTrackTags(asset.tags), ...part }) });
const typed = (event: Event): string => (event.target as HTMLInputElement).value.trim();

const order = useDragOrder(
  () => gallery.value.assets.map((asset) => asset.id),
  async (id, beforeId) => {
    await library.reorderEntityMedia(props.kind, props.ownerId, placeBefore(gallery.value.assets.map((asset) => asset.id), id, beforeId));
  },
);

const removal = useConfirmDelete<EntityMediaAssetResponse>({
  run: async (asset, revision) => {
    if (music.listening === asset.id) music.stopListening();
    const done = await library.deleteEntityMedia(props.kind, props.ownerId, asset.id, revision);
    return done || { ok: false, reason: gallery.value.error?.message ?? gallery.value.conflict?.message ?? '' };
  },
  revision: (asset) => gallery.value.assets.find((one) => one.id === asset.id)?.revision ?? asset.revision,
  doneMessage: 'Track deleted',
  fallbackMessage: 'The track could not be deleted.',
});

const problem = computed(() => failure.value ?? gallery.value.conflict?.message ?? gallery.value.error?.message ?? null);
function dismiss(): void {
  failure.value = null;
  library.clearEntityMediaError(props.kind, props.ownerId);
}
</script>

<template>
  <div
    data-track-list
    class="flex min-w-0 flex-col gap-3 rounded-md"
    :class="dragOver ? 'outline-2 outline-primary' : ''"
    @dragover="onDragOver"
    @dragleave="dragOver = false"
    @drop.prevent="onDrop"
  >
    <div class="flex min-w-0 flex-wrap items-end gap-x-3 gap-y-2">
      <FormField label="Moods of new tracks" help="Given to every file you add now. A file named &quot;mood calm, Quiet Inn.mp3&quot; brings its own." class="min-w-0 flex-1 basis-52">
        <TagListInput v-model="newMoods" :suggestions="moodWords" aria-label="Moods of new tracks" placeholder="Such as calm" data-track-new-moods />
      </FormField>
      <FormField v-if="own" label="Categories of new tracks" help="Groups of your own, such as Fantasy or Horror. A chat can play from some of them only." class="min-w-0 flex-1 basis-52">
        <TagListInput v-model="newCategories" :suggestions="categoryWords" aria-label="Categories of new tracks" placeholder="Such as Fantasy" data-track-new-categories />
      </FormField>
      <UFileUpload
        :model-value="picked"
        multiple
        :accept="TRACK_ACCEPT"
        :preview="false"
        :dropzone="false"
        class="shrink-0"
        data-track-files
        @update:model-value="onFiles"
      >
        <template #default="{ open }">
          <UButton
            label="Add tracks"
            title="MP3, OGG, FLAC, WAV, AAC or M4A, up to 20 MiB each. You can also drop files here."
            :icon="icons.plus"
            size="sm"
            :loading="uploading"
            class="touch-target"
            data-track-add
            @click="open()"
          />
        </template>
      </UFileUpload>
      <UButton
        label="Make tracks"
        title="Have an AI model make tracks from a description"
        :icon="icons.draftMessage"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target shrink-0"
        data-track-make
        @click="makerOpen = true"
      />
    </div>
    <p v-if="madeLine" class="m-0 flex flex-wrap items-center gap-x-2 text-sm text-muted" role="status" data-track-making>
      {{ madeLine }}
      <UButton label="Show" size="xs" color="neutral" variant="link" class="touch-target p-0" @click="makerOpen = true" />
    </p>

    <UAlert v-if="problem" color="error" variant="subtle" :title="problem" role="alert" data-track-error>
      <template #actions>
        <UButton label="Reload" size="xs" color="neutral" variant="outline" class="touch-target" @click="dismiss(), reload()" />
        <UButton label="Dismiss" size="xs" color="neutral" variant="ghost" class="touch-target" @click="dismiss" />
      </template>
    </UAlert>

    <USkeleton v-if="!gallery.loaded && rows.length === 0" class="h-24 w-full" />
    <p v-else-if="rows.length === 0" data-track-empty class="m-0 text-sm text-muted">No tracks yet. Add sound files here, or drop them on this list.</p>

    <ul v-else class="m-0 flex min-w-0 list-none flex-col gap-1 p-0" aria-label="Tracks">
      <li
        v-for="{ asset, name, tags, sound } in rows"
        :key="asset.id"
        v-bind="order.item(asset.id)"
        :data-track="asset.id"
        class="flex min-w-0 flex-col gap-2 rounded-md border border-default px-2 py-1.5"
      >
        <div class="flex min-w-0 items-center gap-2">
          <DragGrip :id="asset.id" :order="order" :label="name" />
          <UButton
            :icon="music.listening === asset.id ? icons.stop : icons.play"
            size="sm"
            color="neutral"
            variant="ghost"
            square
            class="touch-target touch-square"
            :aria-label="music.listening === asset.id ? `Stop ${name}` : `Play ${name}`"
            :title="music.listening === asset.id ? 'Stop' : 'Play'"
            :data-track-play="asset.id"
            @click="music.listen(kind, ownerId, asset.id)"
          />
          <div class="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1">
            <span class="min-w-0 text-sm font-medium wrap-anywhere text-highlighted">{{ name }}</span>
            <UBadge v-for="mood in tags.moods" :key="`m:${mood}`" :label="mood" color="primary" variant="subtle" size="sm" class="max-w-full" />
            <UBadge v-for="category in tags.categories" :key="`c:${category}`" :label="category" color="neutral" variant="subtle" size="sm" class="max-w-full" />
            <span v-if="tags.moods.length === 0" class="text-xs text-warning">No mood: plays only by its id or tags</span>
          </div>
          <span v-if="sound" class="shrink-0 text-xs text-muted tabular-nums">{{ trackLength(sound.seconds) }}</span>
          <UButton
            :icon="opened === asset.id ? icons.chevronUp : icons.pencil"
            size="sm"
            color="neutral"
            variant="ghost"
            square
            class="touch-target touch-square"
            :aria-label="opened === asset.id ? `Close ${name}` : `Edit ${name}`"
            :title="opened === asset.id ? 'Close' : 'Edit'"
            :aria-expanded="opened === asset.id"
            :data-track-edit="asset.id"
            @click="opened = opened === asset.id ? null : asset.id"
          />
        </div>
        <p v-if="music.listenError?.id === asset.id" class="m-0 text-xs text-error" role="alert">{{ music.listenError.message }}</p>

        <div v-if="opened === asset.id" :data-track-fields="asset.id" class="flex min-w-0 flex-wrap items-start gap-x-3 gap-y-2 border-t border-default pt-2">
          <FormField label="Name" class="min-w-0 flex-1 basis-52">
            <UInput :model-value="asset.note" :aria-label="`Name of ${name}`" class="w-full" data-track-name @change="change(asset, { note: typed($event) })" />
          </FormField>
          <FormField label="Moods" help="When the story or you ask for one of these, this track may play." class="min-w-0 flex-1 basis-52">
            <TagListInput :model-value="tags.moods" :suggestions="moodWords" :aria-label="`Moods of ${name}`" :placeholder="tags.moods.length > 0 ? '' : 'Such as calm'" data-track-moods @update:model-value="(moods) => changeTags(asset, { moods })" />
          </FormField>
          <FormField v-if="own" label="Categories" help="Groups of your own. A chat can play from some of them only." class="min-w-0 flex-1 basis-52">
            <TagListInput :model-value="tags.categories" :suggestions="categoryWords" :aria-label="`Categories of ${name}`" :placeholder="tags.categories.length > 0 ? '' : 'Such as Fantasy'" data-track-categories @update:model-value="(categories) => changeTags(asset, { categories })" />
          </FormField>
          <FormField label="Other tags" help="Words that a card's rules can ask for, such as tavern." class="min-w-0 flex-1 basis-52">
            <TagListInput :model-value="tags.others" :aria-label="`Other tags of ${name}`" @update:model-value="(others) => changeTags(asset, { others })" />
          </FormField>
          <FormField label="Id" help="Names this one track in /music and in card rules." class="min-w-0 flex-1 basis-40">
            <UInput :model-value="asset.short_id" :aria-label="`Id of ${name}`" class="w-full" @change="change(asset, { shortId: typed($event) })" />
          </FormField>
          <div class="flex w-full flex-wrap items-center justify-between gap-2">
            <span class="text-xs text-muted" role="status">{{ saving ? 'Saving' : `${formatBytes(asset.size_bytes)}. Changes are saved at once.` }}</span>
            <UButton label="Delete" :icon="icons.trash" size="sm" color="error" variant="outline" class="touch-target" data-track-delete @click="removal.request(asset)" />
          </div>
        </div>
      </li>
    </ul>

    <MakeTracksDialog v-model:open="makerOpen" :kind="kind" :owner-id="ownerId" :mood-words="moodWords" :category-words="categoryWords" />
    <ConfirmDialog
      :open="removal.open.value"
      title="Delete track"
      :message="`Delete ${removal.payload.value?.note || 'this track'}? Chats that play it go on with another one of its mood.`"
      confirm-label="Delete"
      destructive
      :busy="removal.busy.value"
      :error="removal.error.value"
      @update:open="removal.onOpen"
      @confirm="removal.confirm"
      @cancel="removal.cancel"
    />
  </div>
</template>
