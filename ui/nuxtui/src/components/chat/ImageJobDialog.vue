<script setup lang="ts">
// `/image` prompt/mode dialog for the composer. Controlled modal; the parent
// owns busy/error state and submits the image action, then closes on success.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { IMAGE_MODES, type ImageMode } from './commands';

const props = withDefaults(
  defineProps<{
    open?: boolean;
    mode?: ImageMode;
    prompt?: string;
    busy?: boolean;
    error?: string | null;
  }>(),
  {
    open: false,
    mode: 'scene',
    prompt: '',
    busy: false,
    error: null,
  },
);

const emit = defineEmits<{
  'update:open': [open: boolean];
  submit: [payload: { mode: ImageMode; prompt: string }];
}>();

const localMode = ref<ImageMode>(props.mode ?? 'scene');
const localPrompt = ref(props.prompt ?? '');
const modeItems = IMAGE_MODES.map((mode) => ({
  label: `${mode.charAt(0).toUpperCase()}${mode.slice(1)}`,
  value: mode,
}));

const canGenerate = computed(() => localPrompt.value.trim().length > 0 && !props.busy);

watch(
  () => [props.open, props.mode, props.prompt] as const,
  ([open]) => {
    if (!open) return;
    localMode.value = props.mode ?? 'scene';
    localPrompt.value = props.prompt ?? '';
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

function cancel(): void {
  if (props.busy) return;
  emit('update:open', false);
}

function generate(): void {
  if (!canGenerate.value) return;
  emit('submit', { mode: localMode.value, prompt: localPrompt.value.trim() });
}
</script>

<template>
  <DialogContainer
    mode="modal"
    :open="props.open"
    title="Generate image"
    :closable="!props.busy"
    :dismissible="!props.busy"
    @update:open="onOpen"
  >
    <template #body>
      <div class="flex flex-col gap-3 p-3" data-image-job-dialog>
        <UFormField label="Mode" name="mode">
          <USelect
            type="button"
            :model-value="localMode"
            :items="modeItems"
            :disabled="props.busy"
            class="w-full"
            @update:model-value="onModeInput"
          />
        </UFormField>
        <UFormField label="Prompt" name="prompt">
          <UTextarea
            :model-value="localPrompt"
            :rows="3"
            autoresize
            placeholder="Describe the image..."
            :disabled="props.busy"
            class="w-full"
            @update:model-value="onPromptInput"
          />
        </UFormField>
        <UAlert v-if="props.error" color="error" variant="subtle" :title="props.error" role="alert" />
      </div>
    </template>

    <template #footer>
      <div class="flex flex-wrap justify-end gap-2 border-t border-default p-2">
        <UButton
          type="button"
          data-image-job-cancel
          label="Cancel"
          color="neutral"
          variant="ghost"
          :disabled="props.busy"
          @click="cancel"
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
