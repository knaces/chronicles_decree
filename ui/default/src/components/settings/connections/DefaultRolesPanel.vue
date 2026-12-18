<script setup lang="ts">
import { computed, ref } from 'vue';
import { RouterLink } from 'vue-router';
import { Button, Card, Skeleton, Tag } from 'openvue';
import { useSettingsStore } from '@/stores';
import type { ConnectionRoleKey } from '@/stores';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import RoleStars from '@/components/settings/RoleStars.vue';
import {
  CONNECTION_ROLE_DEFS,
  assignedRoleLabels,
} from '@/components/settings/connection-helpers';

// Default roles tab: explains profile defaults, lists each capability's
// resolved connection, and offers per-connection role stars for quick assign.
// Stars write profile config roles immediately; tables/dialogs read the same
// reactive store state so assignments stay in sync everywhere.

const settings = useSettingsStore();
const refreshing = ref(false);

const loading = computed(() => !settings.loaded && settings.loading);
const rolesError = computed(() => settings.errorFor('roles'));
const connections = computed(() =>
  settings.connections.map((connection) => ({
    connection,
    roles: assignedRoleLabels(connection.id, settings.connectionRoles),
  })),
);

function resolvedName(role: ConnectionRoleKey): string {
  const id = settings.defaultConnectionForRole(role);
  if (!id) return 'Not set';
  const connection = settings.connectionById(id);
  return connection ? connection.name : `${id} (missing)`;
}

async function refresh(): Promise<void> {
  if (refreshing.value) return;
  refreshing.value = true;
  try {
    await settings.refreshRoles();
  } finally {
    refreshing.value = false;
  }
}
</script>

<template>
  <Card class="conn-card">
    <template #content>
      <div class="u-col u-gap-3">
        <div class="conn-toolbar u-flex u-gap-2" role="toolbar" aria-label="Default roles toolbar">
          <span class="u-grow"></span>
          <Button
            label="Refresh"
            size="small"
            severity="secondary"
            outlined
            :loading="refreshing"
            :disabled="refreshing"
            @click="refresh"
          />
          <RouterLink to="/settings/roles" class="roles-link">
            Connection roles page
          </RouterLink>
        </div>

        <p class="u-muted roles-note">
          Profile defaults choose a connection for each capability. Normal chat preselects new chats
          and is inherited when a chat clears its override; a missing default blocks with inline
          guidance. Party replies and party generation are written together as one pair. Assign with
          the stars below, or open the Connection roles page for full pickers and type-fit checks.
        </p>

        <ErrorAlert :error="rolesError" retry-label="Retry" @retry="refresh" />

        <div
          v-if="loading"
          class="u-col u-gap-2"
          aria-busy="true"
          aria-label="Loading default roles"
        >
          <Skeleton width="100%" height="2rem" border-radius="6px" />
          <Skeleton width="100%" height="2rem" border-radius="6px" />
        </div>
        <template v-else>
          <div class="u-col u-gap-2">
            <strong style="font-size: 0.9rem">Resolved profile defaults</strong>
            <ul class="role-summary">
              <li
                v-for="role in CONNECTION_ROLE_DEFS"
                :key="role.value"
                class="u-flex u-gap-2"
                style="align-items: baseline; flex-wrap: wrap"
              >
                <strong>{{ role.label }}</strong>
                <span class="u-muted role-desc">{{ role.description }}</span>
                <Tag
                  :value="resolvedName(role.value)"
                  :severity="resolvedName(role.value) === 'Not set' ? 'secondary' : 'success'"
                />
              </li>
            </ul>
          </div>

          <div class="u-col u-gap-2">
            <strong style="font-size: 0.9rem">Quick assign by connection</strong>
            <div v-if="connections.length === 0" class="u-muted">
              No connections yet. Create one in the Connections tab first.
            </div>
            <ul v-else class="role-connections">
              <li
                v-for="row in connections"
                :key="row.connection.id"
                class="u-col u-gap-2 role-connection"
              >
                <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                  <strong>{{ row.connection.name }}</strong>
                  <Tag :value="row.connection.type || 'unknown'" severity="secondary" />
                  <Tag
                    v-for="label in row.roles"
                    :key="label"
                    :value="label"
                    severity="warn"
                  />
                  <span
                    v-if="row.roles.length === 0"
                    class="u-muted"
                    style="font-size: 0.8rem"
                  >
                    no default role
                  </span>
                </div>
                <RoleStars
                  :connection-id="row.connection.id"
                  :connection-name="row.connection.name"
                />
              </li>
            </ul>
          </div>
        </template>
      </div>
    </template>
  </Card>
</template>

<style scoped>
.conn-card {
  min-width: 0;
}
.conn-toolbar {
  align-items: center;
  flex-wrap: wrap;
}
.roles-note {
  margin: 0;
  font-size: 0.84rem;
}
.roles-link {
  font-size: 0.84rem;
  color: var(--p-primary-color, currentColor);
  text-decoration: underline;
  white-space: nowrap;
}
.role-summary,
.role-connections {
  list-style: none;
  margin: 0;
  padding: 0;
  display: flex;
  flex-direction: column;
  gap: 0.35rem;
}
.role-desc {
  font-size: 0.8rem;
}
.role-connection {
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
}
</style>
