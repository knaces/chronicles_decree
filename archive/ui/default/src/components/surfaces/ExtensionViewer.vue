<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import { Button, Column, DataTable, Fieldset, Message, Select, SelectButton, Skeleton, Tag, useToast } from 'openvue';
import { useExtensionsStore } from '@/stores';
import type { ExtensionDefinitionView, ExtensionNamespaceDef, ExtensionRecord } from '@/stores';
import type { JsonValue } from '@/contracts/common';
import type { SurfaceContext } from '@/surfaces';
import { copyText, formatTimestamp, prettyJson } from './surface-utils';
import { useSurfaceChat } from './useSurfaceChat';
import {
  extensionColumns,
  extensionDisplayTitle,
  extensionRawJson,
  extensionRecordFor,
  extensionTableRows,
  isUndefinedNamespace,
  namespaceDefinition,
  rawExtensionRecord,
} from '../extensions/extension-helpers';
import type { ExtensionTableRow } from '../extensions/extension-helpers';

// Extension data viewer surface: per-chat definitions + records with
// extension/namespace/entry selectors, generic definition-driven table, raw
// JSON fallback, trusted renderer registry, revision/updated_at/entry keys,
// reload, and missing-definition notices.

const props = defineProps<{ context?: SurfaceContext }>();

const ext = useExtensionsStore();
const toast = useToast();
const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

const ready = ref(false);
const loading = ref(false);

async function load(force = false): Promise<void> {
  loading.value = true;
  try {
    const id = resolvedChatId.value;
    if (!id) {
      ready.value = true;
      return;
    }
    const opened = await ensureChat();
    if (!opened) {
      ready.value = true;
      return;
    }
    if (force) await ext.refresh(id);
    else await ext.ensureLoaded(id);
    ensureSelection();
  } finally {
    loading.value = false;
    ready.value = true;
  }
}

function ensureSelection(): void {
  if (ext.viewer.selectedExt === null && ext.extensionIds.length > 0) {
    ext.select(ext.extensionIds[0] ?? null);
    return;
  }
  if (ext.viewer.selectedExt !== null) {
    const namespaces = ext.namespacesFor(ext.viewer.selectedExt);
    if (
      ext.viewer.selectedNamespace !== null &&
      !namespaces.some((entry) => entry.name === ext.viewer.selectedNamespace)
    ) {
      ext.select(ext.viewer.selectedExt, namespaces[0]?.name ?? null);
    } else if (ext.viewer.selectedNamespace === null && namespaces.length > 0) {
      ext.select(ext.viewer.selectedExt, namespaces[0]?.name ?? null);
    }
  }
}

onMounted(() => {
  void load(false);
});

watch(
  () => ext.viewer.selectedExt,
  () => {
    ensureSelection();
  },
);

watch(
  () => ext.extensionIds.length,
  () => {
    ensureSelection();
  },
);

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function readString(
  source: ExtensionDefinitionView | ExtensionNamespaceDef | null | undefined,
  key: string,
): string {
  if (!source || !isPlainRecord(source)) return '';
  const value = source[key];
  return typeof value === 'string' ? value.trim() : '';
}

function countNamespaceFields(namespace: ExtensionNamespaceDef): number {
  if (!isPlainRecord(namespace)) return 0;
  const fields = namespace.fields;
  return Array.isArray(fields) ? fields.length : 0;
}

