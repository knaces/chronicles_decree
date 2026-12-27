<script setup lang="ts">
// Generates a picture of a card into its gallery: the prompt comes from the card
// as `card` gives it, or is the last one when the user tries again.
import { computed, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ImageJobDialog from '@/components/chat/ImageJobDialog.vue';
import type { CardPicture } from '@/components/chat/ImageJobDialog.vue';
import type { CardPicturePromptRequestStrict } from '@/contracts/wire.generated';
import { mediaKindForImageKind } from '@/shared/entity-kinds';
import { withExpressionTag } from '@/shared/expressions';
import { useLibraryStore } from '@/stores';

const props = defineProps<{
  entityKind: 'character' | 'universe';
  entityId: string;
  /** The card as it stands, saved or not. */
  card: () => CardPicturePromptRequestStrict;
}>();
const emit = defineEmits<{ sent: [] }>();

type PictureRequest = CardPicture & { prompt: string };

const library = useLibraryStore();
const mediaKind = computed(() => mediaKindForImageKind(props.entityKind));
const state = computed(() => library.galleryFor(mediaKind.value, props.entityId));
const shown = ref(false);
const loading = ref(false);
const error = ref('');
const picture = ref<PictureRequest>({ prompt: '', width: 0, height: 0, mood: null });
/** What was asked for last, to start from when the user tries again. */
const lastPicture = ref<PictureRequest | null>(null);
const fromLast = ref(false);
watch(
  () => props.entityId,
  () => {
    lastPicture.value = null;
    shown.value = false;
  },
);

async function readCard(): Promise<void> {
  const id = props.entityId;
  const card = props.card();
  fromLast.value = false;
  error.value = '';
  loading.value = true;
  const result = await library.picturePrompt(card);
  if (id !== props.entityId) return;
  loading.value = false;
  if ('error' in result) error.value = result.error.message;
  else picture.value = { ...result.made, mood: card.character ? '' : null };
}

function open(): void {
  library.clearEntityMediaError(mediaKind.value, props.entityId);
  shown.value = true;
  if (!lastPicture.value) {
    // Nothing of an earlier card stays, also when this one cannot be read.
    picture.value = { prompt: '', width: 0, height: 0, mood: null };
    void readCard();
    return;
  }
  picture.value = { ...lastPicture.value };
  fromLast.value = true;
}
defineExpose({ open });

const owner = computed(() => ({ entity_kind: props.entityKind, entity_id: props.entityId }));
async function generate({ withoutAvatars, ...request }: PictureRequest & { withoutAvatars: string[] }): Promise<void> {
  const { prompt, width, height, mood } = request;
  const tags = withExpressionTag([], mood ?? '');
  const id = props.entityId;
  const sent = await library.submitEntityImage(props.entityKind, props.entityId, {
    mode: 'raw',
    prompt,
    width,
    height,
    ...(tags.length > 0 ? { tags } : {}),
    ...(withoutAvatars.length > 0 ? { without_avatars: withoutAvatars } : {}),
  });
  // Another card may be open by now; this prompt is not its last one.
  if (!sent || id !== props.entityId) return;
  lastPicture.value = request;
  shown.value = false;
  emit('sent');
}
</script>

<template>
  <ImageJobDialog
    v-model:open="shown"
    :prompt="picture.prompt"
    :card="picture"
    :owner="owner"
    :loading="loading"
    :busy="state.submittingImage"
    :error="error || state.imageError?.message || null"
    @submit-card="generate"
  >
    <template #note>
      <p class="m-0 flex flex-wrap items-center gap-x-2 text-meta text-muted">
        <template v-if="fromLast">
          Your last prompt.
          <UButton
            data-gallery-prompt-from-card
            label="Start again from the card"
            size="xs"
            color="neutral"
            variant="link"
            class="touch-target p-0"
            @click="readCard"
          />
        </template>
        <template v-else>Made from the card as you see it now, saved or not. Sent exactly as written here.</template>
      </p>
    </template>
  </ImageJobDialog>
</template>
