<script setup lang="ts">
// The settings of one part of the system configuration: loading, load failure
// with Retry, what is invalid, and the groups. A note may follow in the slot.
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import SystemConfigGroups from './SystemConfigGroups.vue';
import type { SystemConfigFormController } from './use-system-config-form';

const props = defineProps<{
  section: 'system' | 'compression-server';
  form: SystemConfigFormController;
  retrying: boolean;
}>();
const emit = defineEmits<{ retry: [] }>();
</script>

<template>
  <section class="flex min-w-0 flex-col gap-4">
    <div
      v-if="props.form.loading"
      data-admin-loading
      aria-busy="true"
      aria-live="polite"
      class="flex flex-col gap-2"
    >
      <USkeleton class="h-4 w-1/3" />
      <USkeleton class="h-10 w-full" />
      <USkeleton class="h-4 w-1/2" />
    </div>
    <UAlert
      v-else-if="props.form.loadError"
      data-admin-load-error
      color="error"
      variant="subtle"
      title="Unable to load system configuration"
      :description="props.form.loadError"
      role="alert"
    >
      <template #actions>
        <UButton
          class="touch-target touch-square"
          data-admin-retry
          type="button"
          label="Retry"
          size="xs"
          color="neutral"
          variant="outline"
          :loading="props.retrying"
          @click="emit('retry')"
        />
      </template>
    </UAlert>

    <template v-else-if="props.form.ready">
      <UAlert
        v-if="props.form.validationIssues.length > 0"
        data-system-validation-summary
        color="error"
        variant="subtle"
        role="alert"
        :title="props.form.validationSummary"
      />

      <SystemConfigGroups :section="props.section" :form="props.form" />

      <slot />
    </template>
  </section>
</template>
