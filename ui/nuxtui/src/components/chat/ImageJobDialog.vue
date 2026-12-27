<script setup lang="ts">
// Prompt dialog for a picture: the composer's `/image`, and with `card` the
// picture of a character or universe, which has a size and a mood in place of a
// mode. Controlled modal; the parent owns busy/error state and submits the
// image action, then closes on success.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UInputNumber from '@nuxt/ui/components/InputNumber.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import PictureAvatars, { type PictureOwner } from '@/components/media/PictureAvatars.vue';
import { withMoodLine } from '@/shared/expressions';
import { IMAGE_MODES, type ImageMode } from './commands';

/** A card's picture; `mood` is null where nobody's face is shown. */
export interface CardPicture {
  width: number;
  height: number;
  mood: string | null;
}

const props = withDefaults(
  defineProps<{
    open?: boolean;
    mode?: ImageMode;
    prompt?: string;
    card?: CardPicture | null;
    /** Whose picture it is, to show the avatars that go along. */
    owner?: PictureOwner | null;
    /** The prompt is on its way. */
    loading?: boolean;
    busy?: boolean;
    error?: string | null;
  }>(),
  {
    open: false,
    mode: 'scene',
    prompt: '',
    card: null,
    owner: null,
    loading: false,
    busy: false,
    error: null,
  },
);

const emit = defineEmits<{
  'update:open': [open: boolean];
  submit: [payload: { mode: ImageMode; prompt: string; withoutAvatars: string[] }];
  submitCard: [payload: CardPicture & { prompt: string; withoutAvatars: string[] }];
}>();

const localMode = ref<ImageMode>(props.mode ?? 'scene');
const localPrompt = ref(props.prompt ?? '');
const withoutAvatars = ref<string[]>([]);
const size = ref<CardPicture>({ width: 0, height: 0, mood: null });
const modeItems = IMAGE_MODES.map((mode) => ({
  label: `${mode.charAt(0).toUpperCase()}${mode.slice(1)}`,
  value: mode,
}));

const canGenerate = computed(
  () =>
    localPrompt.value.trim().length > 0 &&
    !props.busy &&
    !props.loading &&
    (!props.card || (size.value.width > 0 && size.value.height > 0)),
);

function setMood(event: Event): void {
  const mood = (event.target as HTMLInputElement).value.trim();
  localPrompt.value = withMoodLine(localPrompt.value, size.value.mood ?? '', mood);
  size.value = { ...size.value, mood };
}
const setSize = (key: 'width' | 'height', value: number | null | undefined): void => {
  size.value = { ...size.value, [key]: value ?? 0 };
};

watch(
  () => props.open,
  (open) => {
    if (open) withoutAvatars.value = [];
  },
);
watch(
  () => [props.open, props.mode, props.prompt, props.card] as const,
  ([open]) => {
    if (!open) return;
    localMode.value = props.mode ?? 'scene';
    localPrompt.value = props.prompt ?? '';
    if (props.card) size.value = { ...props.card };
  },
  { immediate: true },
);

function onModeInput(value: unknown): void {
  if (typeof value === 'string' && (IMAGE_MODES as readonly string[]).includes(value)) {
    localMode.value = value as ImageMode;
  }
}

function onPromptInput(value: string | number | null | undefined): void {
  localPrompt.value = value === null || value === undefined ? '' : String(value);
}

function onOpen(open: boolean): void {
  if (open) {
    emit('update:open', true);
    return;
  }
  if (props.busy) return;
  emit('update:open', false);
}

function generate(): void {
  if (!canGenerate.value) return;
  if (props.card) {
    emit('submitCard', { ...size.value, prompt: localPrompt.value.trim(), withoutAvatars: withoutAvatars.value });
    return;
  }
  emit('submit', { mode: localMode.value, prompt: localPrompt.value.trim(), withoutAvatars: withoutAvatars.value });
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="props.open"
    title="Generate image"
    :closable="!props.busy"
    :dismissible="!props.busy"
    :unsaved="localPrompt.trim() !== (props.prompt ?? '').trim()"
    @update:open="onOpen"
  >
    <template #body>
      <div class="flex flex-col gap-3 p-3" data-image-job-dialog>
        <FormField v-if="!props.card" label="Mode" name="mode">
          <USelect
            type="button"
            :model-value="localMode"
            :items="modeItems"
            :disabled="props.busy"
            class="w-full"
            @update:model-value="onModeInput"
          />
        </FormField>
        <FormField label="Prompt" name="prompt">
          <UTextarea
            :model-value="localPrompt"
            :rows="props.card ? 8 : 3"
            autoresize
            :maxrows="16"
            :placeholder="props.loading ? 'Reading the card...' : 'Describe the image...'"
            :disabled="props.busy || props.loading"
            class="w-full"
            @update:model-value="onPromptInput"
          />
        </FormField>
        <div v-if="props.card" class="flex flex-wrap items-start gap-3">
          <FormField v-if="size.mood !== null" label="Mood" name="mood" help="Adds a line to the prompt and tags the picture, so replies with that feeling use it." class="min-w-0 max-w-48 flex-1 basis-40">
            <UInput
              data-image-job-mood
              :model-value="size.mood"
              placeholder="Such as joy"
              :disabled="props.busy || props.loading"
              class="w-full"
              @change="setMood"
            />
          </FormField>
          <FormField v-for="side in (['width', 'height'] as const)" :key="side" :label="side === 'width' ? 'Width' : 'Height'" :name="side">
            <UInputNumber
              :data-image-job-size="side"
              :model-value="size[side]"
              :min="1"
              :step="64"
              :step-snapping="false"
              :format-options="{ useGrouping: false }"
              :disabled="props.busy || props.loading"
              class="w-32"
              @update:model-value="setSize(side, $event)"
            />
          </FormField>
        </div>
        <PictureAvatars
          v-if="props.owner && props.open && !props.loading && (props.card || localMode !== 'raw')"
          v-model:without="withoutAvatars"
          :owner="props.owner"
          :prompt="localPrompt"
          :disabled="props.busy"
        />
        <slot name="note" />
        <UAlert v-if="props.error" color="error" variant="subtle" :title="props.error" role="alert" />
      </div>
    </template>

    <template #footer="{ close }">
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton
          type="button"
          data-image-job-cancel
          label="Cancel"
          color="neutral"
          variant="ghost"
          :disabled="props.busy"
          @click="close"
        />
        <UButton
          type="button"
          data-image-job-generate
          label="Generate"
          :loading="props.busy"
          :disabled="!canGenerate"
          @click="generate"
        />
      </div>
    </template>
  </DialogContainer>
</template>
