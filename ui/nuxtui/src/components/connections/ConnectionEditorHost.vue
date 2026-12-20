<script setup lang="ts">
// `connection.editor` surface body shared by the Connections detail pane and
// `/popout/connection.editor?entity_kind=...&entity_id=...` (or `create=1`).
// Owns loading/error/missing states with explicit Retry (forced store
// refreshes), ensures connections/effective/secrets/apis load idempotently for
// direct popout entry, and dispatches SecretEditor/ApiEditor/ConnectionEditor.
import { computed, inject, onMounted, watch } from 'vue';
import type { Component } from 'vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import WindowChromeFrame from '@/components/container/WindowChromeFrame.vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import EntityEditorShell from '@/components/library/editors/EntityEditorShell.vue';
import type { SurfaceContext } from '@/surfaces/types';
import { useSettingsStore } from '@/stores';
import type { ConnectionEntityKind } from '@/stores';
import SecretEditor from './SecretEditor.vue';
import ApiEditor from './ApiEditor.vue';
import ConnectionEditor from './ConnectionEditor.vue';
import {
  connectionEditorContextFor,
  connectionKindTitle,
  normalizeConnectionEditorContext,
} from './connection-editor-draft';

const props = defineProps<{ context?: SurfaceContext }>();
const settings = useSettingsStore();
const chrome = inject(WINDOW_CHROME_KEY, null);

const target = computed(() => normalizeConnectionEditorContext(props.context));
const editorContext = computed<SurfaceContext | undefined>(() =>
  target.value ? connectionEditorContextFor(target.value, props.context) : undefined,
);

const EDITOR_COMPONENTS: Record<ConnectionEntityKind, Component> = {
  secret: SecretEditor,
  api: ApiEditor,
  connection: ConnectionEditor,
};
const editorComponent = computed<Component | null>(() =>
  target.value ? EDITOR_COMPONENTS[target.value.kind] : null,
);

function ensureStores(): void {
  void settings.ensureLoaded();
  void settings.ensureProviderListsLoaded();
}

onMounted(ensureStores);
watch(
  () => target.value?.kind ?? '',
  (kind) => {
    if (kind.length > 0) ensureStores();
  },
  { immediate: true },
);

type HostLoadState = 'ready' | 'loading' | 'error' | 'missing';

interface Readiness {
  state: HostLoadState;
  error: string;
}

const readiness = computed<Readiness>(() => {
  const current = target.value;
  if (!current) return { state: 'missing', error: '' };
  if (current.kind === 'secret') {
    const err = settings.secretsError?.message ?? '';
    if (!settings.secretsLoaded) {
      return err.length > 0 ? { state: 'error', error: err } : { state: 'loading', error: '' };
    }
    if (!current.creating && !settings.secrets.some((secret) => secret.name === current.entityId)) {
      return { state: 'missing', error: '' };
    }
    return { state: 'ready', error: '' };
  }
  if (current.kind === 'api') {
    const err = settings.apisError?.message ?? settings.secretsError?.message ?? '';
    if (!settings.apisLoaded || !settings.secretsLoaded) {
      return err.length > 0 ? { state: 'error', error: err } : { state: 'loading', error: '' };
    }
    if (!current.creating && !settings.apis.some((api) => api.id === current.entityId)) {
      return { state: 'missing', error: '' };
    }
    return { state: 'ready', error: '' };
  }
  const err = settings.error?.message ?? settings.apisError?.message ?? '';
  if (!settings.loaded || !settings.apisLoaded) {
    return err.length > 0 ? { state: 'error', error: err } : { state: 'loading', error: '' };
  }
  if (!current.creating && !settings.connectionById(current.entityId)) {
    return { state: 'missing', error: '' };
  }
  return { state: 'ready', error: '' };
});

const nonReadyTitle = computed(() => {
  const current = target.value;
  if (!current) return 'Connection editor';
  const label = connectionKindTitle(current.kind);
  return current.creating ? `${label}: new` : `${label}: ${current.entityId}`;
});

const missingText = computed(() => {
  const current = target.value;
  if (!current) return 'Select a secret, API, or connection to open its editor.';
  return `${connectionKindTitle(current.kind)} "${current.entityId}" was not found.`;
});

function retryLoad(): void {
  const current = target.value;
  if (!current) return;
  if (current.kind === 'secret') {
    void settings.loadSecrets(true);
    return;
  }
  if (current.kind === 'api') {
    void settings.loadApis(true);
    void settings.loadSecrets(true);
    return;
  }
  void settings.refresh();
  void settings.loadApis(true);
}
</script>

<template>
  <div
    data-connection-editor-host
    :data-editor-kind="target?.kind ?? ''"
    class="flex min-h-0 min-w-0 flex-1 flex-col"
  >
    <template v-if="!target || !editorComponent">
      <WindowChromeFrame
        v-if="chrome"
        data-connection-editor-empty-shell
        title="Connection editor"
      >
        <template #body>
          <DetailEmpty text="Select a secret, API, or connection to open its editor." />
        </template>
      </WindowChromeFrame>
      <DetailEmpty v-else text="Select a secret, API, or connection to open its editor." />
    </template>
    <EntityEditorShell
      v-else-if="readiness.state !== 'ready'"
      :kind="target.kind"
      :title="nonReadyTitle"
      :load-state="readiness.state"
      :load-error="readiness.error"
      :missing-text="missingText"
      @retry-load="retryLoad"
    />
    <component
      :is="editorComponent"
      v-else
      :key="`${target.kind}:${target.draftId}`"
      :context="editorContext"
    />
  </div>
</template>