const selectedExt = computed(() => ext.viewer.selectedExt);
const selectedNamespace = computed(() => ext.viewer.selectedNamespace);
const definition = computed(() =>
  selectedExt.value ? ext.definitionFor(selectedExt.value) : null,
);
const namespaceDef = computed(() => namespaceDefinition(definition.value, selectedNamespace.value));
const definitionDescription = computed(() => readString(definition.value, 'description'));
const selectedNamespaceSection = computed(() => readString(namespaceDef.value, 'section'));
const namespaceSummaries = computed(() =>
  (definition.value?.namespaces ?? []).map((namespace) => ({
    name: namespace.name,
    label: namespace.label,
    section: readString(namespace, 'section'),
    fieldCount: countNamespaceFields(namespace),
  })),
);
const rawDefinitionJson = computed(() => {
  const extUid = selectedExt.value;
  if (!extUid) return '';
  const match = (ext.rawDefinitions ?? []).find(
    (entry) =>
      isPlainRecord(entry) && typeof entry.ext_uid === 'string' && entry.ext_uid.trim() === extUid,
  );
  return match ? prettyJson(match) : '';
});
const rawDefinitionsJson = computed(() =>
  (ext.rawDefinitions ?? []).length > 0 ? prettyJson(ext.rawDefinitions) : '',
);
const entries = computed<ExtensionRecord[]>(() => ext.selectedEntries);
const selectedRecord = computed<ExtensionRecord | null>(() =>
  extensionRecordFor(entries.value, ext.viewer.selectedEntry),
);
const rawTarget = computed<ExtensionRecord | null>(
  () => selectedRecord.value ?? entries.value[0] ?? null,
);
const columns = computed(() =>
  extensionColumns(definition.value, namespaceDef.value, entries.value),
);
const rows = computed(() => extensionTableRows(entries.value, columns.value));
const undefinedNamespace = computed(() =>
  isUndefinedNamespace(definition.value, selectedNamespace.value, ext.records),
);
const missingDefinition = computed(() => selectedExt.value !== null && definition.value === null);
const renderer = computed(() => {
  if (!selectedExt.value) return null;
  return ext.rendererFor(selectedExt.value, selectedNamespace.value);
});
const mode = computed(() => ext.viewer.mode);
/** Missing definitions/namespaces always force the raw fallback view. */
const activeMode = computed<'table' | 'raw'>(() =>
  missingDefinition.value || undefinedNamespace.value ? 'raw' : mode.value,
);

const extensionOptions = computed(() =>
  ext.extensionIds.map((id) => ({
    value: id,
    label: extensionDisplayTitle(ext.definitionFor(id), id),
  })),
);
const namespaceOptions = computed(() =>
  ext.selectedNamespaces.map((entry) => ({
    value: entry.name,
    label: entry.defined ? entry.label : `${entry.label} (raw)`,
  })),
);
const entryOptions = computed(() =>
  entries.value.map((record) => ({
    value: record.entry,
    label: `${record.entry} (rev ${record.revision})`,
  })),
);

const rawTextView = computed(() => {
  const record = rawTarget.value;
  if (!record) return '';
  return prettyJson(rawExtensionRecord(record));
});
const rawSingleValue = computed(() => {
  const record = rawTarget.value;
  return record ? extensionRawJson(record.value as JsonValue) : '';
});
const emptyChat = computed(
  () => ready.value && !loading.value && !ext.loading && ext.extensionIds.length === 0,
);

function onExtChange(value: unknown): void {
  if (typeof value === 'string' && value.length > 0) ext.select(value);
  else ext.select(null);
}

function onNamespaceChange(value: unknown): void {
  const current = ext.viewer.selectedExt;
  if (typeof value === 'string' && value.length > 0) ext.select(current, value);
  else ext.select(current, null);
}

function onEntryChange(value: unknown): void {
  const current = ext.viewer.selectedExt;
  const namespace = ext.viewer.selectedNamespace;
  if (typeof value === 'string' && value.length > 0) ext.select(current, namespace, value);
}

function setMode(modeValue: 'table' | 'raw'): void {
  ext.setMode(modeValue);
}

const modeOptions = [
  { label: 'Table', value: 'table' as const },
  { label: 'Raw JSON', value: 'raw' as const },
];

function isModeDisabled(option: { value: string }): boolean {
  return option.value === 'table' && (missingDefinition.value || undefinedNamespace.value);
}

function onModeSelect(value: unknown): void {
  if (value === 'table' || value === 'raw') setMode(value);
}

function cellValue(row: unknown, key: string): string {
  if (!row || typeof row !== 'object') return '';
  const cells = (row as ExtensionTableRow).cells;
  return cells?.[key] ?? '';
}

function rowUpdatedAt(row: unknown): string {
  if (!row || typeof row !== 'object') return '';
  return formatTimestamp((row as ExtensionTableRow).updated_at);
}

function rowValue(row: unknown): string {
  if (!row || typeof row !== 'object') return '';
  return extensionRawJson((row as ExtensionTableRow).value);
}

async function copyJson(): Promise<void> {
  const text = rawTextView.value;
  if (!text) return;
  const ok = await copyText(text);
  toast.add({
    severity: ok ? 'success' : 'error',
    summary: ok ? 'Record JSON copied' : 'Copy failed',
    detail: rawTarget.value?.entry ?? '',
    life: 1800,
    group: 'extensions',
  });
}
</script>

