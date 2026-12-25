<script setup lang="ts">
// Name of a voice: typed, or picked from the list of the speech service, with a
// button to hear it. The list is read when the field is first used; a service
// without one is normal. The class sizes the field, other attributes go to the
// input.
import { computed, onBeforeUnmount, onMounted, ref, useAttrs, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInputMenu from '@nuxt/ui/components/InputMenu.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import { useSettingsStore, useSoundStore } from '@/stores';
import type { VoiceDTO } from '@/contracts/wire.generated';

defineOptions({ inheritAttrs: false });

const props = withDefaults(
  defineProps<{
    modelValue: string;
    /** Speech connection that lists and speaks; the profile's when not given. */
    connectionId?: string;
    /** Unsaved API and model of the connection being edited. */
    apiId?: string;
    model?: string;
    /** What to say; empty: a sample sentence. */
    text?: string;
    placeholder?: string;
    /** Why this voice cannot be heard yet. */
    unavailable?: string;
    disabled?: boolean;
  }>(),
  {
    connectionId: undefined,
    apiId: undefined,
    model: undefined,
    text: '',
    placeholder: "Connection's voice",
    unavailable: '',
    disabled: false,
  },
);

const emit = defineEmits<{ 'update:modelValue': [value: string] }>();

const attrs = useAttrs();
const inputAttrs = computed(() => {
  const { class: _class, ...others } = attrs;
  return others;
});

const settings = useSettingsStore();
const sound = useSoundStore();

onMounted(() => void settings.ensureLoaded());

const connection = computed(() => {
  const id = props.connectionId ?? settings.defaultConnectionForRole('speech.connection_id');
  const found = settings.connectionById(id);
  return found?.type === 'tts' ? found : undefined;
});

// --- Voice list --------------------------------------------------------------

const voices = ref<VoiceDTO[] | null>(null);
const listing = ref(false);
const listError = ref('');
let request = 0;

const source = computed(() => ({
  apiId: (props.apiId ?? connection.value?.api_id ?? '').trim(),
  model: (props.model ?? connection.value?.model ?? '').trim(),
}));
const listable = computed(
  () => source.value.apiId !== '' && source.value.model !== '' && voices.value?.length !== 0,
);

watch(
  () => `${source.value.apiId}\n${source.value.model}`,
  () => {
    request += 1;
    voices.value = null;
    listing.value = false;
    listError.value = '';
  },
);

async function loadVoices(): Promise<void> {
  if (voices.value || listing.value || !listable.value) return;
  const mine = ++request;
  listing.value = true;
  listError.value = '';
  const result = await settings.listApiVoices(source.value.apiId, source.value.model);
  if (mine !== request) return;
  listing.value = false;
  if (result.ok) voices.value = result.value.voices;
  else listError.value = `Voice list not available: ${result.error.message}`;
}

const chosen = computed(() => voices.value?.find((voice) => voice.id === props.modelValue.trim()));

// A name from the list shows all of them again, so that another can be picked.
const items = computed(() => {
  const typed = chosen.value ? '' : props.modelValue.trim().toLowerCase();
  return (voices.value ?? [])
    .filter(({ id, name }) => id.toLowerCase().includes(typed) || name?.toLowerCase().includes(typed))
    .map(({ id, name }) => ({
      label: name || id,
      value: id,
      description: name && name !== id ? id : undefined,
    }));
});
const emptyText = computed(() => {
  if (listing.value) return 'Loading voices...';
  if (voices.value?.length) return 'No match; the typed name is used.';
  return 'No voice list here; type a name.';
});

function onInput(value: unknown): void {
  emit('update:modelValue', typeof value === 'string' ? value : '');
}

// --- Hearing it --------------------------------------------------------------

const wanted = computed(() => ({
  connectionId: connection.value?.id ?? '',
  voice: props.modelValue,
  text: props.text,
}));
const error = ref('');
const status = computed(() =>
  sound.previewing?.key === sound.previewKey(wanted.value) ? sound.previewing.status : null,
);
const hearLabel = computed(() => {
  if (props.unavailable) return props.unavailable;
  if (status.value === 'blocked') return 'Start the voice';
  if (status.value) return 'Stop the voice';
  return sound.hasHeard(wanted.value) ? 'Hear this voice again' : 'Hear this voice (paid call)';
});

watch(wanted, () => {
  error.value = '';
});

async function toggle(): Promise<void> {
  error.value = '';
  if (status.value === 'blocked') sound.resume();
  else if (status.value) sound.stopPreview();
  else {
    const asked = wanted.value;
    const result = await sound.previewVoice(asked);
    if (!result.ok && asked === wanted.value) error.value = result.error.message;
  }
}

onBeforeUnmount(() => {
  if (status.value) sound.stopPreview();
});
</script>

<template>
  <div class="flex min-w-0 max-w-full flex-col gap-1" :class="attrs.class">
    <div class="flex min-w-0 items-center gap-1">
      <UInputMenu
        v-bind="inputAttrs"
        mode="autocomplete"
        :model-value="props.modelValue"
        :items="items"
        value-key="value"
        ignore-filter
        :open-on-focus="listable"
        :open-on-click="listable"
        :virtualize="items.length > 100"
        :loading="listing"
        :placeholder="props.placeholder"
        :disabled="props.disabled"
        class="min-w-0 flex-1"
        @focus="loadVoices"
        @update:model-value="onInput"
      >
        <template #empty>{{ emptyText }}</template>
      </UInputMenu>
      <UTooltip v-if="connection || props.unavailable" :text="hearLabel">
        <UButton
          type="button"
          data-voice-preview
          :data-voice-preview-status="status ?? undefined"
          :icon="status && status !== 'blocked' ? icons.stop : icons.readAloud"
          :aria-label="hearLabel"
          :color="status ? 'primary' : 'neutral'"
          variant="ghost"
          size="sm"
          square
          class="touch-target touch-square shrink-0 justify-center"
          :class="status === 'loading' ? 'animate-pulse' : ''"
          :disabled="props.disabled || !!props.unavailable"
          @click="toggle"
        />
      </UTooltip>
    </div>
    <p v-if="error" data-voice-error role="alert" class="m-0 text-xs text-error">{{ error }}</p>
    <p v-else-if="listError" data-voice-list-error role="status" class="m-0 text-xs text-muted">{{ listError }}</p>
    <p v-else-if="chosen?.name && chosen.name !== chosen.id" data-voice-name class="m-0 text-xs text-muted">
      {{ chosen.name }}
    </p>
  </div>
</template>
