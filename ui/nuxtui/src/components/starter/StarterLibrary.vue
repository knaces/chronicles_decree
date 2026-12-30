<script setup lang="ts">
// Guided start: what the library starts with. Nothing is added before the
// answer, and any answer of a new profile, also "Nothing", is an import of the
// shipped cards with that selection: that is what the server remembers. The
// shipped lorebooks are left to Templates; they are not part of the start.
import { computed, reactive, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useLibraryStore, useStarterStore } from '@/stores';
import TemplatePicker from '@/components/library/import/TemplatePicker.vue';
import { NO_TEMPLATES, buildTemplatesImportBody, countOf, templateCount } from '@/components/library/import/import-helpers';
import type { TemplateSelection } from '@/components/library/import/import-helpers';
import type { StarterStep } from './step';

type Choice = 'default' | 'none' | 'choose';

const library = useLibraryStore();
const starter = useStarterStore();
const toasts = useOutcomeToasts();

const universes = computed(() => starter.shipped?.universes ?? []);
const characters = computed(() => starter.shipped?.characters ?? []);
const everything = computed<TemplateSelection>(() => ({
  ...NO_TEMPLATES,
  universes: universes.value.map((item) => item.name),
  characters: characters.value.map((item) => item.name),
}));
const choice = ref<Choice>(starter.pending ? 'default' : 'none');
const picked = ref<TemplateSelection>(everything.value);
const busy = computed(() => library.templatesImport.loading);
const failure = computed(() => library.templatesImport.error);

const CHOICES = computed(() => [
  { value: 'default', label: 'Default set', description: `Everything that comes with the app: ${countOf(everything.value)}.` },
  {
    value: 'none',
    label: 'Nothing',
    description: starter.pending ? 'An empty library, for your own cards.' : 'Leave the library as it is.',
  },
  { value: 'choose', label: 'Choose', description: 'Pick them one by one.' },
]);
const selection = computed<TemplateSelection>(() => {
  if (choice.value === 'default') return everything.value;
  return choice.value === 'none' ? NO_TEMPLATES : picked.value;
});
const count = computed(() => templateCount(selection.value));

async function submit(): Promise<boolean> {
  if (count.value === 0 && !starter.pending) return true;
  const added = countOf(selection.value);
  const done = await library.importTemplates(buildTemplatesImportBody(selection.value, 'skip'));
  if (done && count.value > 0) toasts.done(`Added ${added}.`);
  return Boolean(done);
}

defineExpose<StarterStep>(
  reactive({
    label: computed(() => {
      if (count.value > 0) return `Add ${count.value}`;
      return starter.pending ? 'Start with nothing' : 'Finish';
    }),
    busy,
    blocked: computed(() => (choice.value === 'choose' && count.value === 0 ? 'Tick at least one, or take Nothing.' : '')),
    typed: false,
    skip: '',
    submit,
  }),
);
</script>

<template>
  <div data-starter-library class="flex min-w-0 flex-col gap-4">
    <URadioGroup
      v-model="choice"
      data-starter-choice
      :items="CHOICES"
      legend="What should your library start with? These universes and characters are ready to play."
      orientation="horizontal"
      variant="card"
      :disabled="busy"
      :ui="{ fieldset: 'gap-3 max-sm:flex-col', item: 'min-w-0 flex-1', label: 'font-semibold' }"
    />
    <TemplatePicker
      v-if="choice === 'choose'"
      v-model="picked"
      :universes="universes"
      :characters="characters"
      :disabled="busy"
    />
    <p class="m-0 text-xs text-muted">
      You can add any of them later: Library, Universes or Characters, the ... menu, Templates.
    </p>
    <UAlert v-if="failure" data-starter-error color="error" variant="subtle" :title="failure.message" role="alert" />
  </div>
</template>
