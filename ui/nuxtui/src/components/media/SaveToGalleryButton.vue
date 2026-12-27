<script setup lang="ts">
// "Save to gallery" for a chat picture: copies it, with its tags and how it was
// made, into the gallery of the card or of one character.
import { computed, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UDropdownMenu from '@nuxt/ui/components/DropdownMenu.vue';
import { usePictureGalleries, type PictureGallery } from '@/composables/use-picture-galleries';
import { icons } from '@/design/icons';
import { useCollectionsStore, useLibraryStore } from '@/stores';

const props = defineProps<{ chatId: string; imageId: string }>();

const library = useLibraryStore();
// The card names the characters that have a gallery of their own.
onMounted(() => void useCollectionsStore().ensureLoaded('universes'));
const { galleries } = usePictureGalleries(() => undefined);
const busy = ref(false);
const outcome = ref<{ ok: boolean; text: string } | null>(null);
watch(() => props.imageId, () => (outcome.value = null));

const items = computed(() => galleries.value.map((gallery) => ({
  label: gallery.name || 'The card',
  onSelect: () => void save(gallery),
})));

async function save(gallery: PictureGallery): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  const { imageId } = props;
  const asset = await library.saveChatPicture(gallery.kind, gallery.id, props.chatId, imageId);
  busy.value = false;
  if (imageId !== props.imageId) return;
  const where = gallery.name || 'the card';
  outcome.value = asset
    ? { ok: true, text: `Saved to ${where} as ${asset.short_id}.` }
    : { ok: false, text: library.galleryFor(gallery.kind, gallery.id).error?.message ?? `Could not save to ${where}.` };
}
</script>

<template>
  <UDropdownMenu v-if="items.length > 0" :items="items">
    <UButton
      data-save-to-gallery
      label="Save to gallery"
      :icon="icons.image"
      size="xs"
      color="neutral"
      variant="outline"
      class="touch-target"
      :loading="busy"
    />
  </UDropdownMenu>
  <span v-if="outcome" data-save-to-gallery-outcome :class="outcome.ok ? '' : 'text-error'" role="status">{{ outcome.text }}</span>
</template>
