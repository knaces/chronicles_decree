<script setup lang="ts">
import { computed, nextTick, onMounted, reactive, ref, watch } from 'vue';
import { Button, Card, Fieldset, InlineMessage, Message, Select, Skeleton, Tag } from 'openvue';
import { useSettingsStore } from '@/stores';
import type { ConnectionRoleKey, ConnectionRoles } from '@/stores';
import ConflictBanner from '@/components/settings/ConflictBanner.vue';
import ErrorAlert from '@/components/settings/ErrorAlert.vue';
import RoleStars from '@/components/settings/RoleStars.vue';
import {
  CONNECTION_ROLE_DEFS,
  buildRolePatch,
  connectionRoleFit,
  createRoleDraft,
  isPartyPairRole,
  roleConnectionOptions,
  validateRoleDraft,
} from '@/components/settings/connection-helpers';
import type { RoleDraft } from '@/components/settings/connection-helpers';
import { deepEqual, isConflictUiError } from '@/components/settings/settings-helpers';
import { useSettingsDraftGuard } from '@/composables/useSettingsDraftGuard';

// Connection roles page: capability-role pickers over real profile config role
// keys, filtered by connection type, with default-role stars mirror, party
// text pair validation (written together), CAS save, and conflict handling.

const settings = useSettingsStore();

function domIdFor(role: ConnectionRoleKey): string {
  return `role-${role.replace(/\./g, '-')}`;
}

const baseline = ref<RoleDraft>(createRoleDraft(settings.connectionRoles));
const draft = reactive<RoleDraft>(createRoleDraft(settings.connectionRoles));
const saving = ref(false);
const conflict = ref(false);
const localError = ref<string | null>(null);
const roleIssues = computed(() => validateRoleDraft(draft));

function adoptFrom(roles: ConnectionRoles | null | undefined): void {
  const next = createRoleDraft(roles);
  baseline.value = next;
  Object.assign(draft, next);
}

const dirty = computed(() => !deepEqual(draft, baseline.value));
const error = computed(() => settings.errorFor('roles'));
const loading = computed(() => !settings.connectionRoles && settings.loading);

watch(
  () => settings.connectionRoles,
  (roles) => {
    if (roles && !dirty.value && !saving.value) adoptFrom(roles);
  },
  { immediate: true, deep: true },
);

function patchFromDraft(): Partial<Record<ConnectionRoleKey, string | null>> {
  return buildRolePatch(baseline.value, draft);
}

async function save(): Promise<boolean> {
  if (!dirty.value || saving.value || roleIssues.value.length > 0) return false;
  const patch = patchFromDraft();
  if (Object.keys(patch).length === 0) return false;
  saving.value = true;
  conflict.value = false;
  localError.value = null;
  try {
    const res = await settings.saveRoles(patch);
    if (res) {
      adoptFrom(res);
      return true;
    }
    if (isConflictUiError(settings.errorFor('roles'))) conflict.value = true;
    return false;
  } finally {
    saving.value = false;
  }
}

async function reload(): Promise<void> {
  conflict.value = false;
  const refreshed = await settings.refreshRoles();
  await nextTick();
  adoptFrom(refreshed ?? settings.connectionRoles);
}

async function overwrite(): Promise<void> {
  if (!dirty.value || saving.value || roleIssues.value.length > 0) return;
  const patch = patchFromDraft();
  if (Object.keys(patch).length === 0) return;
  conflict.value = false;
  saving.value = true;
  try {
    await settings.refreshRoles();
    await nextTick();
    const res = await settings.saveRoles(patch);
    if (res) adoptFrom(res);
    else if (settings.errorFor('roles')) localError.value = settings.errorFor('roles')?.message ?? null;
  } finally {
    saving.value = false;
  }
}

function optionsFor(role: ConnectionRoleKey): Array<{ label: string; value: string }> {
  const current = draft[role];
  const options = roleConnectionOptions(settings.connections, role, current.length > 0 ? current : null).map(
    (option) => ({ label: option.label, value: option.value }),
  );
  return [{ label: 'Unset (no default)', value: '' }, ...options];
}

function selectedFit(role: ConnectionRoleKey): 'ok' | 'incompatible' | 'unknown' | null {
  const id = draft[role];
  if (!id) return null;
  const connection = settings.connectionById(id);
  if (!connection) return null;
  return connectionRoleFit(connection, role);
}

function resolvedName(role: ConnectionRoleKey): string {
  const id = settings.defaultConnectionForRole(role);
  if (!id) return 'none';
  const connection = settings.connectionById(id);
  return connection ? connection.name : id;
}

function assignedRoleLabels(connectionId: string): string[] {
  const labels: string[] = [];
  for (const role of CONNECTION_ROLE_DEFS) {
    if (settings.connectionRoles?.[role.value] !== connectionId) continue;
    if (isPartyPairRole(role.value)) {
      const other = role.value === 'party.role.response_connection_id'
        ? 'party.role.generation_connection_id'
        : 'party.role.response_connection_id';
      if (settings.connectionRoles?.[other] === connectionId) {
        if (role.value === 'party.role.response_connection_id') labels.push('Party text (pair)');
        continue;
      }
    }
    labels.push(role.label);
  }
  return labels;
}

