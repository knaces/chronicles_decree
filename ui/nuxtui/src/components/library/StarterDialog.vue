<script setup lang="ts">
// The first thing a new profile asks: what its library starts with. Nothing is
// added before the answer, and any answer, also "Nothing", is an import of the
// shipped cards with that selection. Closed without one, it asks again at the
// next start; after a profile reset it asks at once. Another window's answer
// closes it here too.
import { computed, onMounted, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import URadioGroup from '@nuxt/ui/components/RadioGroup.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { useLibraryStore, useStarterStore } from '@/stores';
import TemplatePicker from './import/TemplatePicker.vue';
import { buildTemplatesImportBody, countOf } from './import/import-helpers';
import type { TemplateSelection } from './import/import-helpers';

type Choice = 'default' | 'none' | 'choose';

const library = useLibraryStore();
const starter = useStarterStore();
const toasts = useOutcomeToasts();

const later = ref(false);
const choice = ref<Choice>('default');
const picked = ref<TemplateSelection>({ universes: [], characters: [] });

const universes = computed(() => starter.offer?.universes ?? []);
const characters = computed(() => starter.offer?.characters ?? []);
const everything = computed<TemplateSelection>(() => ({
  universes: universes.value.map((item) => item.name),
  characters: characters.value.map((item) => item.name),
}));
const busy = computed(() => library.templatesImport.loading);
const failure = computed(() => library.templatesImport.error);

const open = computed({
  get: () => starter.offer !== null && !later.value,
  set: (value) => (later.value = !value),
});
// A reset asks again, also in a window that put the question off before.
watch(
  () => starter.offer === null,
  (answered) => {
    if (answered) later.value = false;
  },
);
watch(
  open,
  () => {
    choice.value = 'default';
    picked.value = everything.value;
  },
  { immediate: true },
);
onMounted(() => {
  void library.loadTemplates();
});

const CHOICES = computed(() => [
  { value: 'default', label: 'Default set', description: `Everything that comes with the app: ${countOf(everything.value)}.` },
  { value: 'none', label: 'Nothing', description: 'An empty library, for your own cards.' },
  { value: 'choose', label: 'Choose', description: 'Pick them one by one.' },
]);
const selection = computed<TemplateSelection>(() => {
  if (choice.value === 'default') return everything.value;
  return choice.value === 'none' ? { universes: [], characters: [] } : picked.value;
});
const count = computed(() => selection.value.universes.length + selection.value.characters.length);
const reason = computed(() => (choice.value === 'choose' && count.value === 0 ? 'Tick at least one, or take Nothing.' : ''));

async function submit(): Promise<void> {
  if (busy.value || reason.value) return;
  const { universes: worlds, characters: people } = selection.value;
  const added = countOf(selection.value);
  const done = await library.importTemplates(buildTemplatesImportBody(worlds, people, 'skip'));
  if (done && count.value > 0) toasts.done(`Added ${added}.`);
}
</script>

<template>
  <DialogContainer v-model:open="open" title="What should your library start with?" wide :dismissible="!busy">
    <template #body>
      <div data-starter class="flex min-w-0 flex-col gap-4 p-3">
        <URadioGroup
          v-model="choice"
          data-starter-choice
          :items="CHOICES"
          legend="Universes and characters that are ready to play."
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
    <template #footer>
      <div class="flex flex-wrap items-center justify-end gap-2 border-t border-default p-2">
        <span v-if="reason" data-starter-reason class="text-xs text-muted">{{ reason }}</span>
        <UButton
          data-starter-submit
          type="button"
          class="touch-target"
          :label="count === 0 ? 'Start with nothing' : `Add ${count}`"
          :loading="busy"
          :disabled="busy || reason !== ''"
          @click="submit"
        />
      </div>
    </template>
  </DialogContainer>
</template>
