<script setup lang="ts">
// `library.editor` surface body shared by the Library detail pane and
// `/popout/library.editor?entity_kind=...&entity_id=...`. Dispatches on
// context.entityKind to the five Library editors; add future editors to
// EDITOR_COMPONENTS only.
import { computed, inject } from 'vue';
import type { Component } from 'vue';
import DetailEmpty from '@/components/container/DetailEmpty.vue';
import WindowChromeFrame from '@/components/container/WindowChromeFrame.vue';
import { WINDOW_CHROME_KEY } from '@/components/container/window-chrome';
import UniverseEditor from './editors/UniverseEditor.vue';
import CharacterEditor from './editors/CharacterEditor.vue';
import PromptbookEditor from './editors/PromptbookEditor.vue';
import QuickRepliesEditor from './editors/QuickRepliesEditor.vue';
import LorebookEditor from './lorebook/LorebookEditor.vue';
import {
  normalizeLibraryEditorContext,
  normalizeLibraryEntityKind,
} from './library-helpers';
import type { LibraryEntityKind } from './library-helpers';
import type { SurfaceContext } from '@/surfaces/types';

const props = defineProps<{ context?: SurfaceContext }>();
const chrome = inject(WINDOW_CHROME_KEY, null);

const normalized = computed(() => normalizeLibraryEditorContext(props.context));
const kind = computed<LibraryEntityKind | null>(() =>
  normalizeLibraryEntityKind(normalized.value?.entityKind),
);
const entityId = computed(() => normalized.value?.entityId ?? '');
const editorContext = computed<SurfaceContext>(
  () => normalized.value ?? { ...(props.context ?? {}), surfaceId: 'library.editor' },
);

const EDITOR_COMPONENTS: Record<LibraryEntityKind, Component> = {
  universe: UniverseEditor,
  character: CharacterEditor,
  lorebook: LorebookEditor,
  promptbook: PromptbookEditor,
  quick_reply: QuickRepliesEditor,
};

const editorComponent = computed<Component | null>(() =>
  kind.value ? EDITOR_COMPONENTS[kind.value] : null,
);
</script>

<template>
  <template v-if="!normalized || !kind || !entityId || !editorComponent">
    <WindowChromeFrame
      v-if="chrome"
      data-library-editor-empty-shell
      title="Editor"
    >
      <template #body>
        <DetailEmpty text="Select a record to open its editor." />
      </template>
    </WindowChromeFrame>
    <DetailEmpty v-else text="Select a record to open its editor." />
  </template>
  <component
    :is="editorComponent"
    v-else
    :key="`${kind}:${entityId}`"
    :context="editorContext"
  />
</template>
