<script setup lang="ts">
// Shared page/settings topbar: title + description with the standard
// secondary Close/Back button (icon + label, never wrapping). Used by
// SettingsView and the top-level page scaffold so every page close control
// matches the other secondary buttons.
import { Button, Skeleton } from 'openvue';
import { AngleLeftIcon } from '@/design';

const props = withDefaults(
  defineProps<{
    title: string;
    description?: string;
    closeLabel?: string;
    loading?: boolean;
  }>(),
  { description: '', closeLabel: 'Close', loading: false },
);

const emit = defineEmits<{ (event: 'close'): void }>();
</script>

<template>
  <header class="page-topbar u-flex u-gap-2">
    <div class="page-topbar__heading u-col u-grow">
      <template v-if="props.loading">
        <Skeleton width="40%" height="1.4rem" />
        <Skeleton width="60%" height="0.9rem" />
      </template>
      <template v-else>
        <h1 class="page-topbar__title">{{ props.title }}</h1>
        <p v-if="props.description" class="page-topbar__description u-muted">
          {{ props.description }}
        </p>
      </template>
    </div>
    <Button
      class="page-close"
      size="small"
      severity="secondary"
      outlined
      :label="props.closeLabel"
      @click="emit('close')"
    >
      <template #icon><AngleLeftIcon width="14" height="14" aria-hidden="true" /></template>
    </Button>
  </header>
</template>

<style scoped>
.page-topbar {
  flex: none;
  align-items: flex-start;
  justify-content: space-between;
  gap: 0.75rem;
  min-width: 0;
  padding-bottom: 0.6rem;
  border-bottom: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  margin-bottom: 0.25rem;
}
.page-topbar__heading {
  min-width: 0;
}
.page-topbar__title {
  margin: 0;
  font-size: 1.35rem;
  overflow-wrap: anywhere;
}
.page-topbar__description {
  margin: 0;
  font-size: 0.88rem;
}
.page-close {
  flex: 0 0 auto;
  align-self: flex-start;
  white-space: nowrap;
}
.page-close :deep(.p-button-label) {
  white-space: nowrap;
}
</style>
