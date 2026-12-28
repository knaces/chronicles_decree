<script setup lang="ts">
// Chats empty state: ordered setup steps (chat connection, universe, first
// chat) with their done state and the one action that moves each forward.
import { computed, onMounted, ref } from 'vue';
import { useRouter } from 'vue-router';
import UButton from '@nuxt/ui/components/Button.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import LibraryCreateDialog from '@/components/library/LibraryCreateDialog.vue';
import { libraryEntityId } from '@/components/library/library-helpers';
import type { LibraryEntity } from '@/components/library/library-helpers';
import { icons } from '@/design/icons';
import { openLibraryImport, openNewChat } from '@/surfaces/openers';
import { useCollectionsStore, useConnectionsStore, useSettingsStore, useStarterStore } from '@/stores';

const router = useRouter();
const settings = useSettingsStore();
const collections = useCollectionsStore();
const connections = useConnectionsStore();
const starter = useStarterStore();

const hasConnection = computed(() => settings.chatConnections.length > 0);
const hasUniverse = computed(() => collections.universes.length > 0);
const ready = computed(() => hasConnection.value && hasUniverse.value);

async function addConnection(): Promise<void> {
  await router.push('/connections/connections');
  // Keep an editor the user already has open.
  if (!connections.selection) connections.selectCreated('connection');
}

const createOpen = ref(false);

async function onCreated(entity: LibraryEntity): Promise<void> {
  await router.push(`/library/universes/${encodeURIComponent(libraryEntityId(entity))}`);
}

onMounted(() => {
  void settings.ensureLoaded();
  void collections.ensureLoaded('universes');
});
</script>

<template>
  <section data-first-run class="flex flex-col gap-3" aria-label="Get started">
    <div class="flex flex-wrap items-center gap-x-3 gap-y-1">
      <p class="text-sm text-muted">No chats yet. Three steps to the first one:</p>
      <UButton
        data-first-run-guided
        label="Guide me"
        title="Set up your persona, a connection and starter cards step by step"
        size="sm"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="starter.start()"
      />
    </div>
    <ol class="grid grid-cols-[repeat(auto-fit,minmax(min(100%,18rem),32rem))] items-start gap-3">
      <li
        data-first-run-step="connection"
        :data-done="hasConnection ? 'true' : 'false'"
        class="flex flex-col gap-2 rounded-md border border-default p-3"
      >
        <h2 class="flex items-center gap-2 text-sm font-semibold text-highlighted">
          1. Add a chat connection
          <span v-if="hasConnection" class="flex items-center gap-1 text-xs font-normal text-success">
            <UIcon :name="icons.check" class="size-4" aria-hidden="true" /> Done
          </span>
        </h2>
        <p class="text-sm text-muted">A connection is an API endpoint, its key, and a model.</p>
        <UButton
          v-if="!hasConnection"
          data-first-run-connection
          label="Add connection"
          size="sm"
          class="touch-target self-start"
          @click="addConnection"
        />
      </li>
      <li
        data-first-run-step="universe"
        :data-done="hasUniverse ? 'true' : 'false'"
        class="flex flex-col gap-2 rounded-md border border-default p-3"
      >
        <h2 class="flex items-center gap-2 text-sm font-semibold text-highlighted">
          2. Add a universe
          <span v-if="hasUniverse" class="flex items-center gap-1 text-xs font-normal text-success">
            <UIcon :name="icons.check" class="size-4" aria-hidden="true" /> Done
          </span>
        </h2>
        <p class="text-sm text-muted">
          A universe card holds the instructions, scenarios, and greetings.
        </p>
        <div v-if="!hasUniverse" class="flex flex-wrap gap-2">
          <UButton
            data-first-run-universe
            label="Create universe"
            size="sm"
            class="touch-target"
            @click="createOpen = true"
          />
          <UButton
            data-first-run-import
            label="Import bundle"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="openLibraryImport('import')"
          />
          <UButton
            data-first-run-sillytavern
            label="Import SillyTavern card"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="openLibraryImport('sillytavern')"
          />
          <UButton
            data-first-run-templates
            label="Start from a template"
            size="sm"
            color="neutral"
            variant="outline"
            class="touch-target"
            @click="openLibraryImport('templates')"
          />
        </div>
      </li>
      <li
        data-first-run-step="chat"
        class="flex flex-col gap-2 rounded-md border border-default p-3"
      >
        <h2 class="text-sm font-semibold text-highlighted">3. Start a chat</h2>
        <p class="text-sm text-muted">Pick the universe, a scenario, and an opening greeting.</p>
        <UButton
          data-first-run-chat
          label="Start chat"
          size="sm"
          class="touch-target self-start"
          :disabled="!ready"
          @click="openNewChat()"
        />
      </li>
    </ol>
    <LibraryCreateDialog
      v-if="createOpen"
      v-model:open="createOpen"
      kind="universes"
      @created="onCreated"
    />
  </section>
</template>
