<script setup lang="ts">
// Read-only extension data viewer (chat.context section): records grouped by
// (ext_uid, namespace) from the active chat store mirror; trusted renderer
// registry first (`ext_uid:namespace` then `ext_uid`), then a generic table
// driven by definition namespace fields, else raw JSON fallback with explicit
// notices for missing definitions/namespaces/non-object values. Definitions
// are shown as collapsed raw JSON. Mutations happen only through commands
// (e.g. /store); this view never renders edit/delete controls.
import { computed, ref, watch } from 'vue';
import type { Component } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import UTable from '@nuxt/ui/components/Table.vue';
import type { TableColumn } from '@nuxt/ui/components/Table.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import { icons } from '@/design/icons';
import { useChatStore } from '@/stores';
import type { ExtensionRecordView } from '@/contracts/wire.generated';
import { copyToClipboard } from './context-helpers';
import {
  extensionDefinitionsJson,
  extensionDisplayTitle,
  extensionGroupView,
  extensionJson,
  extensionRecordJson,
  extensionRecordKey,
  extensionValueJson,
  groupExtensionRecords,
  parseExtensionDefinitions,
} from './extension-helpers';
import type {
  ExtensionColumn,
  ExtensionGroupView,
  ExtensionTableRow,
} from './extension-helpers';
import { getExtensionRenderer } from './extension-renderers';

const props = defineProps<{ chatId?: string | null }>();

const chat = useChatStore();

const resolvedChatId = computed<string | null>(
  () => props.chatId ?? chat.activeChatId ?? null,
);
const loading = computed(() => Boolean(chat.extensionsLoading));
const error = computed(() => chat.extensionsError ?? null);
const rawDefinitions = computed<unknown[]>(() =>
  Array.isArray(chat.extensionDefinitions) ? chat.extensionDefinitions : [],
);
const records = computed<ExtensionRecordView[]>(() =>
  Array.isArray(chat.extensionRecords) ? chat.extensionRecords : [],
);

// Auto-load once per chat on mount/chat change; Refresh always reloads.
let requestedFor: string | null = null;

function ensureLoaded(id: string | null): void {
  if (!id) {
    requestedFor = null;
    return;
  }
  if (requestedFor === id) return;
  requestedFor = id;
  void chat.loadExtensions(id);
}

watch(resolvedChatId, (id) => ensureLoaded(id), { immediate: true });

function refresh(): void {
  const id = resolvedChatId.value;
  if (!id) return;
  void chat.loadExtensions(id);
}

function tableColumnsFor(columns: readonly ExtensionColumn[]): TableColumn<ExtensionTableRow>[] {
  const entryColumn: TableColumn<ExtensionTableRow> = {
    id: 'entry',
    header: 'Entry',
    cell: (ctx: { row: { original: ExtensionTableRow } }) => String(ctx.row.original.entry),
  };
  const fieldColumns: TableColumn<ExtensionTableRow>[] = columns.map((column) => ({
    id: `field:${column.key}`,
    header: column.label,
    cell: (ctx: { row: { original: ExtensionTableRow } }) =>
      ctx.row.original.cells[column.key] ?? '-',
  }));
  return [entryColumn, ...fieldColumns];
}

interface RenderGroup extends ExtensionGroupView {
  renderer: Component | null;
  tableColumns: TableColumn<ExtensionTableRow>[];
}

const definitions = computed(() => parseExtensionDefinitions(rawDefinitions.value));

const renderedGroups = computed<RenderGroup[]>(() =>
  groupExtensionRecords(records.value)
    .map((group) => extensionGroupView(group, definitions.value))
    .map((group) => ({
      ...group,
      renderer: getExtensionRenderer(group.extUid, group.namespace),
      tableColumns: tableColumnsFor(group.columns),
    })),
);

const definitionsJson = computed(() => extensionDefinitionsJson(rawDefinitions.value));
const definitionsOpen = ref(false);
const copiedKey = ref<string | null>(null);

function setDefinitionsOpen(open: boolean): void {
  definitionsOpen.value = open;
}

const showLoading = computed(
  () => loading.value && renderedGroups.value.length === 0 && rawDefinitions.value.length === 0,
);

const errorDescription = computed(() => {
  const failure = error.value;
  if (!failure) return undefined;
  const parts: string[] = [];
  if (failure.code) parts.push(`Code: ${failure.code}`);
  if (failure.requestId) parts.push(`Request ID: ${failure.requestId}`);
  return parts.length > 0 ? parts.join(' - ') : undefined;
});

async function copyRecord(record: ExtensionRecordView): Promise<void> {
  const ok = await copyToClipboard(extensionRecordJson(record));
  copiedKey.value = ok ? extensionRecordKey(record) : null;
}
</script>

