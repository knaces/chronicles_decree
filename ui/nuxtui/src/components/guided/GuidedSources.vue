<script setup lang="ts">
// Web material for a guided step: the provider's own search, pages the server
// reads, and pasted text. Page text is untrusted: it is shown and edited as
// plain text only.
import { computed, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import FormField from '@/components/container/FormField.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import UTextarea from '@nuxt/ui/components/Textarea.vue';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { icons } from '@/design/icons';
import { useDocumentLoreStore, useGuidedStore } from '@/stores';
import { DOCUMENT_TYPES } from '@/documents/document-text';
import { formatUiErrorMeta } from '@/stores/helpers';

const guided = useGuidedStore();
const reader = useDocumentLoreStore();
const documents = computed(() => (guided.activeKind === 'lorebook' ? (reader.run?.files ?? []) : []));

async function onDocument(value: unknown): Promise<void> {
  if (value instanceof File) await reader.open(value);
}
const pageUrl = ref('');
/** Pasted text starts open, a page that was read starts closed. */
const toggled = ref<Record<string, boolean>>({});
const sources = computed(() => guided.activeInput.sources);
const pageError = computed(() => formatUiErrorMeta(guided.pageError));

function isOpen(source: { id: string; url: string }): boolean {
  return toggled.value[source.id] ?? !source.url;
}

async function onReadPage(): Promise<void> {
  if (await guided.readPage(pageUrl.value)) pageUrl.value = '';
}
</script>

<template>
  <section data-guided-sources aria-label="Sources" class="flex min-w-0 flex-col gap-2">
    <h3 class="m-0 text-sm font-semibold text-highlighted">Sources</h3>
    <div v-if="guided.activeKind === 'lorebook'" class="flex min-w-0 flex-wrap items-center gap-2">
      <UFileUpload
        data-guided-add-document
        :model-value="null"
        :accept="DOCUMENT_TYPES"
        :multiple="false"
        :preview="false"
        variant="button"
        :disabled="reader.reading || reader.started"
        @update:model-value="onDocument"
      >
        <template #default="{ open }">
          <UButton
            label="Add document"
            icon="i-lucide-file-up"
            color="neutral"
            variant="outline"
            :loading="reader.reading"
            :disabled="reader.reading || reader.started"
            @click="open()"
          />
        </template>
      </UFileUpload>
      <span class="text-meta text-muted">PDF, Word, Markdown or text.</span>
    </div>
    <ul v-if="documents.length > 0" class="m-0 flex min-w-0 list-none flex-col gap-1 p-0">
      <li
        v-for="(file, index) in documents"
        :key="index"
        data-guided-document-item
        class="flex min-w-0 items-center gap-2 rounded-md border border-default px-2 py-1"
      >
        <span class="min-w-0 flex-1 text-meta wrap-anywhere text-highlighted">{{ file.name }}</span>
        <span class="text-meta text-muted">
          {{ file.text ? `${file.tokens.toLocaleString('en-US')} tokens` : 'scanned' }}<template v-if="file.pages">, {{ file.pages }} pages</template>
        </span>
        <UButton
          data-guided-document-item-remove
          :icon="icons.trash"
          :aria-label="`Remove ${file.name}`"
          :title="reader.started ? 'Reading has started' : `Remove ${file.name}`"
          color="neutral"
          variant="ghost"
          size="xs"
          class="touch-target"
          :disabled="reader.started"
          @click="reader.removeFile(index)"
        />
      </li>
    </ul>
    <UAlert
      v-if="reader.readError"
      data-guided-document-error
      color="error"
      variant="subtle"
      :title="reader.readError"
      role="alert"
    />
    <div class="flex min-w-0 flex-wrap items-center gap-x-6 gap-y-2">
      <FormField
        label="Search the web" help="Looks up pages to base the draft on."
        name="guided-web-search"
        orientation="horizontal"
        class="justify-start gap-2"
      >
        <USwitch
          data-guided-web-search
          :model-value="guided.webSearchActive"
          :disabled="guided.webSearchBlock !== null"
          @update:model-value="(value) => guided.setWebSearch(value === true)"
        />
      </FormField>
      <form
        class="flex min-w-0 flex-1 basis-80 flex-wrap items-center gap-2"
        @submit.prevent="onReadPage"
      >
        <UInput
          v-model="pageUrl"
          data-guided-page-url
          type="text"
          inputmode="url"
          aria-label="Page address"
          placeholder="https://... page to read"
          class="min-w-0 flex-1 basis-48"
        />
        <UButton
          data-guided-read-page
          type="submit"
          label="Read page"
          :icon="icons.globe"
          color="neutral"
          variant="outline"
          class="touch-target"
          :loading="guided.pageLoading"
          :disabled="pageUrl.trim().length === 0"
        />
        <UButton
          data-guided-add-text
          type="button"
          label="Add text"
          :icon="icons.plus"
          color="neutral"
          variant="outline"
          class="touch-target"
          @click="guided.addSourceText()"
        />
      </form>
    </div>
    <p data-guided-web-search-note class="m-0 text-meta text-muted">
      {{
        guided.webSearchBlock ??
        'With search on, the provider looks things up while it writes. It may bill each search, and what it finds adds input tokens the fit check cannot see.'
      }}
    </p>
    <UAlert
      v-if="pageError"
      data-guided-page-error
      color="error"
      variant="subtle"
      :title="pageError.message"
      description="If the site refuses to be read, copy its text and use Add text."
      role="alert"
    />
    <ul v-if="sources.length > 0" class="m-0 flex min-w-0 list-none flex-col gap-2 p-0">
      <li
        v-for="source in sources"
        :key="source.id"
        data-guided-source
        class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-2"
      >
        <div class="flex min-w-0 items-center gap-2">
          <UButton
            data-guided-source-toggle
            :icon="isOpen(source) ? icons.chevronDown : icons.chevronRight"
            :label="source.title || source.url || 'Pasted text'"
            :aria-expanded="isOpen(source)"
            color="neutral"
            variant="ghost"
            size="xs"
            class="min-w-0 flex-1 touch-target"
            @click="toggled[source.id] = !isOpen(source)"
          />
          <TokenCount :text="source.text" />
          <UButton
            data-guided-source-remove
            :icon="icons.trash"
            :aria-label="`Remove ${source.title || source.url || 'pasted text'}`"
            :title="`Remove ${source.title || source.url || 'pasted text'}`"
            color="neutral"
            variant="ghost"
            size="xs"
            class="touch-target"
            @click="guided.removeSource(source.id)"
          />
        </div>
        <template v-if="isOpen(source)">
          <p v-if="source.url" class="m-0 break-all text-meta text-muted">{{ source.url }}</p>
          <UInput
            v-else
            data-guided-source-title
            :model-value="source.title"
            aria-label="Source title"
            placeholder="Title (optional)"
            class="w-full"
            @update:model-value="(value) => guided.updateSource(source.id, { title: String(value) })"
          />
          <UTextarea
            data-guided-source-text
            :model-value="source.text"
            :rows="6"
            aria-label="Source text"
            placeholder="Paste the text here"
            class="w-full"
            @update:model-value="(value) => guided.updateSource(source.id, { text: String(value) })"
          />
        </template>
        <p v-if="source.truncated" data-guided-source-truncated class="m-0 text-meta text-warning">
          Only the first part of this long page was kept.
        </p>
      </li>
    </ul>
    <p v-if="sources.length > 0" class="m-0 text-meta text-muted">
      Cut what you do not need: every source is sent with the request.
    </p>
  </section>
</template>
