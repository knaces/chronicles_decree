<script setup lang="ts">
// Which installed interface this account opens. Shown only when there is more
// than one, or a broken one an administrator should know about. With one account
// the choice also decides the login page and the bare address of the server.
import { computed, onMounted, ref } from 'vue';
import UAlert from '@nuxt/ui/components/Alert.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import FormField from '@/components/container/FormField.vue';
import FormSection from '@/components/container/FormSection.vue';
import { useOutcomeToasts } from '@/composables/use-outcome-toasts';
import { UI_ID } from '@/shared/ui-id';
import { useInstalledUisStore } from '@/stores';
import { interfaceItems, interfaceProblem } from './interfaces';

const uis = useInstalledUisStore();
const saving = ref(false);
const failed = ref('');
useOutcomeToasts({ failed: () => failed.value });

const state = computed(() => uis.state);
const broken = computed(() => (state.value?.uis ?? []).filter((ui) => ui.problem !== ''));
const shown = computed(() => uis.usable.length > 1 || broken.value.length > 0);
const items = computed(() => interfaceItems(uis.usable));
const shipped = computed(() => state.value?.uis.find((ui) => ui.shipped)?.id);
const elsewhere = computed(() => (state.value && state.value.landing !== UI_ID ? state.value.landing : null));

async function choose(id: unknown): Promise<void> {
  if (typeof id !== 'string' || saving.value || id === state.value?.chosen) return;
  saving.value = true;
  failed.value = '';
  const result = await uis.choose(id);
  if (!result.ok) failed.value = result.error.message;
  saving.value = false;
}

onMounted(() => void uis.load(true));
</script>

<template>
  <FormSection v-if="state && shown" title="Interface (UI)" data-interface-choice>
    <div class="flex flex-col gap-3">
      <FormField
        v-if="uis.usable.length > 1"
        label="Opens after login"
        name="interface"
        class="max-w-md"
        :help="
          state.only_account
            ? 'Used whenever you open the address of the server, also for the login page.'
            : 'Used for your account whenever you open the address of the server and log in.'
        "
        :note="shipped ? `If one ever does not work, open /${shipped}/ at the address of the server: that is always the one that comes with the app.` : undefined"
      >
        <div class="flex flex-wrap items-center gap-2">
          <USelect
            :items="items"
            :model-value="state.landing"
            :disabled="saving"
            aria-label="Interface that opens after login"
            class="min-w-0 flex-1 basis-48"
            data-interface-select
            @update:model-value="choose"
          />
          <!-- A real link: another interface is another page load. -->
          <UButton
            v-if="elsewhere"
            :href="`/${elsewhere}/`"
            external
            label="Open it now"
            color="neutral"
            variant="outline"
            size="sm"
            class="touch-target"
            data-interface-open
          />
        </div>
      </FormField>
      <UAlert
        v-for="ui in broken"
        :key="ui.id"
        color="warning"
        variant="subtle"
        :title="`&quot;${ui.id}&quot; cannot be used`"
        :description="interfaceProblem(ui)"
        data-interface-problem
      />
    </div>
  </FormSection>
</template>
