<script setup lang="ts">
// Guided start: who the user plays. A persona is a character of the library;
// the one made here becomes the one new chats start with.
import { computed, reactive, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import FormField from '@/components/container/FormField.vue';
import { buildPersonaCreateBody, defaultLibraryCreateDraft } from '@/components/library/library-helpers';
import { useCollectionsStore, useLibraryStore, useSettingsStore } from '@/stores';
import type { Sheet } from '@/contracts/wire.generated';
import type { StarterStep } from './step';

const library = useLibraryStore();
const settings = useSettingsStore();
const collections = useCollectionsStore();

const draft = reactive(defaultLibraryCreateDraft());
/** The persona made here, and what it was saved with. */
const saved = ref<{ sheet: Sheet; name: string; text: string } | null>(null);
const busy = ref(false);
const failure = ref('');

const others = computed(() => collections.characters.filter((sheet) => sheet.persona === true));
const existing = computed(() => (saved.value ? '' : others.value.map((sheet) => sheet.name).join(', ')));
const changed = computed(
  () => draft.name.trim() !== (saved.value?.name ?? '') || draft.text.trim() !== (saved.value?.text ?? ''),
);

async function save(): Promise<Sheet | null> {
  const body = buildPersonaCreateBody(draft);
  const before = saved.value?.sheet;
  library.clearError();
  if (!before) return library.createCharacter(body);
  return library.updateCharacter(before.id, { ...body, expected_revision: before.revision });
}

async function submit(): Promise<boolean> {
  if (existing.value && !changed.value) return true;
  busy.value = true;
  failure.value = '';
  try {
    if (changed.value) {
      const sheet = await save();
      if (!sheet) {
        failure.value = library.conflict?.message ?? library.error?.message ?? 'Your persona could not be saved.';
        return false;
      }
      saved.value = { sheet, name: draft.name.trim(), text: draft.text.trim() };
    }
    const chosen = await settings.setDefaultPersona(saved.value!.sheet.id);
    if (!chosen.ok) failure.value = `Saved, but not yet the one new chats start with: ${chosen.error.message}`;
    return chosen.ok;
  } finally {
    busy.value = false;
  }
}

defineExpose<StarterStep>(
  reactive({
    label: 'Next',
    busy,
    blocked: computed(() => (draft.name.trim() || (existing.value && !draft.text.trim()) ? '' : 'Give yourself a name, or skip.')),
    typed: changed,
    skip: computed(() => (existing.value ? '' : 'Skip')),
    submit,
  }),
);
</script>

<template>
  <div data-starter-persona class="flex min-w-0 flex-col gap-3">
    <p class="m-0 text-sm text-muted">
      Who are you in the story? Your persona is the character you play. New chats start with it, and you can pick another
      one for each chat.
    </p>
    <p v-if="existing" data-starter-persona-existing class="m-0 text-sm">
      You already have {{ existing }}. Go on, or add another one here.
    </p>
    <FormField label="Name" help="The AI calls you by it." name="starter-persona-name" :required="!existing">
      <UInput
        v-model="draft.name"
        data-starter-persona-name
        placeholder="For example Mira"
        autocomplete="off"
        class="w-full sm:max-w-sm"
        :disabled="busy"
      />
    </FormField>
    <FormField label="Description" help="The AI reads it in every chat you play this persona in." name="starter-persona-text">
      <UTextarea
        v-model="draft.text"
        data-starter-persona-text
        :rows="4"
        placeholder="Looks, manner, background. A few sentences are enough."
        class="w-full"
        :disabled="busy"
      />
    </FormField>
    <p class="m-0 text-xs text-muted">Change it or give it a picture later: Library, Characters.</p>
    <UAlert v-if="failure" data-starter-error color="error" variant="subtle" :title="failure" role="alert" />
  </div>
</template>
