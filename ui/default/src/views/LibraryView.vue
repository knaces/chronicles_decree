<script setup lang="ts">
import { computed, nextTick, onMounted, ref, watch } from 'vue';
import { onBeforeRouteLeave, RouterLink, useRoute, useRouter } from 'vue-router';
import { Button, Message, Skeleton } from 'openvue';
import { useCollectionsStore, useGuidedStore } from '@/stores';
import type { CollectionEntity, CollectionKind } from '@/stores';
import CollectionWorkspace from '@/components/collections/CollectionWorkspace.vue';
import UniverseEditor from '@/components/collections/UniverseEditor.vue';
import CharacterEditor from '@/components/collections/CharacterEditor.vue';
import PromptbookEditor from '@/components/collections/PromptbookEditor.vue';
import BundleImportExportDialog from '@/components/collections/BundleImportExportDialog.vue';
import DirtyGuardDialog from '@/components/collections/DirtyGuardDialog.vue';
import { useCollectionGuard } from '@/components/collections/useCollectionGuard';
import {
  LIBRARY_SECTIONS,
  LIBRARY_SECTION_TITLES,
  isLibrarySection,
  isPlainObject,
  scopeSummary,
} from '@/components/collections/collection-helpers';
import type {
  FilterChipDef,
  LibrarySection,
  RowBadge,
  SortOptionDef,
} from '@/components/collections/collection-helpers';
import LorebookWorkspace from '@/components/lorebook/LorebookWorkspace.vue';

// Library route (`/library/:kind` with kind in universes|characters|lorebook|
// promptbook). Reads the route param, loads the matching collection, renders
// the reusable workspace + editors (or the 3-pane lorebook workspace), and
// protects dirty drafts on section/route changes with the shared guard.

const route = useRoute();
const router = useRouter();
const collections = useCollectionsStore();
const guided = useGuidedStore();
const guard = useCollectionGuard();

const rawParam = computed(() => {
  const raw = route.params.kind;
  return Array.isArray(raw) ? String(raw[0] ?? '') : String(raw ?? '');
});
const section = computed<LibrarySection | null>(() =>
  isLibrarySection(rawParam.value) ? rawParam.value : null,
);

function collectionKindFor(s: LibrarySection): CollectionKind {
  return s === 'lorebook' ? 'lorebooks' : s === 'promptbook' ? 'promptbook' : s;
}

const collectionKind = computed<CollectionKind | null>(() =>
  section.value ? collectionKindFor(section.value) : null,
);

const pageTitle = computed(() =>
  section.value ? LIBRARY_SECTION_TITLES[section.value] : 'Library',
);

const itemCount = computed(() => {
  const kind = collectionKind.value;
  if (!kind) return 0;
  return collections.listFor(kind).length;
});

const loading = computed(() => {
  const kind = collectionKind.value;
  if (!kind) return false;
  const ws = collections.workspace(kind);
  return ws.loading && !ws.loaded;
});

// --- Loading per section ----------------------------------------------------

async function ensureSection(s: LibrarySection): Promise<void> {
  const kind = collectionKindFor(s);
  await collections.ensureLoaded(kind);
  if (s === 'lorebook') return;
  const ws = collections.workspace(kind);
  if (!ws.draft && !ws.creating) {
    const items = collections.filtered(kind);
    const first = items[0];
    if (first) collections.beginEdit(kind, first.id);
  }
}

watch(
  section,
  (next) => {
    if (next) void ensureSection(next);
  },
);

onMounted(() => {
  if (section.value) void ensureSection(section.value);
});

// --- Per-section list metadata ----------------------------------------------

const singularFor = computed(() =>
  section.value === 'universes'
    ? 'universe'
    : section.value === 'characters'
      ? 'character'
      : section.value === 'promptbook'
        ? 'promptbook entry'
        : section.value === 'lorebook'
          ? 'lorebook'
          : '',
);

const sortOptions = computed<SortOptionDef[]>(() => {
  switch (section.value) {
    case 'universes':
    case 'characters':
      return [
        { label: 'Name A-Z', key: 'name', dir: 'asc' },
        { label: 'Name Z-A', key: 'name', dir: 'desc' },
        { label: 'Recently updated', key: 'updated_at', dir: 'desc' },
      ];
    case 'promptbook':
      return [
        { label: 'Name A-Z', key: 'name', dir: 'asc' },
        { label: 'Name Z-A', key: 'name', dir: 'desc' },
        { label: 'Placement', key: 'placement', dir: 'asc' },
      ];
    default:
      return [];
  }
});

