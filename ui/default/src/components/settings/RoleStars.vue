<script setup lang="ts">
import { computed, ref } from 'vue';
import { Button, Message } from 'openvue';
import { StarFillIcon, StarIcon } from '@/design';
import { useSettingsStore } from '@/stores';
import { CONNECTION_ROLE_DEFS } from './connection-helpers';
import type { ConnectionRoleKey } from '@/stores';

// Default-role stars for one connection: clicking a star assigns that role to
// the connection (click again to clear). Mirrors the roles editor.

const props = withDefaults(
  defineProps<{
    connectionId: string;
    connectionName?: string;
    compact?: boolean;
  }>(),
  {
    connectionName: '',
    compact: false,
  },
);

const settings = useSettingsStore();
const busyRole = ref<ConnectionRoleKey | null>(null);
const errorText = ref<string | null>(null);

const assignments = computed(() => settings.connectionRoles);

function isAssigned(role: ConnectionRoleKey): boolean {
  return assignments.value?.[role] === props.connectionId;
}

function labelFor(role: ConnectionRoleKey, label: string): string {
  const name = props.connectionName || props.connectionId;
  return isAssigned(role)
    ? `Remove ${label} role from ${name}`
    : `Assign ${label} role to ${name}`;
}

async function toggleRole(role: ConnectionRoleKey): Promise<void> {
  if (busyRole.value) return;
  errorText.value = null;
  busyRole.value = role;
  try {
    const next = isAssigned(role) ? null : props.connectionId;
    const res = await settings.saveRoles({ [role]: next });
    if (!res) {
      errorText.value = settings.errorFor('roles')?.message ?? 'Could not update connection roles';
    }
  } finally {
    busyRole.value = null;
  }
}
</script>

<template>
  <div class="u-col u-gap-1">
    <div class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap" role="group" :aria-label="`Default roles for ${connectionName || connectionId}`">
      <Button
        v-for="role in CONNECTION_ROLE_DEFS"
        :key="role.value"
        size="small"
        :text="!isAssigned(role.value)"
        :outlined="isAssigned(role.value)"
        :severity="isAssigned(role.value) ? 'warn' : 'secondary'"
        :aria-label="labelFor(role.value, role.label)"
        :aria-pressed="isAssigned(role.value)"
        v-tooltip.top="labelFor(role.value, role.label)"
        :loading="busyRole === role.value"
        :disabled="busyRole !== null && busyRole !== role.value"
        @click="toggleRole(role.value)"
      >
        <template #icon>
          <StarFillIcon v-if="isAssigned(role.value)" aria-hidden="true" />
          <StarIcon v-else aria-hidden="true" />
        </template>
        <span v-if="!compact" style="margin-left: 0.25rem">{{ role.label }}</span>
      </Button>
    </div>
    <Message v-if="errorText" severity="error" :closable="false" size="small" role="alert">
      {{ errorText }}
    </Message>
  </div>
</template>