useSettingsDraftGuard({
  id: 'roles',
  label: 'Connection roles',
  dirty: () => dirty.value,
  save,
  discard: () => Object.assign(draft, baseline),
});

onMounted(() => {
  void settings.ensureLoaded();
});
</script>

<template>
  <div class="u-col u-gap-3">
    <div v-if="loading" class="u-col u-gap-2" aria-busy="true" aria-label="Loading connection roles">
      <Skeleton width="30%" height="1rem" />
      <Skeleton width="100%" height="12rem" border-radius="8px" />
    </div>
    <template v-else>
      <ConflictBanner :visible="conflict" :busy="saving" @reload="reload" @overwrite="overwrite" />
      <ErrorAlert :error="localError ? { message: localError, code: 'roles' } : error" title="Connection roles error" :retry-label="dirty ? 'Retry save' : ''" @retry="save" />

      <Card>
        <template #title>Default connection per role</template>
        <template #content>
          <div class="u-col u-gap-3">
            <Message severity="info" :closable="false">
              Choose the default connection for each capability. Normal chat preselects new chats and
              is the inheritance target when a chat clears its connection override (never a silent
              fallback); a missing default blocks with an inline warning. Party replies and party
              generation are one pair written together; universe reactions use the party generation
              role. Image, image text, and guided roles require an explicit connection when used.
            </Message>
            <Fieldset legend="Roles">
              <div class="u-col u-gap-3">
                <div v-for="role in CONNECTION_ROLE_DEFS" :key="role.value" class="u-col u-gap-1" style="max-width: 28rem">
                  <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                    <label :for="domIdFor(role.value)">{{ role.label }}</label>
                    <span v-if="role.needsImage" class="u-muted" style="font-size: 0.76rem">
                      (image-type connections only)
                    </span>
                  </div>
                  <Select
                    :input-id="domIdFor(role.value)"
                    :model-value="draft[role.value]"
                    :options="optionsFor(role.value)"
                    option-label="label"
                    option-value="value"
                    placeholder="Unset (no default)"
                    show-clear
                    style="width: 100%"
                    @update:model-value="(value: string | null | undefined) => { draft[role.value] = value ?? ''; }"
                  />
                  <small class="u-muted">{{ role.description }} - resolved: {{ resolvedName(role.value) }}</small>
                  <InlineMessage v-if="selectedFit(role.value) === 'incompatible'" severity="warn">
                    The selected connection type does not fit this role; the server may reject it.
                  </InlineMessage>
                  <InlineMessage v-else-if="selectedFit(role.value) === 'unknown'" severity="info">
                    Connection type is unknown; verify it supports this role.
                  </InlineMessage>
                </div>
              </div>
            </Fieldset>

            <InlineMessage
              v-for="issue in roleIssues"
              :key="issue.path + issue.message"
              severity="error"
              role="alert"
            >
              {{ issue.message }}
            </InlineMessage>

            <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
              <Button
                label="Save roles"
                size="small"
                :loading="saving"
                :disabled="!dirty || saving || roleIssues.length > 0"
                @click="save"
              />
              <Button
                label="Discard changes"
                size="small"
                severity="secondary"
                text
                :disabled="!dirty || saving"
                @click="Object.assign(draft, baseline)"
              />
              <span class="u-muted" style="font-size: 0.8rem">
                {{ roleIssues.length > 0 ? 'Fix pairing before saving' : dirty ? 'Unsaved changes' : 'Saved' }}
              </span>
            </div>
          </div>
        </template>
      </Card>

      <Card>
        <template #title>Quick assign (default-role stars)</template>
        <template #content>
          <div v-if="settings.connections.length === 0" class="u-muted">
            No connections yet. Create one on the Connections page first.
          </div>
          <ul v-else class="u-col u-gap-2" style="list-style: none; margin: 0; padding: 0">
            <li
              v-for="connection in settings.connections"
              :key="connection.id"
              class="u-flex u-gap-2 role-row"
              style="align-items: center; justify-content: space-between; flex-wrap: wrap"
            >
              <div class="u-flex u-gap-1" style="align-items: center; flex-wrap: wrap">
                <strong>{{ connection.name }}</strong>
                <Tag
                  v-for="label in assignedRoleLabels(connection.id)"
                  :key="label"
                  :value="label"
                  severity="warn"
                />
                <span v-if="assignedRoleLabels(connection.id).length === 0" class="u-muted" style="font-size: 0.78rem">
                  no default role
                </span>
              </div>
              <RoleStars :connection-id="connection.id" :connection-name="connection.name" compact />
            </li>
          </ul>
        </template>
      </Card>
    </template>
  </div>
</template>

<style scoped>
.role-row {
  padding: 0.35rem 0.5rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2));
  border-radius: 7px;
}
</style>
