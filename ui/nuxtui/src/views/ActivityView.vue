<script setup lang="ts">
// Activity page (/activity): the work of every chat, guided add and the
// library in one list. A chat's own panel shows only that chat's part of it.
import { watch } from 'vue';
import UPage from '@nuxt/ui/components/Page.vue';
import UPageHeader from '@nuxt/ui/components/PageHeader.vue';
import UPageBody from '@nuxt/ui/components/PageBody.vue';
import ActivityPanel from '@/components/panels/ActivityPanel.vue';
import { useJobsStore } from '@/stores';

const jobs = useJobsStore();
watch(() => jobs.unseenFailures.length, () => jobs.markFailuresSeen(), { immediate: true });
</script>

<template>
  <UPage data-view="activity" class="min-h-0 min-w-0 flex-1">
    <UPageHeader title="Activity" :as="{ title: 'h1' }" class="shrink-0" />
    <UPageBody class="min-h-0 min-w-0 flex-1 overflow-y-auto">
      <ActivityPanel />
    </UPageBody>
  </UPage>
</template>