<template>
  <section
    data-extension-viewer
    class="flex min-w-0 flex-col gap-2"
    aria-label="Extension data viewer"
  >
    <div class="flex flex-wrap items-center justify-between gap-2">
      <h3 class="m-0 text-compact font-semibold text-highlighted">Extension data</h3>
      <UButton
        :icon="icons.refreshCw"
        label="Refresh"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        :loading="loading"
        :disabled="!resolvedChatId"
        data-extension-refresh
        @click="refresh"
      />
    </div>

    <UAlert
      v-if="!resolvedChatId"
      color="info"
      variant="subtle"
      title="Open a chat to view its extension data."
      data-extension-no-chat
    />

    <template v-else>
      <p class="m-0 text-meta text-muted" data-extension-readonly>
        Extension records are read-only here; changes happen only through commands (e.g. /store &lt;ext_uid&gt; &lt;namespace&gt; &lt;entry&gt; set ...).
      </p>

      <UAlert
        v-if="error"
        color="error"
        variant="subtle"
        :title="error.message"
        :description="errorDescription"
        role="alert"
        data-extension-error
      >
        <template #actions>
          <UButton
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            class="touch-target"
            :loading="loading"
            data-extension-retry
            @click="refresh"
          />
        </template>
      </UAlert>

      <div
        v-if="showLoading && !error"
        class="flex flex-col gap-2"
        aria-busy="true"
        aria-live="polite"
        data-extension-loading
      >
        <USkeleton class="h-4 w-1/2" />
        <USkeleton class="h-16 w-full" />
        <USkeleton class="h-4 w-5/6" />
      </div>

      <template v-if="!showLoading || error">
        <p
          v-if="!error && renderedGroups.length === 0"
          class="m-0 text-meta text-muted"
          data-extension-empty
        >
          No extension records for this chat yet.
        </p>

        <div
          v-if="renderedGroups.length > 0"
          class="flex min-w-0 flex-col gap-3"
          data-extension-groups
        >
          <div
            v-for="group in renderedGroups"
            :key="group.key"
            class="flex min-w-0 flex-col gap-2 rounded-md border border-default p-2"
            :data-extension-group="`${group.extUid}:${group.namespace}`"
            :data-ext-uid="group.extUid"
            :data-namespace="group.namespace"
          >
            <div class="flex min-w-0 flex-wrap items-center gap-1">
              <strong
                v-if="group.definition"
                class="min-w-0 break-words text-compact font-semibold text-highlighted"
              >
                {{ extensionDisplayTitle(group.definition, group.extUid) }}
              </strong>
              <UBadge
                :label="`ext ${group.extUid}`"
                color="secondary"
                variant="subtle"
                size="sm"
                class="max-w-full break-all"
              />
              <UBadge
                :label="group.namespace"
                color="neutral"
                variant="subtle"
                size="sm"
                class="max-w-full break-all"
              />
              <span class="text-meta text-muted">{{ group.records.length }} record(s)</span>
              <span
                v-if="group.renderer"
                class="text-meta text-muted"
                data-extension-renderer-label
              >
                Trusted renderer
              </span>
            </div>

            <div
              v-if="group.renderer"
              class="flex min-w-0 flex-col gap-2"
              data-extension-renderer
            >
              <component
                :is="group.renderer"
                :records="group.records"
                :definition="group.definition"
                :namespace="group.namespaceDef"
                :ext-uid="group.extUid"
              />
            </div>

            <div v-else-if="group.mode === 'table'" data-extension-table class="min-w-0">
              <UTable
                :data="group.rows"
                :columns="group.tableColumns"
                :caption="`Extension records for ${group.extUid} / ${group.namespace}`"
                class="min-w-0"
              />
            </div>

            <div v-else data-extension-raw class="flex min-w-0 flex-col gap-2">
              <UAlert
                v-if="group.notice"
                color="warning"
                variant="subtle"
                :title="group.notice"
                data-extension-notice
              />
              <div
                v-for="record in group.records"
                :key="extensionRecordKey(record)"
                class="flex min-w-0 flex-col gap-1 rounded-md border border-default bg-elevated p-2"
                data-extension-record
              >
                <div class="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <span class="min-w-0 break-all text-meta text-muted">
                    {{ record.entry }} - revision {{ record.revision }}
                    <template v-if="record.updated_at > 0">
                      - updated {{ formatTimestamp(record.updated_at) }}
                    </template>
                  </span>
                  <UButton
                    :icon="copiedKey === extensionRecordKey(record) ? icons.check : icons.copy"
                    :aria-label="
                      copiedKey === extensionRecordKey(record)
                        ? 'Record JSON copied'
                        : `Copy JSON for ${record.entry}`
                    "
                    :title="
                      copiedKey === extensionRecordKey(record)
                        ? 'Record JSON copied'
                        : `Copy JSON for ${record.entry}`
                    "
                    size="xs"
                    color="neutral"
                    variant="ghost"
                    square
                    class="hit-target"
                    data-extension-copy
                    @click="copyRecord(record)"
                  />
                </div>
                <pre
                  data-extension-raw-json
                  class="m-0 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
                >{{ extensionRecordJson(record) }}</pre>
                <span class="text-meta font-semibold text-muted">Value only</span>
                <pre
                  data-extension-raw-value
                  class="m-0 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
                >{{ extensionValueJson(record) }}</pre>
              </div>
            </div>
          </div>
        </div>

        <div
          v-if="rawDefinitions.length > 0"
          data-extension-definitions
          class="flex min-w-0 flex-col gap-1"
        >
          <UCollapsible :open="definitionsOpen" @update:open="setDefinitionsOpen">
            <template v-slot:default="{ open }">
              <UButton
                :icon="open ? icons.chevronDown : icons.chevronRight"
                :label="`Extension definitions (${rawDefinitions.length})`"
                :aria-expanded="open"
                color="neutral"
                variant="ghost"
                size="xs"
                class="self-start touch-target"
                data-extension-definitions-toggle
              />
            </template>
            <template #content>
              <pre
                data-extension-definitions-json
                class="m-0 mt-1 min-w-0 whitespace-pre-wrap break-words rounded-md border border-default bg-muted p-2 font-mono text-meta text-toned"
              >{{ definitionsJson }}</pre>
            </template>
          </UCollapsible>
        </div>
      </template>
    </template>
  </section>
</template>