<template>
  <div class="ext-viewer u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Extension data viewer">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Extension data</strong>
        <span v-if="resolvedChatId" class="u-muted" style="font-size: 0.78rem">
          chat {{ resolvedChatId }}
        </span>
      </div>
      <Button
        label="Reload"
        size="small"
        text
        :loading="loading || ext.loading"
        :disabled="!resolvedChatId || !activeMatches"
        @click="load(true)"
      />
    </header>

    <Message v-if="!resolvedChatId" severity="info" :closable="false">
      Open a chat to view its extension data.
    </Message>
    <Message v-else-if="!activeMatches" severity="info" :closable="false">
      This view is pinned to chat {{ resolvedChatId }}, which is not the active chat in this
      window. Open that chat to view its extension records.
    </Message>

    <template v-else>
      <div v-if="!ready || (ext.loading && ext.extensionIds.length === 0)" class="u-col u-gap-2">
        <Skeleton width="60%" height="1.2rem" />
        <Skeleton width="100%" height="2rem" />
        <Skeleton width="100%" height="5rem" />
      </div>

      <Message v-else-if="ext.error" severity="error" :closable="false">
        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <span>{{ ext.error.message }}</span>
          <Button label="Retry" size="small" text @click="load(true)" />
        </div>
      </Message>

      <div v-else-if="emptyChat" class="u-muted ext-viewer-empty">
        No extension definitions or records are attached to this chat yet. Records are created by
        /store commands (for example /store ext namespace entry set {"{"}...{"}"}).
      </div>

      <template v-else>
        <div class="ext-viewer-selectors">
          <div class="u-col u-gap-1">
            <label class="ext-label" for="ext-viewer-ext">Extension</label>
            <Select
              input-id="ext-viewer-ext"
              :model-value="selectedExt"
              :options="extensionOptions"
              option-label="label"
              option-value="value"
              fluid
              @update:model-value="onExtChange"
            />
          </div>
          <div class="u-col u-gap-1">
            <label class="ext-label" for="ext-viewer-namespace">Namespace</label>
            <Select
              input-id="ext-viewer-namespace"
              :model-value="selectedNamespace"
              :options="namespaceOptions"
              option-label="label"
              option-value="value"
              :disabled="namespaceOptions.length === 0"
              fluid
              @update:model-value="onNamespaceChange"
            />
          </div>
          <div class="u-col u-gap-1">
            <label class="ext-label" for="ext-viewer-entry">Entry</label>
            <Select
              input-id="ext-viewer-entry"
              :model-value="ext.viewer.selectedEntry"
              :options="entryOptions"
              option-label="label"
              option-value="value"
              :disabled="entryOptions.length === 0"
              fluid
              @update:model-value="onEntryChange"
            />
          </div>
        </div>

        <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <SelectButton
            :model-value="activeMode"
            :options="modeOptions"
            option-label="label"
            option-value="value"
            :option-disabled="isModeDisabled"
            :allow-empty="false"
            size="small"
            aria-label="Extension view mode"
            @update:model-value="onModeSelect"
          />
          <span v-if="selectedExt" class="u-muted" style="font-size: 0.75rem">
            {{ ext.recordsFor(selectedExt, selectedNamespace ?? '').length }} record(s)
          </span>
          <span v-if="renderer" class="u-muted" style="font-size: 0.75rem">
            Trusted renderer active
          </span>
          <span v-if="namespaceDef?.label" class="u-muted" style="font-size: 0.75rem">
            {{ namespaceDef.label }}
            <template v-if="selectedNamespaceSection"> - {{ selectedNamespaceSection }}</template>
          </span>
        </div>

        <Message v-if="missingDefinition && selectedExt" severity="warn" :closable="false">
          No definition was found for extension "{{ selectedExt }}". Showing raw records; records
          from missing definitions are not injected into prompts.
        </Message>
        <Message v-else-if="undefinedNamespace" severity="warn" :closable="false">
          Namespace "{{ selectedNamespace }}" has no definition; showing raw records.
        </Message>

        <div v-if="definition" class="ext-definition-meta u-col u-gap-1">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <strong style="font-size: 0.86rem">{{ extensionDisplayTitle(definition, selectedExt ?? '') }}</strong>
            <Tag :value="`ext ${definition.ext_uid}`" severity="secondary" />
            <Tag
              v-if="namespaceSummaries.length > 0"
              :value="`${namespaceSummaries.length} namespaces`"
              severity="info"
            />
          </div>
          <p v-if="definitionDescription" class="u-muted" style="margin: 0; font-size: 0.78rem">
            {{ definitionDescription }}
          </p>
          <div
            v-if="namespaceSummaries.length > 0"
            class="u-flex u-gap-1"
            style="flex-wrap: wrap; align-items: center"
          >
            <Tag
              v-for="ns in namespaceSummaries"
              :key="ns.name"
              :value="`${ns.label}${ns.section ? ` - ${ns.section}` : ''}${ns.fieldCount > 0 ? ` - ${ns.fieldCount} fields` : ''}`"
              :severity="ns.name === selectedNamespace ? 'info' : 'secondary'"
            />
          </div>
          <Fieldset
            v-if="rawDefinitionJson"
            legend="Raw definition JSON"
            :toggleable="true"
            :collapsed="true"
            class="ext-details"
          >
            <pre class="ext-raw">{{ rawDefinitionJson }}</pre>
          </Fieldset>
        </div>

        <Fieldset
          v-if="missingDefinition && rawDefinitionsJson"
          legend="Raw definitions payload"
          :toggleable="true"
          :collapsed="true"
          class="ext-details"
        >
          <pre class="ext-raw">{{ rawDefinitionsJson }}</pre>
        </Fieldset>

        <div v-if="entries.length === 0" class="u-muted ext-viewer-empty">
          No records in this namespace yet. Records update through /store commands.
        </div>

        <div v-else-if="activeMode === 'raw'" class="u-col u-gap-2">
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <span v-if="rawTarget" class="u-muted" style="font-size: 0.78rem">
              {{ rawTarget.entry }} - revision {{ rawTarget.revision }} - updated
              {{ formatTimestamp(rawTarget.updated_at) }}
            </span>
            <Button label="Copy JSON" size="small" text @click="copyJson" />
          </div>
          <pre class="ext-raw">{{ rawTextView }}</pre>
          <Fieldset
            v-if="rawTarget"
            legend="Value only"
            :toggleable="true"
            :collapsed="true"
            class="ext-details"
          >
            <pre class="ext-raw">{{ rawSingleValue }}</pre>
          </Fieldset>
        </div>

        <template v-else>
          <div v-if="renderer" class="ext-renderer u-col u-gap-2">
            <component
              :is="renderer"
              :records="entries"
              :record="selectedRecord"
              :definition="definition"
              :namespace="namespaceDef"
            />
          </div>
          <Message v-else-if="columns.length === 0" severity="info" :closable="false">
            This namespace's records are not object values; showing raw JSON.
          </Message>
          <DataTable
            v-if="!renderer && columns.length > 0"
            :value="rows"
            data-key="entry"
            size="small"
            class="ext-table"
          >
            <Column field="entry" header="Entry" />
            <Column
              v-for="column in columns"
              :key="column.key"
              :field="column.key"
              :header="column.label"
            >
              <template #body="{ data }">
                <span class="ext-cell">{{ cellValue(data, column.key) }}</span>
              </template>
            </Column>
            <Column field="revision" header="Rev" style="width: 4rem" />
            <Column header="Updated">
              <template #body="{ data }">
                <span class="ext-cell">{{ rowUpdatedAt(data) }}</span>
              </template>
            </Column>
          </DataTable>
          <div
            v-if="!renderer && columns.length === 0"
            class="ext-fallback-raw u-col u-gap-2"
          >
            <div v-for="row in rows" :key="row.entry" class="u-col u-gap-1">
              <span class="u-muted" style="font-size: 0.75rem">
                {{ row.entry }} - revision {{ row.revision }} - updated
                {{ formatTimestamp(row.updated_at) }}
              </span>
              <pre class="ext-raw">{{ rowValue(row) }}</pre>
            </div>
          </div>
        </template>

        <p class="u-muted ext-footer-note">
          Records are read-only here; mutate them with /store commands (or regex/action-captured
          commands). They never enter chat history and appear in prompts only as current-state
          volatile tail data.
        </p>
      </template>
    </template>
  </div>
</template>

<style scoped>
.ext-viewer {
  min-width: 0;
  min-height: 0;
}
.ext-viewer-empty {
  padding: 0.75rem 0.25rem;
  font-size: 0.85rem;
}
.ext-viewer-selectors {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: 0.5rem;
  min-width: 0;
}
.ext-label {
  font-size: 0.75rem;
  font-weight: 600;
}
.ext-definition-meta {
  padding: 0.5rem;
  border-radius: 6px;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  min-width: 0;
}
.ext-cell {
  font-size: 0.78rem;
  overflow-wrap: anywhere;
}
.ext-raw {
  margin: 0;
  padding: 0.5rem;
  border-radius: 6px;
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.08));
  font-size: 0.75rem;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
  max-height: 18rem;
  overflow-y: auto;
}
.ext-details {
  font-size: 0.75rem;
}
.ext-table {
  min-width: 0;
}
.ext-footer-note {
  margin: 0;
  font-size: 0.72rem;
}
</style>
