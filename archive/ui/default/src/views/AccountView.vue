<script setup lang="ts">
// Top-level Account page route: shared scaffold + account identity, password,
// sessions, and profile reset.
import PageScaffold from '@/components/shell/PageScaffold.vue';
import AccountPage from '@/views/settings/pages/AccountPage.vue';
</script>

<template>
  <PageScaffold
    title="Account"
    description="Account identity, password, sessions, and profile reset."
  >
    <AccountPage />
  </PageScaffold>
</template>
