<script setup lang="ts">
// Says whether lore is matched by meaning with the saved connection, and if
// not, what is missing.
import { onMounted, watch } from 'vue';
import UButton from '@nuxt/ui/components/Button.vue';
import { useVectorsStore } from '@/stores';
import { formatUiErrorText } from '@/shared/errors';

const props = defineProps<{ connectionId: string }>();

const vectors = useVectorsStore();

onMounted(vectors.check);
watch(() => props.connectionId, vectors.check);
</script>

<template>
  <div data-vector-status class="col-span-full flex min-w-0 flex-wrap items-center gap-2 text-xs">
    <span v-if="vectors.error" class="text-error" role="alert">{{ formatUiErrorText(vectors.error) }}</span>
    <span v-else-if="!vectors.status" class="text-muted">Checking lore matching by meaning...</span>
    <span v-else-if="vectors.status.ready" class="text-success">
      Lore is matched by meaning with {{ vectors.status.source === 'connection' ? 'the embedding connection' : 'the companion model' }}.
    </span>
    <span v-else class="text-warning" role="status">
      Lore is matched by words only. {{ vectors.status.reason }}
    </span>
    <UButton
      type="button"
      label="Check again"
      size="xs"
      color="neutral"
      variant="outline"
      class="touch-target"
      :loading="vectors.loading"
      @click="vectors.check"
    />
  </div>
</template>
