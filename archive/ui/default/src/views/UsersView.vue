<script setup lang="ts">
// Top-level Users page route (admin-only, guarded by the router): shared
// scaffold + admin account management.
import PageScaffold from '@/components/shell/PageScaffold.vue';
import UsersPage from '@/views/settings/pages/UsersPage.vue';
</script>

<template>
  <PageScaffold
    title="Users"
    description="Create accounts, edit roles and activation, issue invitations, and reset passwords."
  >
    <UsersPage />
  </PageScaffold>
</template>
