<script setup lang="ts">
// Voice of the browser for one owner (a sheet, a card, the narrator, ...), with
// a button to hear it. The choice is kept in this browser and applies at once;
// it is no part of the form around it. The class sizes the field.
import { computed, onBeforeUnmount, ref, useAttrs, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFormField from '@nuxt/ui/components/FormField.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import UTooltip from '@nuxt/ui/components/Tooltip.vue';
import { icons } from '@/design/icons';
import { useBrowserVoicesStore, useSoundStore } from '@/stores';
import type { VoiceOwner } from '@/stores';

defineOptions({ inheritAttrs: false });

const props = defineProps<{
  owner: VoiceOwner;
  label: string;
  help: string;
  /** What speaks while no voice is picked. */
  placeholder: string;
}>();

const attrs = useAttrs();
const browserVoices = useBrowserVoicesStore();
const sound = useSoundStore();

const picked = computed(() => browserVoices.pickedFor(props.owner));
const items = computed(() =>
  browserVoices.voices.map((voice) => ({
    label: voice.name,
    value: voice.voiceURI,
    description: voice.localService ? voice.lang : `${voice.lang}, online`,
  })),
);

const error = ref('');
const previewKey = computed(() => `browser:${props.owner}`);
const status = computed(() =>
  sound.previewing?.key === previewKey.value ? sound.previewing.status : null,
);
const hearLabel = computed(() => {
  if (status.value === 'blocked') return 'Start the voice';
  return status.value ? 'Stop the voice' : 'Hear this voice';
});

watch(picked, () => {
  error.value = '';
  if (status.value) sound.stopPreview();
});

async function toggle(): Promise<void> {
  error.value = '';
  if (status.value === 'blocked') sound.resume();
  else if (status.value) sound.stopPreview();
  else {
    const result = await sound.previewBrowserVoice(
      previewKey.value,
      picked.value || browserVoices.pickedFor('default'),
    );
    if (!result.ok) error.value = result.error.message;
  }
}

onBeforeUnmount(() => {
  if (status.value) sound.stopPreview();
});
</script>

<template>
  <UFormField
    :label="props.label"
    :help="error ? undefined : props.help"
    :error="error || undefined"
    :data-browser-voice="props.owner"
    :ui="{ help: 'mt-1 text-xs' }"
    class="min-w-0 max-w-sm"
    :class="attrs.class"
  >
    <template v-if="picked" #hint>
      <UButton
        type="button"
        label="Reset"
        :aria-label="`Reset ${props.label}`"
        size="xs"
        color="neutral"
        variant="link"
        class="-my-3 min-h-11 min-w-11 justify-center"
        data-browser-voice-reset
        @click="browserVoices.pick(props.owner, '')"
      />
    </template>
    <div class="flex min-w-0 items-center gap-1">
      <USelectMenu
        data-browser-voice-pick
        :model-value="picked || undefined"
        :items="items"
        value-key="value"
        :filter-fields="['label', 'description']"
        :virtualize="items.length > 100"
        :placeholder="props.placeholder"
        class="min-w-0 flex-1"
        @update:model-value="(id) => browserVoices.pick(props.owner, id ?? '')"
      />
      <UTooltip :text="hearLabel">
        <UButton
          type="button"
          :icon="status && status !== 'blocked' ? icons.stop : icons.readAloud"
          :aria-label="hearLabel"
          :color="status ? 'primary' : 'neutral'"
          variant="ghost"
          size="sm"
          square
          class="touch-target touch-square shrink-0 justify-center"
          :class="status === 'loading' ? 'animate-pulse' : ''"
          @click="toggle"
        />
      </UTooltip>
    </div>
  </UFormField>
</template>
