<script setup lang="ts">
// Shared layout shell for config-form tabs (profile forms: Defaults, Global
// Queue, Images, Scroll, Compression): fills the container body. First load
// shows a skeleton; first-load errors show an inline alert with Retry; once
// loaded the slot content stays mounted across refreshes with an aria-busy
// root, a subtle refreshing status, an inline refresh error, a stale banner
// with Refresh, a header Refresh action, and a saved status announcement. The
// data-profile-* hooks and copy are the existing config-form surface contract.
// The footer slot is a sibling of the sole scroll body, not sticky content; on a
// short screen the bars above scroll with that body (short-form.ts).
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USkeleton from '@nuxt/ui/components/Skeleton.vue';
import SectionGroup from '@/components/container/SectionGroup.vue';
import SectionToggles from '@/components/container/SectionToggles.vue';
import ShortFormBars from '@/components/container/ShortFormBars.vue';
import { provideBarsPlace } from '@/components/container/short-form';
import { icons } from '@/design/icons';

const props = withDefaults(
  defineProps<{
    tab: string;
    loading: boolean;
    loadError?: string;
    refreshing?: boolean;
    stale?: boolean;
    refreshError?: string;
  }>(),
  {
    loadError: '',
    refreshing: false,
    stale: false,
    refreshError: '',
  },
);

const barsPlace = provideBarsPlace();
const emit = defineEmits<{ retry: []; refresh: [] }>();
</script>

<template>
  <div
    :data-profile-form="props.tab"
    :aria-busy="props.loading || props.refreshing ? 'true' : undefined"
    class="flex h-full min-h-0 min-w-0 flex-col"
  >
    <div
      v-if="props.loading"
      data-profile-loading
      aria-busy="true"
      aria-live="polite"
      class="flex min-h-0 min-w-0 flex-1 flex-col gap-3 p-3 sm:p-4"
    >
      <USkeleton class="h-4 w-1/3" />
      <USkeleton class="h-10 w-full" />
      <USkeleton class="h-4 w-1/2" />
      <USkeleton class="h-10 w-full" />
    </div>
    <div
      v-else-if="props.loadError"
      class="flex min-h-0 min-w-0 flex-1 flex-col p-3 sm:p-4"
    >
      <UAlert
        data-profile-load-error
        color="error"
        variant="subtle"
        title="Unable to load profile settings"
        :description="props.loadError"
        role="alert"
      >
        <template #actions>
          <UButton
            data-profile-retry
            type="button"
            label="Retry"
            size="xs"
            color="neutral"
            variant="outline"
            @click="emit('retry')"
          />
        </template>
      </UAlert>
    </div>
    <SectionGroup v-else :id="props.tab">
      <ShortFormBars :place="barsPlace">
        <div
          data-profile-toolbar
          class="flex shrink-0 items-center justify-end gap-2 px-3 sm:px-4"
        >
          <span
            v-if="props.refreshing"
            data-profile-refreshing
            role="status"
            aria-live="polite"
            class="text-xs text-muted"
          >Refreshing...</span>
          <SectionToggles />
          <UButton
            data-profile-refresh
            type="button"
            :icon="icons.refreshCw"
            aria-label="Refresh"
            title="Refresh"
            size="xs"
            color="neutral"
            variant="ghost"
            square
            :loading="props.refreshing"
            :disabled="props.refreshing"
            @click="emit('refresh')"
          />
        </div>
        <div
          v-if="props.stale || props.refreshError"
          data-profile-notices
          class="flex shrink-0 flex-col gap-2 px-3 pt-2 sm:px-4"
        >
          <UAlert
            v-if="props.stale"
            data-profile-stale
            color="warning"
            variant="subtle"
            title="Settings changed on the server"
            description="Refresh to revalidate the server values; your local edits are kept."
            role="status"
          >
            <template #actions>
              <UButton
                data-profile-stale-refresh
                type="button"
                label="Refresh"
                size="xs"
                color="neutral"
                variant="outline"
                :loading="props.refreshing"
                :disabled="props.refreshing"
                @click="emit('refresh')"
              />
            </template>
          </UAlert>
          <UAlert
            v-if="props.refreshError"
            data-profile-refresh-error
            color="error"
            variant="subtle"
            title="Unable to refresh settings"
            :description="props.refreshError"
            role="alert"
          />
        </div>
      </ShortFormBars>
      <slot />
      <slot name="footer" />
    </SectionGroup>
  </div>
</template>
