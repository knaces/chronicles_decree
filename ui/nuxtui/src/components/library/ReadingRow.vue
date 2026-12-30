<script setup lang="ts">
// One text of the prompt to read, not to change: its name, what lets it in, its
// size, and the text itself when opened. A chat that may leave it out gets a
// switch beside it.
import UBadge from '@nuxt/ui/components/Badge.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import USwitch from '@nuxt/ui/components/Switch.vue';
import { entryLabelHelp } from '@/components/panels/lore-helpers';
import TokenCount from '@/components/tokens/TokenCount.vue';
import { icons } from '@/design/icons';

const props = withDefaults(
  defineProps<{
    name: string;
    text: string;
    labels?: string[];
    keywords?: string[];
    /** What else to say of it when opened. */
    facts?: { label: string; value: string }[];
    off?: boolean;
    switchable?: boolean;
    saving?: boolean;
    disabled?: boolean;
  }>(),
  { labels: () => [], keywords: () => [], facts: () => [], off: false, switchable: false, saving: false, disabled: false },
);
const emit = defineEmits<{ switch: [on: boolean] }>();
const open = defineModel<boolean>('open', { required: true });
</script>

<template>
  <div class="flex min-w-0 items-start gap-2 border-b border-default py-1">
    <UCollapsible v-model:open="open" class="min-w-0 flex-1">
      <button
        type="button"
        class="touch-target flex w-full min-w-0 cursor-pointer items-start gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
      >
        <UIcon
          :name="icons.chevronRight"
          class="mt-0.5 size-4 shrink-0 text-muted transition-transform"
          :class="open && 'rotate-90'"
          aria-hidden="true"
        />
        <span class="flex min-w-0 flex-1 flex-col gap-1">
          <span class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <span
              class="min-w-0 text-sm font-medium wrap-anywhere"
              :class="props.off ? 'text-muted' : 'text-highlighted'"
            >{{ props.name }}</span>
            <UBadge
              v-for="label in props.labels"
              :key="label"
              :label="label"
              :title="entryLabelHelp(label)"
              color="neutral"
              variant="subtle"
              size="sm"
            />
          </span>
          <span v-if="props.keywords.length > 0" class="text-xs wrap-anywhere text-muted">
            Keywords: {{ props.keywords.join(', ') }}
          </span>
        </span>
        <span class="flex shrink-0 items-center gap-1 text-meta text-muted">
          <TokenCount compact :text="props.text" />
          <template v-if="props.text.trim()">tokens</template>
        </span>
      </button>
      <template #content>
        <dl v-if="props.facts.length > 0" data-reading-facts class="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5 px-7.5 pb-2 text-meta">
          <template v-for="fact in props.facts" :key="fact.label">
            <dt class="text-muted">{{ fact.label }}</dt>
            <dd class="m-0 wrap-anywhere text-default">{{ fact.value }}</dd>
          </template>
        </dl>
        <p data-reading-text class="m-0 px-7.5 pb-2 text-sm whitespace-pre-wrap wrap-anywhere text-default">{{ props.text || 'This entry has no text.' }}</p>
        <div v-if="$slots.more" class="px-7.5 pb-2"><slot name="more" /></div>
      </template>
    </UCollapsible>
    <USwitch
      v-if="props.switchable"
      data-reading-switch
      size="sm"
      class="mt-2 me-1.5 shrink-0"
      :model-value="!props.off"
      :loading="props.saving"
      :disabled="props.disabled"
      :aria-label="`Use ${props.name} in this chat`"
      title="Use in this chat"
      @update:model-value="emit('switch', $event === true)"
    />
  </div>
</template>
