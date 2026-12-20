<script setup lang="ts">
// `library.import` surface body (OverlaySurfaceDialog owns the single modal
// DialogContainer and its header Close): renders the flow selected by
// `context.extra.flow` (import | export | templates | sillytavern). Each flow
// teleports its action bar into the DialogContainer footer and reports busy
// so the host close/dismiss disables while a request is in flight. Title
// comes from the registry definition; no flow-level close control.
import { computed } from 'vue';
import type { SurfaceContext } from '@/surfaces/types';
import ExportFlow from './import/ExportFlow.vue';
import ImportFlow from './import/ImportFlow.vue';
import SillyTavernFlow from './import/SillyTavernFlow.vue';
import TemplatesFlow from './import/TemplatesFlow.vue';
import { normalizeLibraryImportFlow } from '@/surfaces/library-import';

const props = defineProps<{ context?: SurfaceContext }>();

const flow = computed(() => normalizeLibraryImportFlow(props.context?.extra?.flow));
</script>

<template>
  <div
    data-library-import
    :data-library-import-flow="flow"
    class="flex min-h-0 min-w-0 flex-1 flex-col gap-4"
  >
    <ImportFlow v-if="flow === 'import'" />
    <ExportFlow
      v-else-if="flow === 'export'"
      :entity-kind="context?.entityKind"
      :entity-id="context?.entityId"
    />
    <TemplatesFlow v-else-if="flow === 'templates'" />
    <SillyTavernFlow v-else />
  </div>
</template>
