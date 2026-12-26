<script setup lang="ts">
// Who a character is: name, persona, tags, card details and voice. Used by the
// character editor and for the characters of a universe; the owner applies each
// `update` to its draft.
import WithHelp from '@/components/container/WithHelp.vue';
import { computed } from 'vue';
import FormField from '@/components/container/FormField.vue';
import FieldGroup from '@/components/container/FieldGroup.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import TagListInput from './TagListInput.vue';
import BrowserVoiceField from '@/components/speech/BrowserVoiceField.vue';
import VoiceField from '@/components/speech/VoiceField.vue';
import type { SheetData } from '@/contracts/wire.generated';
import { useVoiceSource } from '@/composables/use-voice-source';
import { NOTE_PROPS } from './editor-helpers';
import type { CharacterDraftValue } from './editor-helpers';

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

function setCreatedBy(next: unknown): void {
  emit('update', (prev) => ({ ...prev, created_by: asText(next) }));
}

function setVersion(next: unknown): void {
  emit('update', (prev) => ({ ...prev, version: asText(next) }));
}

function setCreatedDate(next: unknown): void {
  emit('update', (prev) => ({ ...prev, created_date: asText(next).trim() }));
}

function setTags(next: string[]): void {
  emit('update', (prev) => ({ ...prev, tags: [...next] }));
}

function setPersona(checked: unknown): void {
  emit('update', (prev) => ({ ...prev, persona: checked === true }));
}

function setNote(next: unknown): void {
  const note = asText(next);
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
  <div class="flex min-w-0 flex-wrap items-stretch gap-3">
    <FieldGroup title="Character" :fields="2">
      <FormField
        label="Name"
        name="name"
        help="What the AI and the chat call this character."
        class="min-w-0"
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
      <WithHelp label="Persona" text="Marks the character as one you play. Only a label in the library: any character can be your persona in a chat.">
        <USwitch
          data-character-persona
          label="Persona"
          :model-value="value.persona === true"
    
          @update:model-value="setPersona"
        />
      </WithHelp>
      <FormField class="col-span-full" label="Tags" help="Words to find it by in the library. Never sent to the AI." name="tags">
        <TagListInput
          data-character-tags
          :model-value="value.tags"
      
          aria-label="Character tags"
          @update:model-value="setTags"
        />
      </FormField>
    </FieldGroup>
    <FieldGroup title="About the card" :fields="4">
      <FormField label="Created by" help="Shown with the card and in exports. Never sent to the AI." name="created_by">
        <UInput
          data-character-created-by
          :model-value="value.created_by"
        
          class="w-full"
          @update:model-value="setCreatedBy"
        />
      </FormField>
      <FormField label="Version" help="Your own version note, such as 1.2. Never sent to the AI." name="version">
        <UInput
          data-character-version
          :model-value="value.version"
        
          class="w-28"
          @update:model-value="setVersion"
        />
      </FormField>
      <FormField label="Note" name="note" help="For yourself. Never sent to the AI.">
        <UTextarea
          data-character-note
          v-bind="NOTE_PROPS"
          class="w-full"
          :model-value="value.data.note ?? ''"
          @update:model-value="setNote"
        />
      </FormField>
      <FormField
        label="Created date"
        name="created_date"
        help="Part of the name used in exports. Empty keeps the current date."
      >
        <UInput
          data-character-created-date
          type="date"
          min="2000-01-01"
          max="2099-12-31"
          :model-value="value.created_date"
      
          class="w-full"
          @update:model-value="setCreatedDate"
        />
      </FormField>
    </FieldGroup>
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
</template>
