import { defineStore } from 'pinia';
import { computed, reactive, ref, shallowRef, watch } from 'vue';
// shallowRef keeps recursive JSON-schema definition types out of deep unwrap.
import type { Component } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { BehaviorSubject, of, switchMap, map, startWith } from 'rxjs';
import { sync } from '@/sync';
import type { ExtensionDoc, RecordDoc } from '@/sync';
import type { ExtensionRecordView } from '../contracts/wire.generated';
import { isRecord, toUiError } from './helpers';
import { useChatStore } from './chat';
import { withStepUp } from './step-up';
import type { UiError } from './types';

// Card extension data (extension store) per chat: definitions from
// chats.extensions.list (untyped raw JSON per the server contract), records
// observed reactively from the Dexie extensions mirror, viewer selection, raw
// fallback grouping, and a trusted UI renderer registry keyed by
// extension/namespace.

export type ExtensionsViewerMode = 'table' | 'raw';
export type ExtensionRecord = ExtensionRecordView;

export interface ExtensionsViewerState {
  open: boolean;
  selectedExt: string | null;
  selectedNamespace: string | null;
  selectedEntry: string | null;
  mode: ExtensionsViewerMode;
}

/** Normalized namespace metadata extracted safely from raw definition JSON. */
export interface ExtensionNamespaceDef {
  name: string;
  label: string;
  [key: string]: unknown;
}

/** Normalized definition view backed by untyped server definition JSON. */
export interface ExtensionDefinitionView {
  ext_uid: string;
  namespaces: ExtensionNamespaceDef[];
  [key: string]: unknown;
}

export interface ExtensionNamespaceView {
  name: string;
  label: string;
  defined: boolean;
  namespace: ExtensionNamespaceDef | null;
  recordCount: number;
}

export interface ExtensionRecordGroup {
  extUid: string;
  namespace: string;
  entries: ExtensionRecord[];
}

/**
 * Safely normalize raw definition JSON: non-object entries and definitions
 * without a non-empty `ext_uid` are skipped; malformed `namespaces` become [].
 */
export function normalizeExtensionDefinitions(raw: readonly unknown[]): ExtensionDefinitionView[] {
  const out: ExtensionDefinitionView[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const extUid = typeof entry.ext_uid === 'string' ? entry.ext_uid.trim() : '';
    if (!extUid || seen.has(extUid)) continue;
    seen.add(extUid);
    const namespaces: ExtensionNamespaceDef[] = [];
    const nsSeen = new Set<string>();
    if (Array.isArray(entry.namespaces)) {
      for (const rawNs of entry.namespaces) {
        if (!isRecord(rawNs)) continue;
        const name = typeof rawNs.name === 'string' ? rawNs.name.trim() : '';
        if (!name || nsSeen.has(name)) continue;
        nsSeen.add(name);
        const label =
          typeof rawNs.label === 'string' && rawNs.label.trim().length > 0
            ? rawNs.label
            : name;
        namespaces.push({ ...rawNs, name, label });
      }
    }
    out.push({ ...entry, ext_uid: extUid, namespaces });
  }
  return out;
}

