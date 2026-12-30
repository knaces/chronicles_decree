<script setup lang="ts">
// Which installed interfaces accounts can choose and which one shows the login
// page and starts new accounts. Part of the system settings form, but filled
// from the folders on the server, so it draws its own fields. Someone alone on
// the server has the one choice in Settings > Appearance instead.
import { computed, onMounted } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import { useInstalledUisStore } from '@/stores';
import { interfaceItems, interfaceLabel, interfaceProblem } from '../interfaces';
import type { SystemConfigFormController } from './use-system-config-form';

const START = 'ui.start';
const HIDDEN = 'ui.hidden';

const props = defineProps<{ form: SystemConfigFormController }>();
const installed = useInstalledUisStore();

const all = computed(() => installed.state?.uis ?? []);
const shown = computed(() => all.value.length > 1 && installed.state?.only_account === false);
const hidden = computed(() => (props.form.leafValue(HIDDEN) as string[] | undefined) ?? []);
const shipped = computed(() => all.value.find((ui) => ui.shipped)?.id ?? '');
const startFixed = computed(() => installed.state?.start_fixed === true);
/** The one in the form; a start option of the server wins over it. */
const start = computed(() =>
  startFixed.value ? installed.state!.start : String(props.form.leafValue(START) || shipped.value),
);
const startItems = computed(() => {
  const items = interfaceItems(all.value.filter((ui) => ui.problem === '' && !hidden.value.includes(ui.id)));
  return items.some(({ value }) => value === start.value)
    ? items
    : [...items, { label: `${start.value} (not usable, so ${shipped.value} is used)`, value: start.value }];
});

const available = (id: string): boolean => !hidden.value.includes(id);
function setAvailable(id: string, on: boolean): void {
  const others = hidden.value.filter((entry) => entry !== id);
  props.form.setField(HIDDEN, on ? others : [...others, id]);
}

onMounted(() => void installed.load(true));
</script>

<template>
  <FormSection
    v-if="shown"
    title="Interfaces (UI)"
    name="interfaces"
    help="Each folder in &quot;themes&quot; beside the server is an interface. A new one is available at once."
    :summary="`New accounts start with ${start}`"
    data-admin-interfaces
  >
    <div class="flex flex-col gap-4">
      <FormField
        label="Login page and new accounts"
        :name="START"
        class="max-w-md"
        help="Shows the login page. A new account begins with it and can then choose its own in Settings > Appearance."
        :note="startFixed ? 'Set by a start option of the server (-default-theme or CHRONICLES_DEFAULT_THEME), so it cannot be changed here.' : undefined"
        :error="props.form.fieldError(START) || undefined"
      >
        <USelect
          :items="startItems"
          :model-value="start"
          :disabled="props.form.saving || startFixed"
          class="w-full"
          data-interface-start
          @update:model-value="(id) => props.form.setField(START, String(id))"
        />
      </FormField>
      <ul class="m-0 flex list-none flex-col gap-2 p-0" aria-label="Interfaces accounts can choose">
        <li v-for="ui in all" :key="ui.id" class="flex min-w-0 flex-col gap-2" :data-interface="ui.id">
          <USwitch
            v-if="ui.problem === ''"
            :model-value="ui.shipped || available(ui.id)"
            :disabled="props.form.saving || ui.shipped || ui.id === start"
            :label="interfaceLabel(ui)"
            :description="
              ui.shipped
                ? 'Always available, also as the way out of one that does not work'
                : ui.id === start
                  ? 'Available, since new accounts start with it'
                  : available(ui.id)
                    ? 'Accounts can choose it'
                    : 'Not offered; who had chosen it gets the one that comes with the app'
            "
            @update:model-value="(on) => setAvailable(ui.id, on === true)"
          />
          <UAlert
            v-else
            color="warning"
            variant="subtle"
            :title="`&quot;${ui.id}&quot; cannot be used`"
            :description="interfaceProblem(ui)"
          />
        </li>
      </ul>
    </div>
  </FormSection>
</template>