const filterChips = computed<FilterChipDef[]>(() => {
  const kind = collectionKind.value;
  if (!kind || section.value === 'lorebook') return [];
  const chips: FilterChipDef[] = [];
  if (section.value === 'promptbook') {
    chips.push({
      key: 'placement',
      label: 'Placement',
      options: [
        { label: 'Instruction', value: 'instruction' },
        { label: 'Post', value: 'post' },
      ],
    });
  }
  const tags = new Set<string>();
  for (const entity of collections.listFor(kind)) {
    if (Array.isArray(entity.tags)) {
      for (const tag of entity.tags) {
        if (typeof tag === 'string' && tag.trim().length > 0) tags.add(tag.trim());
      }
    }
  }
  const ordered = [...tags].sort((a, b) => a.localeCompare(b)).slice(0, 12);
  if (ordered.length > 0) {
    chips.push({
      key: 'tag',
      label: 'Tag',
      options: ordered.map((tag) => ({ label: tag, value: tag.toLowerCase() })),
    });
  }
  return chips;
});

function entityData(entity: CollectionEntity): Record<string, unknown> {
  return isPlainObject(entity.data) ? (entity.data as Record<string, unknown>) : {};
}

function rowTitle(entity: CollectionEntity): string {
  for (const key of ['display_name', 'name', 'title', 'filename']) {
    const value = entity[key];
    if (typeof value === 'string' && value.trim().length > 0) return value.trim();
  }
  return entity.id;
}

function rowMeta(entity: CollectionEntity): string {
  switch (section.value) {
    case 'universes': {
      const data = entityData(entity);
      const scenarios = Array.isArray(data.scenarios) ? data.scenarios.length : 0;
      const cast = Array.isArray(data.cast) ? data.cast.length : 0;
      if (typeof data.note === 'string' && data.note.trim().length > 0) {
        return data.note.trim();
      }
      return `${scenarios} scenario${scenarios === 1 ? '' : 's'} - ${cast} cast`;
    }
    case 'characters': {
      const data = entityData(entity);
      const entries = Array.isArray(data.entries) ? data.entries.length : 0;
      return `${entity.persona === true ? 'Persona - ' : ''}${entries} extra lore`;
    }
    case 'promptbook': {
      const placement = entity.placement === 'post' ? 'Post instruction' : 'Instruction';
      return `${placement} - ${scopeSummary(entity.scope)}`;
    }
    default:
      return entity.id;
  }
}

function rowBadges(entity: CollectionEntity): RowBadge[] {
  const badges: RowBadge[] = [];
  switch (section.value) {
    case 'universes': {
      const data = entityData(entity);
      const scenarios = Array.isArray(data.scenarios) ? data.scenarios.length : 0;
      badges.push({
        label: `${scenarios} scenario${scenarios === 1 ? '' : 's'}`,
        severity: 'secondary',
      });
      const tag = Array.isArray(entity.tags) ? entity.tags.find((entry) => typeof entry === 'string') : undefined;
      if (typeof tag === 'string') badges.push({ label: tag, severity: 'info' });
      break;
    }
    case 'characters': {
      if (entity.persona === true) badges.push({ label: 'Persona', severity: 'info' });
      const tag = Array.isArray(entity.tags) ? entity.tags.find((entry) => typeof entry === 'string') : undefined;
      if (typeof tag === 'string') badges.push({ label: tag, severity: 'secondary' });
      break;
    }
    case 'promptbook': {
      badges.push({
        label: entity.placement === 'post' ? 'Post instruction' : 'Instruction',
        severity: 'info',
      });
      badges.push({ label: scopeSummary(entity.scope), severity: 'secondary' });
      break;
    }
    default:
      break;
  }
  return badges.slice(0, 2);
}

