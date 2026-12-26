<script setup lang="ts">
// Another version of a reply or greeting that later turns already build on:
// those stay as they are, and a new chat goes on from the version picked here.
import { computed, ref } from 'vue';
import { useRouter } from 'vue-router';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import ContainerFooter from '@/components/container/ContainerFooter.vue';
import SwipePages from '@/components/container/SwipePages.vue';
import DialogContainer from '@/components/container/DialogContainer.vue';
import { useChatStore, useCollectionsStore } from '@/stores';
import type { Row } from '@/stores';
import GreetingPreview from './GreetingPreview.vue';
import VariantPager from './VariantPager.vue';

const props = defineProps<{ row: Row }>();
const emit = defineEmits<{ close: [] }>();

const chat = useChatStore();
const collections = useCollectionsStore();
const router = useRouter();

const greeting = computed(() => props.row.origin === 'greeting');
const versions = computed(() => (greeting.value ? chat.greetingVariants : props.row.variants));
const current = greeting.value ? chat.greetingIndex : props.row.variant_index;
const index = ref(current === 0 ? 1 : current - 1);
const busy = ref(false);
const error = ref('');
const universe = computed(
  () =>
    collections.universes.find((card) => card.id === chat.settings?.values?.universe_id) ?? null,
);

async function start(): Promise<void> {
  if (busy.value) return;
  busy.value = true;
  error.value = '';
  try {
    const created = await chat.branchWithVersion(props.row, index.value);
    if (!created) {
      error.value = chat.actionError?.message ?? 'Could not start a new chat from this version';
      return;
    }
    emit('close');
    await router.push(`/chat/${encodeURIComponent(created.id)}`).catch(() => undefined);
  } finally {
    busy.value = false;
  }
}
</script>

<template>
  <DialogContainer
    mode="modal"
    open
    title="Branch with another version"
    :closable="!busy"
    :dismissible="!busy"
    @update:open="emit('close')"
  >
    <template #body>
      <div data-branch-version class="flex min-w-0 flex-col gap-3 p-3">
        <p class="m-0 text-sm text-default">
          A new chat starts here and goes on from the version below. This chat stays as it is.
        </p>
        <SwipePages
          v-slot="{ index: page }"
          :index="index"
          :total="versions.length"
          label="Versions"
          :show="(page) => { index = page; }"
          :locked="busy"
        >
          <GreetingPreview
            :label="greeting ? 'Opening message' : 'Reply'"
            :text="versions[page] ?? ''"
            :universe="universe"
          />
        </SwipePages>
        <VariantPager
          noun="version"
          :index="index"
          :total="versions.length"
          :busy="busy"
          @step="index += $event"
        >
          <span v-if="index === current" class="text-xs">Used in this chat</span>
        </VariantPager>
        <UAlert v-if="error" color="error" variant="subtle" :title="error" role="alert" />
      </div>
    </template>
    <template #footer>
      <ContainerFooter>
        <UButton
          label="Cancel"
          color="neutral"
          variant="ghost"
          class="touch-target"
          :disabled="busy"
          @click="emit('close')"
        />
        <UButton
          label="Start a new chat"
          class="touch-target"
          :loading="busy"
          data-branch-version-start
          @click="start"
        />
      </ContainerFooter>
    </template>
  </DialogContainer>
</template>
