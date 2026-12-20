<script setup lang="ts">
import { computed, ref } from 'vue';
import { Message, ProgressSpinner, ToggleButton } from 'openvue';
import { StarFillIcon, StarIcon } from '@/design';
import { useSettingsStore } from '@/stores';
import {
  CONNECTION_ROLE_DEFS,
  isPartyPairRole,
  roleAssignmentPatch,
} from './connection-helpers';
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
  if (isPartyPairRole(role)) {
    return (
      assignments.value?.['party.role.response_connection_id'] === props.connectionId &&
      assignments.value?.['party.role.generation_connection_id'] === props.connectionId
    );
  }
  return assignments.value?.[role] === props.connectionId;
}

function labelFor(role: ConnectionRoleKey, label: string): string {
  const name = props.connectionName || props.connectionId;
  const target = isPartyPairRole(role) ? 'Party text role pair' : label;
  return isAssigned(role)
    ? `Remove ${target} from ${name}`
    : `Assign ${target} to ${name}`;
}

async function toggleRole(role: ConnectionRoleKey): Promise<void> {
  if (busyRole.value) return;
  errorText.value = null;
  busyRole.value = role;
  try {
    const next = isAssigned(role) ? null : props.connectionId;
    // Party reply + generation are one pair: write both keys together.
    const res = await settings.saveRoles(roleAssignmentPatch(role, next));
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
      <ToggleButton
        v-for="role in CONNECTION_ROLE_DEFS"
        :key="role.value"
        :model-value="isAssigned(role.value)"
        size="small"
        :aria-label="labelFor(role.value, role.label)"
        v-tooltip.top="labelFor(role.value, role.label) + (role.pair ? ' (party reply + generation written together)' : '')"
        :disabled="busyRole !== null && busyRole !== role.value"
        @update:model-value="() => toggleRole(role.value)"
      >
        <ProgressSpinner
          v-if="busyRole === role.value"
          style="width: 0.85rem; height: 0.85rem"
          stroke-width="3"
        />
        <StarFillIcon v-else-if="isAssigned(role.value)" width="14" height="14" aria-hidden="true" />
        <StarIcon v-else width="14" height="14" aria-hidden="true" />
        <span v-if="!compact" style="margin-left: 0.25rem">{{ role.label }}</span>
      </ToggleButton>
    </div>
    <Message v-if="errorText" severity="error" :closable="false" size="small" role="alert">
      {{ errorText }}
    </Message>
  </div>
</template>

