<script setup lang="ts">
// Which gallery picture a value names: typed as an id or tags, or chosen from
// the galleries of a card and its characters. A list has one picture a line.
import { computed, ref } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import { icons } from '@/design/icons';
import { usePictureGalleries, type StorageCard } from '@/composables/use-picture-galleries';
import { CHAT_PICTURES, pictureRef } from '@/shared/pictures';
import { useChatStore, useLibraryStore } from '@/stores';

const props = defineProps<{
  modelValue: string | readonly string[];
  /** The card whose pictures are offered; without it, those of the open chat. */
  card?: StorageCard | undefined;
  ariaLabel?: string;
}>();
const emit = defineEmits<{ 'update:modelValue': [value: string | string[]] }>();

const chat = useChatStore();
const library = useLibraryStore();

const many = computed(() => Array.isArray(props.modelValue));
const names = computed<string[]>(() => (Array.isArray(props.modelValue) ? [...props.modelValue] : [String(props.modelValue)]));

function type(text: unknown): void {
  const typed = String(text ?? '');
  emit('update:modelValue', many.value ? typed.split('\n').filter((line) => line.trim()) : typed);
}

const { galleries, load } = usePictureGalleries(() => props.card);
interface Offered {
  id: string;
  title: string;
  pictures: { id: string; ref: string; shortId: string; src: string }[];
}
const shown = computed<Offered[]>(() => {
  const out = galleries.value.map((gallery): Offered => ({
    id: gallery.id,
    title: gallery.name || 'The card',
    pictures: library.galleryFor(gallery.kind, gallery.id).assets.map((asset) => ({
      id: asset.id,
      ref: pictureRef(gallery.name, asset.short_id),
      shortId: asset.short_id,
      src: library.entityMediaBytesUrl(gallery.kind, gallery.id, asset.id),
    })),
  }));
  if (!props.card) {
    out.push({
      id: 'chat',
      title: 'This chat',
      pictures: chat.images.filter((image) => image.status === 'ready').map((image) => ({
        id: image.id, ref: pictureRef(CHAT_PICTURES, image.short_id), shortId: image.short_id, src: chat.imageUrl(image) ?? '',
      })),
    });
  }
  return out.filter((gallery) => gallery.pictures.length > 0);
});

const open = ref(false);
const loading = ref(false);
async function onOpen(next: boolean): Promise<void> {
  open.value = next;
  if (!next) return;
  loading.value = true;
  await load();
  loading.value = false;
}

function choose(name: string): void {
  if (many.value) {
    emit('update:modelValue', names.value.includes(name) ? names.value.filter((held) => held !== name) : [...names.value, name]);
    return;
  }
  open.value = false;
  emit('update:modelValue', name);
}
</script>

<template>
  <div class="flex min-w-0 flex-wrap items-start gap-2" data-picture-input>
    <UTextarea
      v-if="many"
      :model-value="names.join('\n')"
      :rows="2"
      autoresize
      :maxrows="8"
      :aria-label="ariaLabel"
      placeholder="Ids or tags, one picture a line"
      class="min-w-32 flex-1"
      @change="type(($event.target as HTMLTextAreaElement).value)"
    />
    <UInput
      v-else
      :model-value="names[0] ?? ''"
      :aria-label="ariaLabel"
      placeholder="An id, or tags such as harbor, night"
      class="min-w-32 flex-1"
      @update:model-value="type"
    />
    <UPopover v-if="!card || galleries.length > 0" :open="open" :content="{ align: 'end' }" @update:open="onOpen">
      <UButton
        label="Choose"
        :icon="icons.image"
        color="neutral"
        variant="outline"
        class="touch-target"
        data-picture-choose
      />
      <template #content>
        <div class="flex max-h-96 w-80 max-w-[90vw] flex-col">
          <div class="flex min-h-0 flex-col gap-3 overflow-y-auto p-3">
            <p v-if="shown.length === 0" class="m-0 text-sm text-muted" role="status">
              {{ loading ? 'Loading pictures' : 'The card and its characters have no pictures yet. Add some on the Gallery tab of the card.' }}
            </p>
            <section v-for="gallery in shown" :key="gallery.id" class="min-w-0">
              <h4 class="m-0 mb-1 break-words text-meta font-medium text-muted">{{ gallery.title }}</h4>
              <div class="grid grid-cols-3 gap-2">
                <button
                  v-for="picture in gallery.pictures"
                  :key="picture.id"
                  type="button"
                  class="min-w-0 cursor-pointer rounded-md border-2 p-0 text-left focus-visible:outline-2 focus-visible:outline-primary"
                  :class="names.includes(picture.ref) ? 'border-primary' : 'border-transparent'"
                  :aria-pressed="names.includes(picture.ref)"
                  :data-picture-choice="picture.shortId"
                  @click="choose(picture.ref)"
                >
                  <img
                    :src="picture.src"
                    alt=""
                    loading="lazy"
                    class="aspect-square w-full rounded-sm bg-elevated object-cover"
                  />
                  <span class="block truncate text-meta text-muted">{{ picture.shortId }}</span>
                </button>
              </div>
            </section>
          </div>
        </div>
      </template>
    </UPopover>
  </div>
</template>