export const useExtensionsStore = defineStore('extensions', () => {
  const chatStore = useChatStore();
  const activeChatId = computed(() => chatStore.activeChatId);

  const loading = ref(false);
  const error = ref<UiError | null>(null);
  const loadedChatId = ref<string | null>(null);

  const viewer = reactive<ExtensionsViewerState>({
    open: false,
    selectedExt: null,
    selectedNamespace: null,
    selectedEntry: null,
    mode: 'table',
  });

  const renderers = shallowRef<Map<string, Component>>(new Map());

  const chatId$ = new BehaviorSubject<string | null>(activeChatId.value);
  const rawDefinitionsObs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync
              .observeRecord<{ definitions?: unknown[] }>('chat_extensions', id)
              .pipe(startWith(undefined))
          : of(undefined),
      ),
    ),
    {
      initialValue: undefined as RecordDoc<{ definitions?: unknown[] }> | undefined,
      onError: (err: unknown) => {
        error.value = toUiError(err);
      },
    },
  );
  /** Raw definitions from the shared chat_extensions record mirror (cross-window). */
  const rawDefinitions = computed<unknown[]>(() => {
    const data = rawDefinitionsObs.value?.data?.definitions;
    return Array.isArray(data) ? data : [];
  });
  const recordDocs = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id
          ? sync.observeExtensions(id).pipe(startWith([] as ExtensionDoc[]))
          : of([] as ExtensionDoc[]),
      ),
    ),
    {
      initialValue: [] as ExtensionDoc[],
      onError: (err: unknown) => {
        error.value = toUiError(err);
      },
    },
  );

  const definitions = computed<ExtensionDefinitionView[]>(() =>
    normalizeExtensionDefinitions(rawDefinitions.value),
  );

  /** Extension-store records for the active chat (server view shape). */
  const records = computed<ExtensionRecord[]>(() =>
    (recordDocs.value ?? []).map((doc) => ({
      ext_uid: doc.extUid,
      namespace: doc.namespace,
      entry: doc.entry,
      value: doc.value,
      revision: doc.revision,
      created_at: doc.createdAt,
      updated_at: doc.updatedAt,
    })),
  );

  /** Definitions for the active chat (normalized view of raw server JSON). */
  const definitionsForChat = computed<ExtensionDefinitionView[]>(() => definitions.value);

  function definitionFor(extUid: string): ExtensionDefinitionView | null {
    return definitions.value.find((definition) => definition.ext_uid === extUid) ?? null;
  }

  function recordsFor(extUid: string, namespace: string): ExtensionRecord[] {
    return records.value
      .filter((record) => record.ext_uid === extUid && record.namespace === namespace)
      .sort((a, b) => a.entry.localeCompare(b.entry));
  }

  function namespacesFor(extUid: string): ExtensionNamespaceView[] {
    const definition = definitionFor(extUid);
    const out: ExtensionNamespaceView[] = [];
    const seen = new Set<string>();
    for (const ns of definition?.namespaces ?? []) {
      if (!ns.name || seen.has(ns.name)) continue;
      seen.add(ns.name);
      out.push({
        name: ns.name,
        label: ns.label ?? ns.name,
        defined: true,
        namespace: ns,
        recordCount: records.value.filter(
          (record) => record.ext_uid === extUid && record.namespace === ns.name,
        ).length,
      });
    }
    for (const record of records.value) {
      if (record.ext_uid !== extUid || seen.has(record.namespace)) continue;
      seen.add(record.namespace);
      out.push({
        name: record.namespace,
        label: record.namespace,
        defined: false,
        namespace: null,
        recordCount: records.value.filter(
          (entry) => entry.ext_uid === extUid && entry.namespace === record.namespace,
        ).length,
      });
    }
    return out;
  }

  /** Raw grouping of all records (used when definitions are missing). */
  const groupedRecords = computed<ExtensionRecordGroup[]>(() => {
    const groups = new Map<string, ExtensionRecordGroup>();
    for (const record of records.value) {
      const key = `${record.ext_uid}\u0000${record.namespace}`;
      let group = groups.get(key);
      if (!group) {
        group = { extUid: record.ext_uid, namespace: record.namespace, entries: [] };
        groups.set(key, group);
      }
      group.entries.push(record);
    }
    const out = [...groups.values()];
    for (const group of out) {
      group.entries.sort((a, b) => a.entry.localeCompare(b.entry));
    }
    out.sort(
      (a, b) =>
        a.extUid.localeCompare(b.extUid) || a.namespace.localeCompare(b.namespace),
    );
    return out;
  });

  /** Extension uids that have either a definition or raw records. */
  const extensionIds = computed<string[]>(() => {
    const ids = new Set<string>();
    for (const definition of definitions.value) ids.add(definition.ext_uid);
    for (const record of records.value) ids.add(record.ext_uid);
    return [...ids].sort();
  });

  const selectedDefinition = computed<ExtensionDefinitionView | null>(() =>
    viewer.selectedExt ? definitionFor(viewer.selectedExt) : null,
  );

  const selectedNamespaces = computed<ExtensionNamespaceView[]>(() =>
    viewer.selectedExt ? namespacesFor(viewer.selectedExt) : [],
  );

  const selectedEntries = computed<ExtensionRecord[]>(() =>
    viewer.selectedExt && viewer.selectedNamespace
      ? recordsFor(viewer.selectedExt, viewer.selectedNamespace)
      : [],
  );

  const selectedRecord = computed<ExtensionRecord | null>(() => {
    if (!viewer.selectedEntry) return null;
    return (
      selectedEntries.value.find((record) => record.entry === viewer.selectedEntry) ?? null
    );
  });

  // --- Loading ---------------------------------------------------------------

  async function refresh(chatId?: string | null): Promise<boolean> {
    const id = chatId ?? activeChatId.value;
    if (!id) return false;
    loading.value = true;
    error.value = null;
    try {
      const res = await withStepUp(() => sync.chats.extensionsList(id));
      if (id === activeChatId.value) {
        loadedChatId.value = id;
        const normalized = normalizeExtensionDefinitions(
          Array.isArray(res.definitions) ? res.definitions : [],
        );
        if (
          viewer.selectedExt &&
          !normalized.some((definition) => definition.ext_uid === viewer.selectedExt) &&
          !res.records.some((record) => record.ext_uid === viewer.selectedExt)
        ) {
          viewer.selectedExt = null;
          viewer.selectedNamespace = null;
          viewer.selectedEntry = null;
        }
      }
      return true;
    } catch (err) {
      error.value = toUiError(err);
      return false;
    } finally {
      loading.value = false;
    }
  }

  /** Load once per active chat when the viewer store is in use. */
  async function ensureLoaded(chatId?: string | null): Promise<boolean> {
    const id = chatId ?? activeChatId.value;
    if (!id) return false;
    if (loadedChatId.value === id && !error.value) return true;
    return refresh(id);
  }

  // --- Viewer selection ------------------------------------------------------

  function defaultNamespaceFor(extUid: string): string | null {
    const namespaces = namespacesFor(extUid);
    return namespaces.length > 0 ? namespaces[0]?.name ?? null : null;
  }

  function applySelection(
    extUid: string | null,
    namespace?: string | null,
    entry?: string | null,
  ): void {
    viewer.selectedExt = extUid;
    if (!extUid) {
      viewer.selectedNamespace = null;
      viewer.selectedEntry = null;
      return;
    }
    const ns =
      namespace !== undefined && namespace !== null
        ? namespace
        : defaultNamespaceFor(extUid);
    viewer.selectedNamespace = ns;
    if (entry !== undefined && entry !== null) {
      viewer.selectedEntry = entry;
    } else if (ns) {
      const entries = recordsFor(extUid, ns);
      viewer.selectedEntry = entries.length > 0 ? entries[0]?.entry ?? null : null;
    } else {
      viewer.selectedEntry = null;
    }
  }

  function openViewer(extUid?: string | null): void {
    viewer.open = true;
    const chosen =
      extUid ?? viewer.selectedExt ?? extensionIds.value[0] ?? null;
    applySelection(chosen);
  }

  function closeViewer(): void {
    viewer.open = false;
  }

  function select(
    extUid: string | null,
    namespace?: string | null,
    entry?: string | null,
  ): void {
    applySelection(extUid, namespace, entry);
  }

  function setMode(mode: ExtensionsViewerMode): void {
    viewer.mode = mode;
  }

  // --- Trusted renderer registry --------------------------------------------

  function registerRenderer(key: string, component: Component): () => void {
    const next = new Map(renderers.value);
    next.set(key, component);
    renderers.value = next;
    return () => unregisterRenderer(key);
  }

  function unregisterRenderer(key: string): void {
    if (!renderers.value.has(key)) return;
    const next = new Map(renderers.value);
    next.delete(key);
    renderers.value = next;
  }

  function getRenderer(key: string): Component | null {
    return renderers.value.get(key) ?? null;
  }

  /** Look up `${extUid}:${namespace}` first, then `${extUid}`. */
  function rendererFor(extUid: string, namespace?: string | null): Component | null {
    if (namespace) {
      const specific = renderers.value.get(`${extUid}:${namespace}`);
      if (specific) return specific;
    }
    return renderers.value.get(extUid) ?? null;
  }

  const rendererKeys = computed<string[]>(() => [...renderers.value.keys()]);

  function clearError(): void {
    error.value = null;
  }

  watch(
    activeChatId,
    (id) => {
      chatId$.next(id);
      if (id === loadedChatId.value) return;
      loadedChatId.value = null;
      viewer.selectedExt = null;
      viewer.selectedNamespace = null;
      viewer.selectedEntry = null;
      if (id) void refresh(id);
    },
    { immediate: true },
  );

  return {
    // state
    rawDefinitions,
    definitions,
    definitionsForChat,
    records,
    groupedRecords,
    extensionIds,
    viewer,
    loading,
    error,
    loadedChatId,
    // derived selection
    selectedDefinition,
    selectedNamespaces,
    selectedEntries,
    selectedRecord,
    // helpers
    definitionFor,
    recordsFor,
    namespacesFor,
    refresh,
    ensureLoaded,
    // viewer actions
    openViewer,
    closeViewer,
    select,
    setMode,
    // renderer registry
    registerRenderer,
    unregisterRenderer,
    getRenderer,
    rendererFor,
    rendererKeys,
    clearError,
  };
});
