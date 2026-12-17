<script setup lang="ts">
import { useRoute, useRouter } from 'vue-router';
import { Button, Card } from 'openvue';

const route = useRoute();
const router = useRouter();

function goHome(): void {
  void router.push('/');
}
</script>

<template>
  <div class="not-found u-col">
    <Card style="width: min(28rem, 100%); margin-block: auto">
      <template #title>Page not found</template>
      <template #content>
        <div class="u-col u-gap-3">
          <p style="margin: 0">
            Nothing is served at <code>{{ route.fullPath }}</code>.
          </p>
          <div>
            <Button label="Go to the explorer" @click="goHome" />
          </div>
        </div>
      </template>
    </Card>
  </div>
</template>

<style scoped>
.not-found {
  height: 100%;
  overflow-y: auto;
  align-items: center;
  padding: 1.5rem;
}
</style>