function createInitial(): Record<string, unknown> {
  switch (section.value) {
    case 'universes':
      return {
        name: '',
        tags: [],
        data: {},
      };
    case 'characters':
      return {
        name: '',
        tags: [],
        persona: false,
        data: {
          description: { description: '' },
          notes: { description: '' },
        },
      };
    case 'promptbook':
      return {
        name: '',
        text: '',
        placement: 'instruction',
        scope: [],
        tags: [],
      };
    default:
      return {};
  }
}

function emptyText(): string {
  switch (section.value) {
    case 'universes':
      return 'Create a universe card to define instructions, scenarios, cast, embedded lore, card regex, and extensions.';
    case 'characters':
      return 'Create a character sheet for chat personas, party members, or universe cast.';
    case 'promptbook':
      return 'Add promptbook entries to extend instruction and post-instruction blocks.';
    default:
      return '';
  }
}

function deleteNote(entity: CollectionEntity): string {
  const name = rowTitle(entity);
  switch (section.value) {
    case 'universes':
      return `Delete universe "${name}" (${entity.id})? Refused while any chat references it. Its scenarios, greetings, cast, embedded lore, card regex, extensions, and gallery assets are removed once references are cleared. This cannot be undone.`;
    case 'characters':
      return `Delete character "${name}" (${entity.id})? Refused while profile personas, universe cast rows, or chat party rosters reference it. Its description/notes, extra lore entries, and gallery assets are removed once references are cleared. This cannot be undone.`;
    case 'promptbook':
      return `Delete promptbook entry "${name}" (${entity.id})? Refused while profile defaults or chat promptbook refs reference it. This cannot be undone.`;
    case 'lorebook':
      return `Delete lorebook "${name}" (${entity.id})? Refused while profile defaults or chat lorebook attachments reference it. Entries are removed with the book once references are cleared. This cannot be undone.`;
    default:
      return `Delete "${name}" (${entity.id})? This cannot be undone.`;
  }
}

// --- Guided creation entry point --------------------------------------------

const canCreateGuided = computed(
  () => section.value === 'universes' || section.value === 'characters',
);

async function createWithGuided(): Promise<void> {
  const kind = collectionKind.value;
  if (kind !== 'universes' && kind !== 'characters') return;
  await guard.request(async () => {
    collections.startCreate(kind, createInitial());
    await nextTick();
    if (collectionKind.value !== kind) return;
    // The editor binds host context on setup; resolve it from the binding.
    guided.openDialog();
  }, `Creating new ${singularFor.value}`);
}

// --- Bundle dialog ----------------------------------------------------------

const bundleOpen = ref(false);
const bundleCollectionKind = computed<CollectionKind | null>(() => {
  if (section.value === 'universes') return 'universes';
  if (section.value === 'characters') return 'characters';
  if (section.value === 'promptbook') return 'promptbook';
  return null;
});
const bundleKind = computed<string | null>(() => {
  if (section.value === 'universes') return 'universe';
  if (section.value === 'characters') return 'character';
  if (section.value === 'promptbook') return 'promptbook';
  return null;
});
const bundleItems = computed<CollectionEntity[]>(() => {
  const kind = bundleCollectionKind.value;
  return kind ? collections.listFor(kind) : [];
});

// --- Route leave guard ------------------------------------------------------

let bypassRouteGuard = false;

onBeforeRouteLeave((to) => {
  if (bypassRouteGuard) return true;
  if (collections.dirtyCount() === 0) return true;
  void guard.request(() => {
    bypassRouteGuard = true;
    void router.push(to.fullPath).finally(() => {
      bypassRouteGuard = false;
    });
  }, 'Leaving library');
  return false;
});
</script>

