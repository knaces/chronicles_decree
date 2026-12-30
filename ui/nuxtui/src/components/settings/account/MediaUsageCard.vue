<script setup lang="ts">
// What the pictures and audio of this profile take, how much of its limit that
// is, and which chats and cards hold the most, so space can be freed. Spoken
// audio can be deleted here, as it can always be made again.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import UProgressGroup from '@nuxt/ui/components/ProgressGroup.vue';
import GuideButton from '@/components/container/GuideButton.vue';
import ConfirmDialog from '@/components/overlays/ConfirmDialog.vue';
import FormSection from '@/components/container/FormSection.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { formatBytes } from '@/components/settings/admin/admin-core';
import { useAccountStore, useChatsStore, useCollectionsStore } from '@/stores';
import { icons } from '@/design/icons';
import { mediaHolders, mediaKinds } from './media-usage';
import type { MediaHolder } from './media-usage';

const account = useAccountStore();
const chats = useChatsStore();
const collections = useCollectionsStore();

onMounted(() => {
  void account.loadMedia(true);
  chats.init();
  void collections.ensureLoaded('universes');
  void collections.ensureLoaded('characters');
});

const media = computed(() => account.media);
const limit = computed(() => media.value?.limit_bytes ?? 0);
const reached = computed(() => limit.value > 0 && (media.value?.bytes ?? 0) >= limit.value);
const headline = computed(() => {
  if (!media.value) return account.mediaError ? 'Size unavailable' : 'Adding up...';
  const used = formatBytes(media.value.bytes);
  return limit.value > 0 ? `${used} of ${formatBytes(limit.value)} used` : `${used} used`;
});

const SHADES = [0, 25, 50, 75, 90];
const kinds = computed(() =>
  mediaKinds(media.value?.kinds ?? {}).map((kind, index) => ({
    ...kind,
    color: `color-mix(in oklab, var(--ui-primary), var(--ui-text-highlighted) ${SHADES[index] ?? 0}%)`,
  })),
);
const bar = computed(() =>
  kinds.value.map((kind) => ({ key: kind.key, value: kind.bytes, color: kind.color, ui: { segment: 'min-w-1' } })),
);

const holders = computed(() =>
  mediaHolders(media.value?.largest ?? []).map((holder) => ({ ...holder, name: nameOf(holder), to: linkOf(holder) })),
);

const SHOWN_AUDIO = 5;
const allAudio = ref(false);
const audio = computed(() => media.value?.audio ?? []);
const audioBytes = computed(() => media.value?.kinds.audio ?? 0);
const shownAudio = computed(() =>
  (allAudio.value ? audio.value : audio.value.slice(0, SHOWN_AUDIO)).map(({ id, bytes }) => ({
    id,
    bytes,
    name: nameOf({ type: 'chat', id }),
  })),
);

const outcome = useOutcomeToasts();
const confirmOpen = ref(false);
/** The chat whose audio is asked about; null is all chats. The dialog keeps it while it closes. */
const asked = ref<{ id: string; name: string; bytes: number } | null>(null);
const busy = ref(false);
const failure = ref<string | null>(null);
const question = computed(() => {
  const what = asked.value ? `the spoken audio of "${asked.value.name}"` : 'the spoken audio of all chats';
  const size = formatBytes(asked.value ? asked.value.bytes : audioBytes.value);
  return `This deletes ${what} and frees ${size}. The messages stay. Reading them aloud again makes new audio, which costs again with a paid voice.`;
});

function ask(chat: typeof asked.value): void {
  asked.value = chat;
  failure.value = null;
  confirmOpen.value = true;
}

async function deleteAudio(): Promise<void> {
  busy.value = true;
  failure.value = null;
  const result = await account.deleteAudio(asked.value?.id);
  busy.value = false;
  if (!result.ok) {
    failure.value = result.error.message;
    return;
  }
  confirmOpen.value = false;
  outcome.done(`Spoken audio deleted, ${formatBytes(result.value.bytes)} freed`);
}

function nameOf({ type, id }: Pick<MediaHolder, 'type' | 'id'>): string {
  if (type === 'chat') return chats.get(id)?.name || 'Untitled chat';
  const list = type === 'universe' ? collections.universes : collections.characters;
  const card = list.find((entry) => entry.id === id);
  return card?.display_name || card?.name || `Unnamed ${type}`;
}

function linkOf({ type, id }: MediaHolder) {
  return type === 'chat'
    ? { name: 'chat', params: { id } }
    : { name: 'library', params: { kind: type === 'universe' ? 'universes' : 'characters', id } };
}
</script>

