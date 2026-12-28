<script setup lang="ts">
// What the card says about itself: its creator's notes and its metadata. A
// chat sends none of it to the AI, so it shows no tokens. Empty fields are left out.
import { computed, ref, watch } from 'vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { sourceText } from '@/components/library/editors/source-text';
import type { Card, EntitySource } from '@/contracts/wire.generated';
import { icons } from '@/design/icons';
import { useLibraryStore } from '@/stores';

const props = defineProps<{ card: Card }>();

const library = useLibraryStore();
const open = ref(false);
const source = ref<EntitySource | null>(null);
watch(open, async (now) => {
  if (!now || source.value) return;
  try {
    source.value = await library.loadSource('universe', props.card.id);
  } catch {
    // Offline: the rest is shown without it.
  }
});

const note = computed(() => props.card.data?.note?.trim() ?? '');
const facts = computed(() => {
  const { created_by, version, created_date, tags } = props.card;
  const from = source.value;
  return [
    { label: 'Created by', text: created_by },
    { label: 'Version', text: version },
    { label: 'Created', text: created_date },
    { label: 'Tags', text: (tags ?? []).join(', ') },
    { label: 'Source', text: from ? `${sourceText(from)}${from.origin === 'link' ? ` ${from.name}` : ''}` : '' },
  ].filter(({ text }) => text?.trim());
});
</script>

<template>
  <UCollapsible v-model:open="open" :unmount-on-hide="false" data-card-about class="min-w-0">
    <button
      type="button"
      class="touch-target flex w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-1.5 py-1.5 text-left text-sm font-medium text-highlighted hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
    >
      <UIcon :name="icons.chevronRight" class="size-4 shrink-0 text-muted transition-transform" :class="open && 'rotate-90'" aria-hidden="true" />
      About this card
    </button>
    <template #content>
      <div class="flex min-w-0 flex-col gap-2 px-7.5 pb-2 text-sm">
        <div v-if="note" data-card-note class="min-w-0">
          <h3 class="m-0 text-xs font-medium text-muted">Creator's notes</h3>
          <p class="m-0 whitespace-pre-wrap wrap-anywhere text-default">{{ note }}</p>
        </div>
        <dl class="m-0 flex min-w-0 flex-col gap-1">
          <div v-for="fact in facts" :key="fact.label" class="flex min-w-0 gap-2">
            <dt class="shrink-0 text-muted">{{ fact.label }}</dt>
            <dd class="m-0 min-w-0 wrap-anywhere text-default">{{ fact.text }}</dd>
          </div>
        </dl>
      </div>
    </template>
  </UCollapsible>
</template>
