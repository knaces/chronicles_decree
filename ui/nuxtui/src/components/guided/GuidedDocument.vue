<script setup lang="ts">
// Writing a lorebook from documents, part by part: what it will about cost, and
// how far it has come. The documents are listed with the other sources.
import { computed, ref, watch } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import FormField from '@/components/container/FormField.vue';
import NumberPicks from '@/components/config-form/NumberPicks.vue';
import { tokenPicks } from '@/shared/number-picks';
import { icons } from '@/design/icons';
import { useDocumentLoreStore, useGuidedStore } from '@/stores';
import { PART_TOKEN_PICKS } from '@/stores/documentLore';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';

const reader = useDocumentLoreStore();
const guided = useGuidedStore();
const toasts = useOutcomeToasts();

const run = computed(() => reader.run);
const picks = tokenPicks(PART_TOKEN_PICKS);

const done = computed(() => reader.parts.filter((part) => part.state === 'done').length);
const failed = computed(() => reader.parts.filter((part) => part.state === 'failed'));
const total = computed(() => reader.parts.length);
const emptyPages = computed(() => run.value?.files.reduce((sum, file) => sum + (file.emptyPages ?? 0), 0) ?? 0);
const entryCount = computed(
  () => run.value?.parts.reduce((sum, part) => sum + (part.entries?.length ?? 0), 0) ?? 0,
);
const complete = computed(() => run.value?.draftJson !== undefined);

const sizeText = ref('');
watch(
  () => run.value?.partTokens,
  (value) => {
    sizeText.value = value ? String(value) : '';
  },
  { immediate: true },
);

const number = (value: number) => value.toLocaleString('en-US');

const costText = computed(() => {
  const estimate = reader.estimate;
  if (!estimate) return '';
  if (estimate.included) return "Included in your subscription with this model.";
  if (estimate.cost === null) return 'The price of this model is not known.';
  const cost = estimate.cost < 0.01 ? 'less than $0.01' : `about $${estimate.cost.toFixed(2)}`;
  return `Cost ${cost} at the listed price.`;
});

const pageNote = computed(() => {
  const pages = reader.scannedPages;
  if (!emptyPages.value) return null;
  if (!reader.takesPdf || !pages) {
    return {
      color: 'warning' as const,
      title: `${emptyPages.value} ${emptyPages.value === 1 ? 'page has' : 'pages have'} no text and will not be read`,
      description:
        'They may be scanned pictures. Pick a connection whose model takes PDF files, or set "PDF files" to On in the connection.',
    };
  }
  const fee = reader.chargesForReading
    ? ' On OpenRouter, a model that cannot read PDFs itself costs $2 more per 1,000 pages for text recognition.'
    : '';
  return {
    color: 'info' as const,
    title: `${pages} scanned ${pages === 1 ? 'page is' : 'pages are'} sent as PDF`,
    description: `The model reads the pictures itself, which is less exact than text and billed by the page, so the estimate is rough.${fee}`,
  };
});

const startLabel = computed(() => {
  if (!reader.started) return 'Generate';
  return failed.value.length > 0 && done.value + failed.value.length === total.value
    ? `Retry ${failed.value.length} failed ${failed.value.length === 1 ? 'part' : 'parts'}`
    : 'Resume';
});

const startBlock = computed(() => {
  if (!guided.activeConnectionId) return 'Select a chat connection.';
  if (total.value === 0) return 'There is nothing this connection can read.';
  if (guided.hasLiveRequest) return 'Wait for the draft being written, or stop it.';
  return null;
});

async function start(): Promise<void> {
  await reader.start();
  const current = reader.run;
  if (current?.draftJson && !current.stopped) toasts.done(`The lorebook ${current.name} is ready to review`);
}
</script>

<template>
  <section v-if="run" data-guided-document aria-label="Reading the material" class="flex min-w-0 flex-col gap-2">
    <p v-if="total" class="m-0 text-meta text-muted" data-guided-document-size>
      With a document attached, the material is read in {{ total }}
      {{ total === 1 ? 'part' : 'parts' }} and joined into one lorebook. Describe it is optional: it
      says what to take.
    </p>
    <UAlert
      v-if="pageNote"
      data-guided-document-pages
      :color="pageNote.color"
      variant="subtle"
      :title="pageNote.title"
      :description="pageNote.description"
    />

    <template v-if="!reader.started && run.files.some((file) => file.text)">
      <FormField
        label="Part size (tokens)"
        help="A long document is read in parts of about this size, one after another. Smaller parts give more detailed entries and cost a little more. A part and the instructions must fit the connection's context."
      >
        <UInput
          v-model="sizeText"
          data-guided-document-part-size
          type="number"
          :min="500"
          class="w-40"
          @change="reader.setPartTokens(Number(sizeText))"
        />
        <NumberPicks
          label="Part size"
          :model-value="run.partTokens"
          :picks="picks"
          class="mt-1.5"
          @update:model-value="(value) => value && reader.setPartTokens(value)"
        />
      </FormField>
    </template>

    <p v-if="!complete && reader.estimate" class="m-0 text-meta text-muted" data-guided-document-estimate>
      Estimate{{ reader.started ? ' for what is left' : '' }}: about
      {{ number(reader.estimate.inputTokens) }} tokens sent and
      {{ number(reader.estimate.outputTokens) }} written. {{ costText }}
    </p>

    <template v-if="reader.started">
      <UProgress
        :model-value="done"
        :max="total"
        aria-label="Parts read"
        data-guided-document-progress
      />
      <p class="m-0 text-meta text-muted" role="status" data-guided-document-status>
        <template v-if="reader.running">{{ reader.active?.label }}. </template>
        {{ done }} of {{ total }} parts read, {{ entryCount }} entries found before joining repeats.
      </p>
    </template>

    <UAlert
      v-if="run.stopped && !reader.running"
      data-guided-document-stopped
      color="warning"
      variant="subtle"
      :title="run.stopped"
    />
    <UAlert
      v-else-if="failed.length > 0 && !reader.running"
      color="warning"
      variant="subtle"
      :title="`${failed.length} ${failed.length === 1 ? 'part' : 'parts'} failed`"
      :description="failed[0].error"
    />

    <div v-if="!complete" class="flex min-w-0 flex-wrap items-center gap-2">
      <UButton
        v-if="reader.running"
        data-guided-document-stop
        :icon="icons.stop"
        label="Stop"
        color="neutral"
        variant="outline"
        class="touch-target"
        :loading="reader.active?.stopping"
        @click="reader.stop()"
      />
      <template v-else>
        <UButton
          data-guided-document-start
          :icon="icons.play"
          :label="startLabel"
          color="primary"
          class="touch-target"
          :disabled="startBlock !== null || reader.active !== null"
          @click="start"
        />
        <UButton
          v-if="done > 0"
          data-guided-document-use
          label="Use what is read"
          title="Make the draft from the finished parts and leave the rest out"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="reader.useDone()"
        />
        <span v-if="startBlock" class="text-meta text-muted">{{ startBlock }}</span>
      </template>
    </div>
    <p v-else class="m-0 text-meta text-muted" data-guided-document-ready>
      The draft is under Drafts. Check the entries, then finish to save them.
    </p>
    <UButton
      v-if="reader.started && !reader.running"
      data-guided-document-remove
      :icon="icons.trash"
      label="Remove the documents and their draft"
      color="neutral"
      variant="ghost"
      size="xs"
      class="self-start touch-target"
      @click="reader.discard()"
    />
    <p v-if="reader.running" class="m-0 text-meta text-muted">
      You can close this window; reading goes on while the app stays open.
    </p>
  </section>
</template>
