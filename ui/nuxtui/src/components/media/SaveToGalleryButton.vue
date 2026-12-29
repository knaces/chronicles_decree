<script setup lang="ts">
// "Save to gallery" for a chat picture: copies it and how it was made into the
// gallery of the card or of one character, with a mood and tags, as the avatar,
// and into an image field of the chat's stored values when asked to.
import { computed, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import FormField from '@/components/container/FormField.vue';
import { picturePlaces, withPicture } from '@/components/context/state-view';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { usePictureGalleries } from '@/composables/use-picture-galleries';
import { icons } from '@/design/icons';
import { expressionTag, withExpressionTag } from '@/shared/expressions';
import { pictureRef } from '@/shared/pictures';
import { useChatStore, useCollectionsStore, useLibraryStore } from '@/stores';

const props = withDefaults(defineProps<{ chatId: string; imageId: string; tags?: readonly string[] }>(), { tags: () => [] });

const chat = useChatStore();
const library = useLibraryStore();
// The card names the characters that have a gallery of their own.
onMounted(() => void useCollectionsStore().ensureLoaded('universes'));
const { galleries } = usePictureGalleries(() => undefined);

const open = ref(false);
const busy = ref(false);
const outcome = ref<{ ok: boolean; text: string } | null>(null);
/** The last one chosen stays for the next picture. */
const target = ref('');
const mood = ref('');
const tags = ref<string[]>([]);
const avatar = ref(false);
const place = ref('none');

const targets = computed(() => galleries.value.map((gallery) => ({
  value: `${gallery.kind}:${gallery.id}`,
  label: gallery.name || 'The card',
})));
const chosen = computed(() =>
  galleries.value.find((gallery) => `${gallery.kind}:${gallery.id}` === target.value) ?? galleries.value[0]);
const places = computed(() => picturePlaces(chat.extensionRecords, chat.extensionDefinitions, chat.extensionOwners));
const placeItems = computed(() => [
  { value: 'none', label: 'Nowhere else' },
  ...places.value.map(({ key, label }) => ({ value: key, label })),
]);

function reset(): void {
  outcome.value = null;
  mood.value = expressionTag(props.tags);
  tags.value = withExpressionTag(props.tags, '');
  avatar.value = false;
  place.value = 'none';
}
watch(() => props.imageId, () => {
  open.value = false;
  reset();
}, { immediate: true });
function onOpen(next: boolean): void {
  if (next) reset();
  open.value = next;
}

async function save(): Promise<void> {
  const gallery = chosen.value;
  if (busy.value || !gallery) return;
  busy.value = true;
  const { imageId, chatId } = props;
  const spot = places.value.find((item) => item.key === place.value);
  const asset = await library.saveChatPicture(gallery.kind, gallery.id, chatId, imageId, {
    tags: withExpressionTag(tags.value, mood.value),
    avatar: avatar.value,
  });
  const failed = asset && spot
    ? await chat.setStoredValue(spot.record, withPicture(spot, pictureRef(gallery.name, asset.short_id)), chatId)
    : null;
  busy.value = false;
  if (imageId !== props.imageId) return;
  const where = gallery.name || 'the card';
  if (!asset) {
    outcome.value = { ok: false, text: library.galleryFor(gallery.kind, gallery.id).error?.message ?? `Could not save to ${where}.` };
    return;
  }
  open.value = false;
  outcome.value = failed
    ? { ok: false, text: `Saved to ${where} as ${asset.short_id}, but not shown in ${spot!.label}: ${failed}` }
    : { ok: true, text: `Saved to ${where} as ${asset.short_id}.` };
}
</script>

<template>
  <UPopover v-if="targets.length > 0" :open="open" :content="{ align: 'start' }" @update:open="onOpen">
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
    <template #content>
      <div class="flex max-h-[70vh] w-80 max-w-[90vw] flex-col">
        <form data-save-to-gallery-form class="flex min-h-0 flex-col gap-3 overflow-y-auto p-3" @submit.prevent="save">
          <FormField label="Whose gallery" name="gallery">
            <USelect
              data-save-to-gallery-target
              type="button"
              :items="targets"
              :model-value="chosen ? `${chosen.kind}:${chosen.id}` : ''"
              class="w-full"
              @update:model-value="target = String($event)"
            />
          </FormField>
          <FormField label="Mood" name="mood" help="Replies with that feeling show this picture.">
            <UInput v-model="mood" data-save-to-gallery-mood placeholder="Such as joy" class="w-full" />
          </FormField>
          <FormField label="Tags" name="tags" help="Rules and commands find a picture by them.">
            <TagListInput v-model="tags" aria-label="Tags" />
          </FormField>
          <FormField v-if="places.length > 0" label="Also show it in" name="place" help="An image field of the values this chat keeps. A list gets it added.">
            <USelect
              data-save-to-gallery-place
              type="button"
              :items="placeItems"
              :model-value="place"
              class="w-full"
              @update:model-value="place = String($event)"
            />
          </FormField>
          <USwitch v-model="avatar" data-save-to-gallery-avatar label="Use as avatar" />
          <p v-if="outcome && !outcome.ok" class="m-0 text-sm text-error" role="alert">{{ outcome.text }}</p>
          <UButton type="submit" data-save-to-gallery-submit label="Save" block :loading="busy" class="touch-target" />
        </form>
      </div>
    </template>
  </UPopover>
  <span v-if="outcome && !open" data-save-to-gallery-outcome :class="outcome.ok ? '' : 'text-error'" role="status">{{ outcome.text }}</span>
</template>
