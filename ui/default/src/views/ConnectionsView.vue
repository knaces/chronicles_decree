<script setup lang="ts">
// Top-level Connections page route: shared scaffold + the Connections page.
import PageScaffold from '@/components/shell/PageScaffold.vue';
import ConnectionsPage from '@/views/settings/pages/ConnectionsPage.vue';
</script>

<template>
  <PageScaffold
    title="Connections"
    description="Secrets, API endpoints, connection profiles, models, and default role stars."
  >
    <ConnectionsPage />
  </PageScaffold>
</template>