<template>
  <div class="lib-view">
    <header
      class="u-flex u-gap-2"
      style="align-items: center; justify-content: space-between; flex-wrap: wrap"
    >
      <div class="u-flex u-gap-2" style="align-items: baseline; flex-wrap: wrap">
        <h1 style="margin: 0; font-size: 1.35rem">{{ pageTitle }}</h1>
        <span v-if="section" class="u-muted" style="font-size: 0.85rem" role="status" aria-live="polite">
          <template v-if="loading">Loading...</template>
          <template v-else>{{ itemCount }} item{{ itemCount === 1 ? '' : 's' }}</template>
        </span>
      </div>
      <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
        <nav aria-label="Library sections" class="u-flex u-gap-1" style="flex-wrap: wrap">
          <RouterLink
            v-for="entry in LIBRARY_SECTIONS"
            :key="entry"
            :to="`/library/${entry}`"
            class="lib-tab"
            :class="{ 'lib-tab--active': section === entry }"
            :aria-current="section === entry ? 'page' : undefined"
          >
            {{ LIBRARY_SECTION_TITLES[entry] }}
          </RouterLink>
        </nav>
        <Button
          v-if="canCreateGuided"
          label="New with guided"
          size="small"
          severity="secondary"
          outlined
          @click="createWithGuided"
        />
        <Button
          v-if="bundleKind"
          label="Import / Export"
          size="small"
          severity="secondary"
          outlined
          @click="bundleOpen = true"
        />
      </div>
    </header>

    <div class="lib-content">
      <div v-if="!section" class="u-col u-gap-2" style="padding: 0.5rem 0">
        <Message severity="warn" :closable="false">
          Unknown library section "{{ rawParam }}". Choose Universes, Characters, Lorebooks, or
          Promptbook.
        </Message>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap">
          <RouterLink
            v-for="entry in LIBRARY_SECTIONS"
            :key="entry"
            :to="`/library/${entry}`"
            class="lib-tab"
          >
            {{ LIBRARY_SECTION_TITLES[entry] }}
          </RouterLink>
        </div>
      </div>

      <template v-else-if="section === 'lorebook'">
        <div
          v-if="loading && itemCount === 0"
          class="u-col u-gap-2"
          aria-busy="true"
          aria-label="Loading lorebooks"
        >
          <Skeleton width="30%" height="1.1rem" />
          <Skeleton width="100%" height="16rem" border-radius="8px" />
        </div>
        <LorebookWorkspace v-else />
      </template>

      <CollectionWorkspace
        v-else-if="collectionKind"
        :key="collectionKind"
        :kind="collectionKind"
        :title="LIBRARY_SECTION_TITLES[section]"
        :singular="singularFor"
        :search-placeholder="`Search ${LIBRARY_SECTION_TITLES[section].toLowerCase()}`"
        :filter-chips="filterChips"
        :sort-options="sortOptions"
        :row-meta="rowMeta"
        :row-badges="rowBadges"
        :create-initial="createInitial"
        :empty-text="emptyText()"
        :delete-note="deleteNote"
      >
        <template #editor>
          <UniverseEditor v-if="section === 'universes'" />
          <CharacterEditor v-else-if="section === 'characters'" />
          <PromptbookEditor v-else-if="section === 'promptbook'" />
        </template>
      </CollectionWorkspace>
    </div>

    <BundleImportExportDialog
      v-if="bundleKind && bundleCollectionKind"
      v-model:visible="bundleOpen"
      :kind="bundleCollectionKind"
      :bundle-kind="bundleKind"
      :items="bundleItems"
      :title="`${pageTitle} bundle import / export`"
    />

    <DirtyGuardDialog
      :visible="guard.open.value"
      :summaries="guard.summaries.value"
      :action-label="guard.actionLabel.value"
      :busy="guard.busy.value"
      :error="guard.error.value"
      @save="guard.saveAndContinue()"
      @discard="guard.discardAndContinue()"
      @stay="guard.stay()"
    />
  </div>
</template>

<style scoped>
.lib-view {
  display: flex;
  flex-direction: column;
  gap: 0.5rem;
  height: 100%;
  min-height: 0;
  padding: 0.75rem;
  box-sizing: border-box;
}
.lib-content {
  display: flex;
  flex-direction: column;
  flex: 1 1 auto;
  min-height: 0;
}
.lib-tab {
  padding: 0.25rem 0.6rem;
  border-radius: 6px;
  border: 1px solid transparent;
  text-decoration: none;
  color: inherit;
  font-size: 0.88rem;
}
.lib-tab:hover {
  background: var(--p-content-hover-background, rgba(127, 127, 127, 0.1));
}
.lib-tab--active {
  background: var(--p-highlight-background, rgba(127, 127, 127, 0.16));
  border-color: var(--p-content-border-color, rgba(127, 127, 127, 0.25));
  font-weight: 600;
}
</style>
