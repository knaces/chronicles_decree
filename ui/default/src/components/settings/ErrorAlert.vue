<script setup lang="ts">
import { Button, Message } from 'openvue';
import type { UiError } from '@/stores';

// Inline error alert with optional request id and retry action (never
// toast-only failure).

withDefaults(
  defineProps<{
    error?: UiError | null;
    title?: string;
    retryLabel?: string;
    busy?: boolean;
  }>(),
  {
    error: null,
    title: '',
    retryLabel: '',
    busy: false,
  },
);

const emit = defineEmits<{ (event: 'retry'): void }>();
</script>

<template>
  <Message v-if="error" severity="error" :closable="false" role="alert">
    <div class="u-col u-gap-1">
      <strong v-if="title">{{ title }}</strong>
      <span>{{ error.message }}</span>
      <span v-if="error.requestId" class="u-muted" style="font-size: 0.8rem">
        Request id: <code>{{ error.requestId }}</code>
      </span>
      <div v-if="retryLabel">
        <Button
          :label="retryLabel"
          size="small"
          severity="danger"
          outlined
          :disabled="busy"
          @click="emit('retry')"
        />
      </div>
    </div>
  </Message>
</template>