<template>
  <FormSection title="Media" data-account-media data-account-tab>
    <template #actions>
      <UButton
        class="touch-target touch-square"
        data-account-media-refresh
        type="button"
        label="Refresh"
        size="sm"
        color="neutral"
        variant="outline"
        :loading="account.mediaLoading"
        @click="account.loadMedia(true)"
      />
    </template>
    <div class="flex min-w-0 flex-col gap-3">
      <p
        data-account-media-total
        class="m-0 text-sm font-medium"
        :class="reached ? 'text-warning' : 'text-highlighted'"
        role="status"
      >
        {{ headline }}
      </p>
      <!-- The list below says the same in words and numbers. -->
      <UProgressGroup
        v-if="media && bar.length > 0"
        data-account-media-bar
        aria-hidden="true"
        :items="bar"
        :max="Math.max(media.bytes, limit)"
        size="md"
        :ui="{ base: 'gap-px', list: 'hidden' }"
      />
      <UAlert
        v-if="account.mediaError"
        data-account-media-error
        color="error"
        variant="subtle"
        :title="account.mediaError.message"
        role="alert"
      />
      <UAlert
        v-if="reached"
        data-account-media-reached
        color="warning"
        variant="subtle"
        title="The media limit is reached"
        description="No new pictures or spoken audio are saved until there is room. Chats go on as before, and nothing is deleted by itself."
      >
        <template #actions><GuideButton guide="free-space" label="How do I free space?" /></template>
      </UAlert>
      <ul v-if="kinds.length > 0" data-account-media-kinds class="m-0 flex list-none flex-wrap gap-x-5 gap-y-1 p-0">
        <li v-for="kind in kinds" :key="kind.key" :data-media-kind="kind.key" class="flex items-center gap-1.5 text-sm">
          <span class="size-2.5 shrink-0 rounded-sm" :style="{ backgroundColor: kind.color }" />
          <span class="text-muted">{{ kind.label }}</span>
          <span class="tabular-nums text-default">{{ formatBytes(kind.bytes) }}</span>
        </li>
      </ul>
      <div v-if="holders.length > 0" class="flex min-w-0 flex-col gap-1">
        <h4 class="m-0 text-sm font-medium text-highlighted">Largest</h4>
        <ul data-account-media-largest class="m-0 flex list-none flex-col p-0">
          <li
            v-for="holder in holders"
            :key="`${holder.type}:${holder.id}`"
            :data-media-holder="holder.id"
            class="flex min-w-0 items-center justify-between gap-3 text-sm"
          >
            <ULink :to="holder.to" class="touch-target flex min-w-0 items-center py-1 underline">
              <span class="truncate">{{ holder.name }}</span>
            </ULink>
            <span class="shrink-0 tabular-nums text-muted">{{ holder.type }}, {{ formatBytes(holder.bytes) }}</span>
          </li>
        </ul>
      </div>
      <div v-if="audio.length > 0" data-account-audio class="flex min-w-0 flex-col gap-1">
        <div class="flex min-w-0 items-center justify-between gap-3">
          <h4 class="m-0 text-sm font-medium text-highlighted">Spoken audio</h4>
          <UButton
            class="touch-target"
            data-account-audio-delete-all
            type="button"
            label="Delete all"
            aria-label="Delete the spoken audio of all chats"
            size="xs"
            color="error"
            variant="outline"
            @click="ask(null)"
          />
        </div>
        <ul class="m-0 flex list-none flex-col p-0">
          <li
            v-for="chat in shownAudio"
            :key="chat.id"
            :data-audio-of="chat.id"
            class="flex min-w-0 items-center gap-3 text-sm"
          >
            <span class="min-w-0 flex-1 truncate text-default">{{ chat.name }}</span>
            <span class="shrink-0 tabular-nums text-muted">{{ formatBytes(chat.bytes) }}</span>
            <UButton
              class="touch-target touch-square"
              type="button"
              :icon="icons.trash"
              :aria-label="`Delete the spoken audio of ${chat.name}`"
              size="xs"
              color="error"
              variant="ghost"
              @click="ask(chat)"
            />
          </li>
        </ul>
        <UButton
          v-if="audio.length > SHOWN_AUDIO && !allAudio"
          class="touch-target self-start"
          data-account-audio-more
          type="button"
          :label="`Show all ${audio.length} chats`"
          size="xs"
          color="neutral"
          variant="link"
          @click="allAudio = true"
        />
      </div>
      <p class="m-0 text-sm text-muted">
        Deleting a picture or a chat frees its space at once. A copied picture, as in a branch of a chat, counts again.
      </p>
    </div>
    <ConfirmDialog
      v-model:open="confirmOpen"
      title="Delete spoken audio"
      :message="question"
      confirm-label="Delete audio"
      destructive
      :busy="busy"
      :error="failure"
      @cancel="confirmOpen = false"
      @confirm="deleteAudio"
    />
  </FormSection>
</template>
