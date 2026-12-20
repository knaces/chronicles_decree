<script setup lang="ts">
// One editable connection-role default picker (normal chat, party response/
// generation pair, image, image text, guided): options filtered by
// roleConnectionOptions with the inherited sentinel, effective/source
// resolution from the draft-over-effective overlay, warnings for missing or
// incompatible connections, and clear-to-inherit that removes the stored leaf
// (both pair leaves for the party pair). Never writes directly; edits go to
// the form draft.
import { computed } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import ConfigField from '@/components/config-form/ConfigField.vue';
import { PARTY_PAIR_PATHS, ROLE_INHERIT_VALUE, roleSourceLabel } from '@/composables/profile-form-helpers';
import type { ProfileConfigFormController } from '@/composables/use-profile-config-form';
import { PARTY_ROLE_PAIR_MESSAGE } from '@/stores';
import type { RoleDefaultDef } from '@/stores';

const props = defineProps<{
  form: ProfileConfigFormController;
  def: RoleDefaultDef;
}>();

const resolution = computed(() => props.form.resolveRole(props.def.kind));

const storedId = computed(() => {
  const leaf = props.form.leafValue(props.def.key);
  return typeof leaf === 'string' ? leaf.trim() : '';
});

const selectValue = computed(() =>
  storedId.value.length > 0 ? storedId.value : ROLE_INHERIT_VALUE,
);

const options = computed<Array<{ label: string; value: string }>>(() => {
  const items: Array<{ label: string; value: string }> = [
    { label: 'Inherit', value: ROLE_INHERIT_VALUE },
  ];
  const seen = new Set(items.map((item) => item.value));
  const assigned = storedId.value.length > 0 ? storedId.value : resolution.value.value;
  for (const option of props.form.roleOptions(props.def.kind, assigned)) {
    if (seen.has(option.value)) continue;
    seen.add(option.value);
    items.push({ label: option.label, value: option.value });
  }
  const current = resolution.value.value.trim();
  if (current.length > 0 && !seen.has(current)) {
    items.push({ label: `Unavailable connection "${current}"`, value: current });
  }
  return items;
});

const sourceLabel = computed(() => roleSourceLabel(resolution.value.source));

const error = computed(() => {
  if (props.def.pairGroup === 'party') {
    const pairIssue = props.form.validationIssues.find(
      (issue) => issue.message === PARTY_ROLE_PAIR_MESSAGE,
    );
    if (pairIssue) return pairIssue.message;
  }
  return props.form.fieldError(props.def.key);
});

function clearValue(): void {
  if (props.def.pairGroup === 'party') {
    props.form.clearFields(PARTY_PAIR_PATHS);
    return;
  }
  props.form.resetField(props.def.key);
}

function onSelect(value: unknown): void {
  if (typeof value !== 'string') return;
  const selected = value.trim();
  if (selected.length === 0 || selected === ROLE_INHERIT_VALUE) {
    clearValue();
    return;
  }
  props.form.setField(props.def.key, selected);
}
</script>

<template>
  <div :data-role-default="props.def.kind" class="flex min-w-0 flex-col">
    <ConfigField
      :form="props.form"
      :path="props.def.key"
      :label="props.def.label"
      :help="props.def.description"
      :error="error"
      :effective-summary="resolution.effectiveLabel"
      @reset="clearValue"
    >
      <div class="flex min-w-0 flex-col gap-1.5">
        <USelect
          :data-profile-input="props.def.key"
          :model-value="selectValue"
          :items="options"
          placeholder="Inherit"
          :disabled="props.form.saving"
          class="w-full"
          @update:model-value="onSelect"
        />
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span data-role-effective class="text-toned">
            Effective: {{ resolution.effectiveLabel }}
          </span>
          <span data-role-source class="text-muted">
            Source: {{ sourceLabel }}
          </span>
        </div>
        <UAlert
          v-if="resolution.warning"
          data-role-warning
          color="warning"
          variant="subtle"
          :title="resolution.warning"
          role="status"
        />
      </div>
    </ConfigField>
  </div>
</template>
