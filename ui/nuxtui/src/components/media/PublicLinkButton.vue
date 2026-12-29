<script setup lang="ts">
// "Copy link" for one picture: anyone with the address can see it, until the
// optional end date. Shown only while the administrator allows public links.
import { computed, onBeforeUnmount, onMounted, ref, watch } from 'vue';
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

const failure = ref('');
let generation = 0;

function reset(): void {
  generation++;
  address.value = '';
  copied.value = false;
  failure.value = '';
  busy.value = false;
}

onMounted(() => void store.load());
onBeforeUnmount(reset);
watch(
  () => [props.kind, props.ownerId, props.mediaId, store.allowed],
  reset,
);

/** End of the chosen day in local time; 0 keeps the link until revoked. */
const expiresAt = computed(() =>
  until.value ? new Date(`${until.value}T23:59:59`).getTime() : 0,
);
const now = ref(Date.now());
const past = computed(() => until.value !== '' && !(expiresAt.value > now.value));
watch(until, () => {
  now.value = Date.now();
  reset();
});

async function create(): Promise<void> {
  now.value = Date.now();
  if (busy.value || past.value) return;
  reset();
  const request = generation;
  busy.value = true;
  try {
    const result = await store.create({
      kind: props.kind,
      owner_id: props.ownerId,
      media_id: props.mediaId,
      ...(expiresAt.value ? { expires_at: expiresAt.value } : {}),
    });
    if (request !== generation) return;
    if ('error' in result) {
      failure.value = result.error.message;
      return;
    }
    address.value = `${window.location.origin}${result.path}`;
    const success = await copyToClipboard(address.value);
    if (request === generation) copied.value = success;
  } finally {
    if (request === generation) busy.value = false;
  }
}
</script>

<template>
  <UPopover v-if="store.allowed" @update:open="!$event && reset()">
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
        <p class="m-0 text-xs text-muted">Anyone with the link can see this picture. Each link stays active until its own end date or until you revoke it in Settings &gt; Shared. Without a date it never expires.</p>
        <label class="flex items-center gap-2 text-sm text-muted">
          New link ends on
          <UInput v-model="until" :disabled="busy" type="date" data-public-link-until />
        </label>
        <p v-if="past" class="m-0 text-xs text-error" role="alert">Choose a date ahead.</p>
        <p v-if="failure" class="m-0 text-xs text-error" role="alert">{{ failure }}</p>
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
