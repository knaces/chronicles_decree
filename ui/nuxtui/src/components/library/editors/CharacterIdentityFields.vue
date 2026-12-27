<script setup lang="ts">
// Who a character is: name, created date, persona, metadata and voice. Used by the
// character editor and for the characters of a universe; the owner applies each
// `update` to its draft.
import WithHelp from '@/components/container/WithHelp.vue';
import { computed } from 'vue';
import FormField from '@/components/container/FormField.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import CreatedDateField from './CreatedDateField.vue';
import MetadataSection from './MetadataSection.vue';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import type { SheetData } from '@/contracts/wire.generated';
import { useVoiceSource } from '@/composables/use-voice-source';
import type { CharacterDraftValue, MetadataPatch } from './editor-helpers';

const props = withDefaults(
  defineProps<{
    value: CharacterDraftValue;
    nameError?: string;
    /** Library character the browser voice is kept for; none for a bundled one. */
    libraryId?: string;
  }>(),
  { nameError: '', libraryId: '' },
);
const emit = defineEmits<{
  update: [mutator: (prev: CharacterDraftValue) => CharacterDraftValue];
}>();

const { byBrowser, hasService } = useVoiceSource();
const browserVoice = computed(() => byBrowser.value && props.libraryId !== '');

function asText(next: unknown): string {
  return next === null || next === undefined ? '' : String(next);
}

function updateData(mutator: (data: SheetData) => SheetData): void {
  emit('update', (prev) => ({ ...prev, data: mutator(prev.data) }));
}

function setName(next: unknown): void {
  emit('update', (prev) => ({ ...prev, name: asText(next) }));
}

function setCreatedDate(created_date: string): void {
  emit('update', (prev) => ({ ...prev, created_date }));
}

function setPersona(checked: unknown): void {
  emit('update', (prev) => ({ ...prev, persona: checked === true }));
}

function setMetadata({ note, ...identity }: MetadataPatch): void {
  if (note === undefined) {
    emit('update', (prev) => ({ ...prev, ...identity }));
    return;
  }
  updateData((data) => {
    const { note: _note, ...others } = data;
    return note ? { ...others, note } : others;
  });
}

function setVoice(next: unknown): void {
  const voice = asText(next);
  updateData((data) => {
    const { voice: _voice, ...others } = data;
    return voice ? { ...others, voice } : others;
  });
}
</script>

<template>
  <div class="flex min-w-0 flex-col gap-3">
    <div class="flex min-w-0 flex-wrap items-start gap-x-4 gap-y-3">
      <div class="min-w-0 max-w-md flex-1 basis-64">
        <FormField
          label="Name"
          name="name"
          help="What the AI and the chat call this character."
          required
        >
          <UInput
            data-character-name
            :model-value="value.name"
            placeholder="Display name"
            class="w-full"
            @update:model-value="setName"
          />
        </FormField>
        <p
          v-if="props.nameError"
          data-character-field-error="name"
          class="text-xs text-error"
          role="alert"
        >
          {{ props.nameError }}
        </p>
      </div>
      <CreatedDateField
        data-character-created-date
        :model-value="value.created_date"
        @update:model-value="setCreatedDate"
      />
      <WithHelp class="h-8 self-end" label="Persona" text="Marks the character as one you play. Only a label in the library: any character can be your persona in a chat.">
        <USwitch
          data-character-persona
          label="Persona"
          :model-value="value.persona === true"
          @update:model-value="setPersona"
        />
      </WithHelp>
    </div>
    <MetadataSection
      owner="character"
      :tags="value.tags"
      :created-by="value.created_by"
      :version="value.version"
      :note="value.data.note ?? ''"
      @update="setMetadata"
    >
      <slot name="metadata" />
    </MetadataSection>
    <div class="flex min-w-0 flex-wrap">
      <FieldGroup v-if="hasService || value.data.voice || browserVoice" title="Reading aloud" :fields="hasService || value.data.voice ? (browserVoice ? 2 : 1) : 1" cell="line">
        <FormField v-if="hasService || value.data.voice" label="Voice" name="voice" help="Reads this character aloud.">
          <VoiceField
            data-character-voice
            class="w-full"
            :model-value="value.data.voice ?? ''"
            @update:model-value="setVoice"
          />
        </FormField>
        <BrowserVoiceField
          v-if="browserVoice"
          :owner="`character:${props.libraryId}`"
          label="Browser voice"
          help="Reads this character aloud. Kept in this browser."
          placeholder="Default voice"
        />
      </FieldGroup>
    </div>
  </div>
</template>
