<script setup lang="ts">
import { computed } from 'vue';
import { Card, Tag } from 'openvue';
import { useHealthStore, useSessionStore } from '@/stores';
import SettingsEditorShell from '@/components/settings/SettingsEditorShell.vue';

// About page (read-only): app/build versions, capability flags, and
// browser/sync health. Client-info endpoint is not exposed by the server.

const session = useSessionStore();
const health = useHealthStore();

const capabilities = computed(() => session.capabilities);
const features = computed(() =>
  Object.entries(capabilities.value?.features ?? {})
    .map(([key, enabled]) => ({ key, enabled: enabled === true }))
    .sort((a, b) => a.key.localeCompare(b.key)),
);

function formatOffline(ms: number): string {
  if (ms <= 0) return '0s';
  return `${Math.round(ms / 1000)}s`;
}
</script>

<template>
  <SettingsEditorShell :dirty="false" hide-footer>
    <Card>
      <template #title>Application</template>
      <template #content>
        <dl class="about-dl">
          <dt>API version</dt>
          <dd>{{ capabilities?.api_version ?? 'n/a' }}</dd>
          <dt>Build version</dt>
          <dd>{{ capabilities?.build_version ?? 'n/a' }}</dd>
          <dt>Client build</dt>
          <dd>Chronicles Decree default UI</dd>
          <dt>Signed in as</dt>
          <dd>
            {{ session.displayName || 'n/a' }}
            ({{ session.account ? (session.account.is_admin ? 'admin' : 'user') : 'none' }})
          </dd>
          <dt>Sync state</dt>
          <dd>{{ session.state }} (online: {{ session.syncStatus.online ? 'yes' : 'no' }})</dd>
          <dt>Browser online</dt>
          <dd>
            {{ health.isOnline ? 'yes' : `no (offline ${formatOffline(health.offlineForMs)})` }}
          </dd>
          <dt>Shared worker</dt>
          <dd>{{ session.supported ? 'supported' : 'unsupported' }}</dd>
        </dl>
      </template>
    </Card>

    <Card>
      <template #title>Capabilities</template>
      <template #content>
        <div v-if="features.length === 0" class="u-muted">No feature flags reported.</div>
        <ul v-else class="about-list">
          <li v-for="feature in features" :key="feature.key" class="u-flex u-gap-2" style="align-items: center">
            <span>{{ feature.key }}</span>
            <Tag
              :value="feature.enabled ? 'on' : 'off'"
              :severity="feature.enabled ? 'success' : 'secondary'"
            />
          </li>
        </ul>
      </template>
    </Card>

    <Card>
      <template #title>Links and documentation</template>
      <template #content>
        <div class="u-col u-gap-1" style="font-size: 0.85rem">
          <span>Project docs: <code>docs/ARCHITECTURE.md</code>, <code>ui/default/docs/functional-spec.md</code>, <code>ui/default/docs/blueprint.md</code>.</span>
          <span>Server contract docs: <code>server/docs/http-api.md</code>, <code>server/docs/ui-datastore.md</code>.</span>
          <span class="u-muted">This page is read-only; nothing here changes canonical data.</span>
        </div>
      </template>
    </Card>
  </SettingsEditorShell>
</template>

<style scoped>
.about-dl {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.25rem 0.75rem;
  margin: 0;
  font-size: 0.86rem;
}
.about-dl dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.about-dl dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.about-list {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.2rem;
  font-size: 0.84rem;
  overflow-wrap: anywhere;
}
</style>
