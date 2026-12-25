<script setup lang="ts">
// "Copy link" for one picture: anyone with the address can see it, until the
// optional end date. Shown only while the administrator allows public links.
import { computed, onMounted, ref, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UInput from '@nuxt/ui/components/Input.vue';
import UPopover from '@nuxt/ui/components/Popover.vue';
import { copyToClipboard } from '@/components/context/context-helpers';
import { icons } from '@/design/icons';
import { usePublicLinksStore } from '@/stores/publicLinks';

const props = defineProps<{
  kind: 'chat' | 'character' | 'universe';
  ownerId: string;
  mediaId: string;
}>();

const store = usePublicLinksStore();
const until = ref('');
const address = ref('');
const copied = ref(false);
const busy = ref(false);

onMounted(() => void store.load());
watch(
  () => [props.ownerId, props.mediaId],
  () => {
    address.value = '';
    copied.value = false;
  },
);

/** End of the chosen day in local time; 0 keeps the link until revoked. */
const expiresAt = computed(() =>
  until.value ? new Date(`${until.value}T23:59:59`).getTime() : 0,
);
const past = computed(() => until.value !== '' && !(expiresAt.value > Date.now()));

async function create(): Promise<void> {
  if (busy.value || past.value) return;
  busy.value = true;
  try {
    const path = await store.create({
      kind: props.kind,
      owner_id: props.ownerId,
      media_id: props.mediaId,
      ...(expiresAt.value ? { expires_at: expiresAt.value } : {}),
    });
    if (!path) return;
    address.value = `${window.location.origin}${path}`;
    copied.value = await copyToClipboard(address.value);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <UPopover v-if="store.allowed">
    <UButton
      data-public-link
      label="Copy link"
      :icon="icons.copy"
      size="xs"
      color="neutral"
      variant="outline"
      class="touch-target"
    />
    <template #content>
      <div data-public-link-form class="flex w-72 max-w-[90vw] flex-col gap-2 p-3">
        <p class="m-0 text-xs text-muted">Anyone who has the link can see this picture.</p>
        <label class="flex items-center gap-2 text-sm text-muted">
          Ends on
          <UInput v-model="until" type="date" data-public-link-until />
        </label>
        <p v-if="past" class="m-0 text-xs text-error" role="alert">Choose a date ahead.</p>
        <p v-if="store.error" class="m-0 text-xs text-error" role="alert">{{ store.error.message }}</p>
        <UButton
          data-public-link-create
          label="Create and copy"
          size="sm"
          :loading="busy"
          :disabled="past"
          class="touch-target self-start"
          @click="create"
        />
        <template v-if="address">
          <p class="m-0 text-xs text-muted" role="status">
            {{ copied ? 'Copied.' : 'Copy the address below.' }} It is shown only once.
          </p>
          <UInput :model-value="address" readonly aria-label="Public link address" data-public-link-address />
        </template>
      </div>
    </template>
  </UPopover>
</template>
