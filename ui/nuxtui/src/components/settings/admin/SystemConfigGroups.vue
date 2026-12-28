<script setup lang="ts">
// The settings of one server config page, a collapsible section per group.
import UInput from '@nuxt/ui/components/Input.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USelectMenu from '@nuxt/ui/components/SelectMenu.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import ConfigNumberField from '@/components/config-form/ConfigNumberField.vue';
import ConfigUnitField from '@/components/config-form/ConfigUnitField.vue';
import { unitText } from '@/shared/units';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import GroupedFields from '@/components/container/GroupedFields.vue';
import TagListInput from '@/components/library/editors/TagListInput.vue';
import { jsonEqual } from '@/stores/helpers';
import { systemSectionGroups } from './admin-system-catalog';
import type { SystemLeafDef, SystemSection, SystemSectionGroup } from './admin-system-catalog';
import { useSystemFieldBindings } from './use-system-config-form';
import type { SystemConfigFormController } from './use-system-config-form';

const props = defineProps<{ section: SystemSection; form: SystemConfigFormController }>();
const form = props.form;
const bindings = useSystemFieldBindings(form);
const groups = systemSectionGroups(props.section);

function valueText(def: SystemLeafDef): string {
  const value = form.leafValue(def.path);
  if (typeof value === 'boolean') return value ? 'on' : 'off';
  if (Array.isArray(value)) return `${value.length} set`;
  if (def.unit && typeof value === 'number') return unitText(def.unit, value);
  const option = def.options?.find((entry) => entry.value === value);
  return option?.label ?? String(value ?? '');
}
function summary(group: SystemSectionGroup): string {
  return group.leaves
    .map((def) => ({ label: def.label, value: valueText(def) }))
    .filter(({ value }) => value)
    .map(({ label, value }) => `${label}: ${value}`)
    .join(', ');
}
function changed(group: SystemSectionGroup): boolean {
  return group.leaves.some((def) => !jsonEqual(form.leafValue(def.path), def.defaultValue));
}
</script>

<template>
  <div class="flex min-w-0 flex-wrap items-stretch gap-4">
    <FormSection
      v-for="group in groups"
      :key="group.id"
      :title="group.label"
      :name="group.id"
      :summary="summary(group)"
      :changed="changed(group)"
      :closed="group.closed"
      :fields="group.leaves.length"
      form
      :data-system-group="group.id"
    >
      <GroupedFields v-slot="{ field: def }" :fields="group.leaves" :wide="(def) => def.type === 'string-array' && !def.itemOptions">
        <div
          data-form-cell
          :data-system-field="def.path"
          class="min-w-0"
        >
          <FormField
            :label="def.label"
            :group-label="def.groupLabel"
            :name="def.path"
            :help="def.help"
            :error="form.fieldError(def.path) || undefined"
            class="min-w-0"
          >
            <USelect
              v-if="def.options"
              :data-system-input="def.path"
              :model-value="bindings.selectValue(def)"
              :items="bindings.optionItems(def)"
              :disabled="form.saving"
              class="w-full"
              @update:model-value="(value) => bindings.onSelect(def, value)"
            />
            <div
              v-else-if="def.type === 'boolean'"
              class="flex min-h-9 items-center gap-2"
            >
              <USwitch
                :data-system-input="def.path"
                :model-value="bindings.booleanValue(def)"
                :aria-label="def.label"
                :disabled="form.saving"
                @update:model-value="(value) => bindings.onBoolean(def, value)"
              />
              <span class="text-xs text-muted">
                {{ bindings.booleanValue(def) ? 'Enabled' : 'Disabled' }}
              </span>
            </div>
            <ConfigUnitField
              v-else-if="def.unit"
              :data-system-input="def.path"
              :model-value="bindings.numberValue(def)"
              :kind="def.unit"
              :label="def.label"
              :min="def.min"
              :max="def.max"
              :disabled="form.saving"
              :sync-token="form.syncToken"
              @update:model-value="(value) => bindings.onNumber(def, value)"
              @update:invalid="(message) => bindings.onNumberInvalid(def, message)"
            />
            <ConfigNumberField
              v-else-if="def.type === 'integer' || def.type === 'number'"
              :data-system-input="def.path"
              :model-value="bindings.numberValue(def)"
              :label="def.label"
              :integer="def.type === 'integer'"
              :min="def.min"
              :max="def.max"
              :disabled="form.saving"
              :sync-token="form.syncToken"
              @update:model-value="(value) => bindings.onNumber(def, value)"
              @update:invalid="(message) => bindings.onNumberInvalid(def, message)"
            />
            <USelectMenu
              v-else-if="def.itemOptions"
              :data-system-input="def.path"
              :model-value="bindings.stringListValue(def)"
              :items="bindings.optionItems(def)"
              multiple
              value-key="value"
              label-key="label"
              clear
              placeholder="No allowed profiles"
              :disabled="form.saving"
              class="w-full"
              @update:model-value="(value) => bindings.onStringList(def, value)"
            />
            <TagListInput
              v-else-if="def.type === 'string-array'"
              :data-system-input="def.path"
              :model-value="bindings.stringListValue(def)"
              :aria-label="def.label"
              :exact="!def.trimItems"
              :placeholder="def.placeholder"
              :disabled="form.saving"
              @update:model-value="(value) => bindings.onStringList(def, value)"
            />
            <UInput
              v-else
              :data-system-input="def.path"
              :model-value="bindings.textValue(def)"
              :disabled="form.saving"
              class="w-full"
              @update:model-value="(value) => bindings.onText(def, value)"
            />
            <template v-if="form.fieldError(def.path)" #error>
              <span :data-system-field-error="def.path" role="alert">
                {{ form.fieldError(def.path) }}
              </span>
            </template>
          </FormField>
        </div>
      </GroupedFields>
    </FormSection>
  </div>
</template>
