<script setup lang="ts">
// Top-level Quick replies page route: shared scaffold + the quick replies
// collection editor.
import PageScaffold from '@/components/shell/PageScaffold.vue';
import QuickRepliesPage from '@/views/settings/pages/QuickRepliesPage.vue';
</script>

<template>
  <PageScaffold
    title="Quick replies"
    description="Reusable snippets with slash shortcuts, categories, and ordering."
  >
    <QuickRepliesPage />
  </PageScaffold>
</template>
