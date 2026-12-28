<script setup lang="ts">
// Settings > Shared: the account's live picture links, each revocable. The tab
// loads them.
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { formatTimestamp } from '@/components/chat/helpers';
import { usePublicLinksStore } from '@/stores/publicLinks';
import type { PublicLinkResponse } from '@/contracts/wire.generated';
import DialogContainer from '@/components/container/DialogContainer.vue';

const props = defineProps<{ open: boolean }>();
const emit = defineEmits<{ 'update:open': [open: boolean] }>();

const store = usePublicLinksStore();

const KIND_LABELS: Record<string, string> = {
  chat: 'Chat picture',
  character: 'Character picture',
  universe: 'Universe picture',
};

function describe(link: PublicLinkResponse): string {
  const ends = link.expires_at ? `ends ${formatTimestamp(link.expires_at)}` : 'no end date';
  return `${KIND_LABELS[link.kind] ?? 'Picture'} - made ${formatTimestamp(link.created_at)}, ${ends}`;
}
</script>

<template>
  <DialogContainer
    :open="props.open"
    title="Picture links"
    informational
    @update:open="emit('update:open', $event)"
  >
    <template #body>
    <div data-public-links class="flex min-w-0 flex-col gap-2 p-3">
      <p class="m-0 text-xs text-muted">
        {{
          store.allowed
            ? 'Make links with Copy link on a chat or gallery picture. Addresses are shown only when made.'
            : 'Public links are turned off on this server, so no link works.'
        }}
      </p>
      <UAlert v-if="store.error" color="error" variant="subtle" :title="store.error.message" role="alert" />
      <p v-if="store.links.length === 0" class="m-0 text-sm text-muted" data-public-links-empty>
        No links.
      </p>
      <ul v-else class="m-0 flex list-none flex-col gap-1 p-0">
        <li
          v-for="link in store.links"
          :key="link.id"
          class="flex min-w-0 flex-wrap items-center gap-2 text-sm"
          :data-public-link-row="link.id"
        >
          <span class="min-w-0 break-words text-default">{{ describe(link) }}</span>
          <UButton
            label="Revoke"
            size="xs"
            color="error"
            variant="outline"
            class="touch-target"
            :data-public-link-revoke="link.id"
            @click="store.revoke(link.id)"
          />
        </li>
      </ul>
    </div>
    </template>
  </DialogContainer>
</template>
