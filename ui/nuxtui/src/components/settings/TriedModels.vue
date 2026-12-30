<script setup lang="ts">
// Models the project tried for a job, to read only: the list comes from the
// project's online file and nothing here picks one. Shows nothing without it.
import { computed, onMounted, ref } from 'vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import ULink from '@nuxt/ui/components/Link.vue';
import { icons } from '@/design/icons';
import type { TriedModel } from '@/contracts/wire.generated';
import { useSettingsStore } from '@/stores';

const props = defineProps<{ job: 'reword' | 'summary' | 'music' }>();

const settings = useSettingsStore();
const all = ref<TriedModel[]>([]);
const open = ref(false);
const models = computed(() => all.value.filter((model) => model.for.includes(props.job)));

onMounted(async () => {
  const result = await settings.listTriedModels();
  if (result.ok) all.value = result.value;
});
</script>

<template>
  <UCollapsible v-if="models.length > 0" v-model:open="open" data-tried-models class="min-w-0 text-xs">
    <button
      type="button"
      class="touch-target flex cursor-pointer items-center gap-1 text-muted hover:text-default focus-visible:outline-2 focus-visible:outline-primary"
    >
      <UIcon
        :name="icons.chevronRight"
        class="size-3.5 shrink-0 transition-transform"
        :class="open && 'rotate-90'"
        aria-hidden="true"
      />
      Models tried for this
    </button>
    <template #content>
      <ul class="m-0 flex list-none flex-col gap-2 p-0 pt-1 pl-4.5 text-muted">
        <li v-for="model in models" :key="model.name" class="wrap-anywhere">
          <ULink v-if="model.link" :to="model.link" target="_blank" external class="font-medium text-primary">{{ model.name }}</ULink>
          <span v-else class="font-medium text-default">{{ model.name }}</span>,
          {{ model.where === 'local' ? 'on your own computer' : 'from a provider' }}<template v-if="model.size">: {{ model.size }}</template>.
          {{ model.note }}
        </li>
        <li>{{ job === 'music' ? 'A few tracks' : 'A few short passages' }} each, so only a hint. The list is updated now and then.</li>
      </ul>
    </template>
  </UCollapsible>
</template>
