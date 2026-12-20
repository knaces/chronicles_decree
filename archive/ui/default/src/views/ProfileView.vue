<script setup lang="ts">
// Top-level Profile page route: shared scaffold + profile behavior/UI prefs.
import PageScaffold from '@/components/shell/PageScaffold.vue';
import ProfilePage from '@/views/settings/pages/ProfilePage.vue';
</script>

<template>
  <PageScaffold
    title="Profile"
    description="Profile behavior, promptbook and lorebook defaults, raw profile config, and UI preferences."
  >
    <ProfilePage />
  </PageScaffold>
</template>
