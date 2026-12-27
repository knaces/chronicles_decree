<script setup lang="ts">
// A problem report: the text the server wrote, editable, to copy or save. The
// note stays in this window and is only put on top of the text. Edited text is
// never replaced without asking: the texts switch waits until edits are undone.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import FormField from '@/components/container/FormField.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import { downloadBlob } from '@/components/library/editors/download';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { icons } from '@/design/icons';
import { useProblemReportStore } from '@/stores/problemReport';

const report = useProblemReportStore();
const toasts = useOutcomeToasts();

const note = ref('');
const draft = ref(report.text);
const includeTexts = ref(false);
/** What was copied or saved last. */
const kept = ref('');

watch(() => report.text, (text) => (draft.value = text));

const edited = computed(() => draft.value !== report.text);
const ready = computed(() => draft.value.trim().length > 0 && !report.loading);
const whole = computed(() => {
  const what = note.value.trim();
  return what ? `## What happened\n\n${what}\n\n${draft.value}` : draft.value;
});
const unsaved = computed(() => (edited.value || note.value.trim().length > 0) && kept.value !== whole.value);

async function setIncludeTexts(value: boolean): Promise<void> {
  includeTexts.value = value;
  await report.write(value);
  // The text on screen is still the earlier one.
  if (report.error) includeTexts.value = !value;
}

async function copy(): Promise<void> {
  const text = whole.value;
  if (await copyToClipboard(text)) {
    kept.value = text;
    toasts.done('Report copied');
  } else {
    toasts.failed('The browser did not allow copying', 'Save the report as a file instead.');
  }
}

function save(): void {
  const day = new Date().toISOString().slice(0, 10);
  if (downloadBlob(new Blob([whole.value], { type: 'text/markdown' }), `problem-report-${day}.md`)) kept.value = whole.value;
  else toasts.failed('The report could not be saved', 'Copy it instead.');
}
</script>

<template>
  <DialogContainer
    mode="modal"
    wide
    open
    title="Problem report"
    :unsaved="unsaved"
    @update:open="report.close()"
  >
    <template #body>
      <div data-problem-report class="flex min-h-0 flex-col gap-3 p-3">
        <p class="m-0 text-sm text-muted">
          Nothing is sent. Read it, then copy or save it and give it to whoever helps you.
        </p>
        <FormField label="What happened?" name="report-note" help="Put on top of the report as you write it.">
          <UTextarea v-model="note" data-report-note :rows="2" autoresize :maxrows="6" class="w-full" />
        </FormField>
        <FormField
          label="Include chat texts"
          name="report-texts"
          :help="
            edited
              ? 'Undo your edits first; this writes the report anew.'
              : 'Off: messages, prompts and story names are shown only by their size. Keys, addresses, account names and file paths are left out either way.'
          "
        >
          <USwitch
            data-report-texts
            :model-value="includeTexts"
            :disabled="edited || report.loading"
            aria-label="Include chat texts"
            @update:model-value="setIncludeTexts"
          />
        </FormField>
        <UAlert
          v-if="report.error"
          color="error"
          variant="subtle"
          title="The report could not be written"
          :description="report.error.message"
          role="alert"
        >
          <template #actions>
            <UButton label="Try again" size="xs" color="neutral" variant="outline" @click="report.write(includeTexts)" />
          </template>
        </UAlert>
        <FormField label="Report" name="report-text">
          <template v-if="edited" #hint>
            <UButton
              data-report-undo
              label="Undo my edits"
              size="xs"
              color="neutral"
              variant="ghost"
              @click="draft = report.text"
            />
          </template>
          <UTextarea
            v-model="draft"
            data-report-text
            :rows="16"
            :loading="report.loading"
            :disabled="report.loading"
            spellcheck="false"
            :ui="{ base: 'font-mono text-xs' }"
            class="w-full"
          />
        </FormField>
      </div>
    </template>
    <template #footer>
      <ContainerFooter>
        <UButton
          data-report-save
          :icon="icons.download"
          label="Save as file"
          color="neutral"
          variant="outline"
          class="touch-target"
          :disabled="!ready"
          @click="save"
        />
        <UButton data-report-copy :icon="icons.copy" label="Copy" class="touch-target" :disabled="!ready" @click="copy" />
      </ContainerFooter>
    </template>
  </DialogContainer>
</template>
