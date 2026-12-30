<script setup lang="ts">
// The summary on top of a card or character editor: what goes along with every
// message and its share of the context; what is only sent when it is chosen or
// triggered has a list of its own. In an editor each part opens the tab that holds it.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
import UProgressGroup from '@nuxt/ui/components/ProgressGroup.vue';
import { PROMPT_PARTS } from '@/components/context/context-parts';
import OptionalContentDialog from './OptionalContentDialog.vue';
import { icons } from '@/design/icons';
import FieldHelp from '@/components/container/FieldHelp.vue';
import { aboutTokens } from '@/components/panels/lore-helpers';
import { CHAT_CONNECTION_ROLE, useSettingsStore, useTokenCountsStore } from '@/stores';
import type { ContentSizeParts, SizePart } from './content-size';

const props = defineProps<{
  parts: ContentSizeParts;
  /** Completes "About 900 tokens go along ...". */
  when: string;
  help: string;
  /** Where nothing can be edited: the parts are plain labels. */
  reading?: boolean;
}>();
const emit = defineEmits<{ open: [tab: string] }>();

const settings = useSettingsStore();
const counts = useTokenCountsStore();
const connection = computed(() =>
  settings.connectionById(settings.chatConnectionFor(CHAT_CONNECTION_ROLE)),
);
/** Another model or tokenizer counts anew. */
const counter = computed(() =>
  [connection.value?.id, connection.value?.model, connection.value?.tokenizer].join('|'),
);

const listOpen = ref(false);
const optionalCount = computed(() => props.parts.optional.reduce((sum, group) => sum + group.items.length, 0));
function openTab(tab: string): void {
  listOpen.value = false;
  emit('open', tab);
}

const texts = computed(() => [
  ...new Set(
    [
      ...props.parts.always.flatMap((part) => part.texts),
      ...props.parts.scenarios.map((scenario) => scenario.text),
      // Counted only once somebody looks: a card can hold hundreds.
      ...(listOpen.value ? props.parts.optional.flatMap((group) => group.items.map((item) => item.text)) : []),
    ].filter((text) => text.trim()),
  ),
]);

/** Tokens of each text; typing in one field counts only that one again. */
const known = ref(new Map<string, number>());
/** The parts as last counted, so numbers and names change together. */
const shown = shallowRef(props.parts);
const failed = ref(false);
let sequence = 0;

const count = useDebounceFn(async (seq: number) => {
  if (seq !== sequence) return;
  const before = known.value;
  const wanted = texts.value;
  const parts = props.parts;
  try {
    const now = await Promise.all(
      wanted.map(async (text): Promise<[string, number]> => [
        text,
        before.get(text) ?? (await counts.count(text, connection.value?.id ?? null)).count,
      ]),
    );
    if (seq !== sequence) return;
    known.value = new Map(now);
    shown.value = parts;
    failed.value = false;
  } catch {
    if (seq !== sequence) return;
    shown.value = parts;
    failed.value = true;
  }
}, 400);

watch(
  [() => JSON.stringify(props.parts), counter, listOpen],
  ([, tokenizer], [, before]) => {
    if (tokenizer !== before) known.value = new Map();
    sequence += 1;
    void count(sequence);
  },
  { immediate: true },
);
onMounted(() => void settings.init());
onBeforeUnmount(() => {
  sequence += 1;
});

function tokensOf(list: readonly string[]): number {
  return list.reduce((sum, text) => sum + (known.value.get(text) ?? 0), 0);
}
const pending = computed(() => texts.value.length > 0 && known.value.size === 0);

const largest = computed(() => {
  const sized = shown.value.scenarios
    .map((scenario) => ({ ...scenario, tokens: tokensOf([scenario.text]) }))
    .sort((a, b) => b.tokens - a.tokens);
  return sized[0] && sized[0].tokens > 0 ? sized[0] : null;
});
const total = computed(
  () =>
    shown.value.always.reduce((sum, part) => sum + tokensOf(part.texts), 0) +
    (largest.value?.tokens ?? 0),
);
const headline = computed(() => {
  if (failed.value) return 'Token count unavailable';
  if (pending.value) return 'Counting tokens...';
  const text = `${aboutTokens(total.value)} tokens go along ${props.when}`;
  return text.charAt(0).toUpperCase() + text.slice(1);
});
const share = computed(() => {
  const size = connection.value?.context_size;
  if (!size || pending.value || failed.value) return '';
  const percent = (total.value / size) * 100;
  const shown = percent > 0 && percent < 1 ? 'less than 1' : String(Math.round(percent));
  return `${shown}% of the context of ${connection.value!.name}`;
});

/**
 * The colors of the context bar of a chat: lore is lore, and all else here is
 * its one part "Instructions and cards", told apart by shade.
 */
const shade = (percent: number): string =>
  `color-mix(in oklab, ${PROMPT_PARTS.instructions.color}, var(--ui-text-highlighted) ${percent}%)`;
const COLORS: Record<string, string> = {
  'lore-always': PROMPT_PARTS.lore.color,
  'entries-always': PROMPT_PARTS.lore.color,
  post: shade(30),
  scenario: shade(60),
  description: shade(60),
};
const colorOf = (key: string): string => COLORS[key] ?? PROMPT_PARTS.instructions.color;

/** One part alone would be a bar of one color, which says nothing. */
const bar = computed(() => {
  if (pending.value || failed.value) return [];
  const sized = shown.value.always.map((part) => ({ key: part.key, value: tokensOf(part.texts) }));
  if (largest.value) sized.push({ key: 'scenario', value: largest.value.tokens });
  const items = sized
    .filter((item) => item.value > 0)
    .map((item) => ({ ...item, color: colorOf(item.key), ui: { segment: 'min-w-1.5' } }));
  return items.length > 1 ? items : [];
});

function label(part: SizePart): string {
  if (pending.value || failed.value) return part.label;
  return `${part.label}: ${aboutTokens(tokensOf(part.texts))}`;
}
</script>

<template>
  <section
    data-content-size
    aria-label="Size"
    class="flex min-w-0 flex-col gap-2 rounded-md border border-default bg-elevated/50 p-3"
  >
    <div class="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
      <p data-content-size-total class="m-0 text-sm font-medium text-highlighted" role="status">
        {{ headline }}
      </p>
      <span v-if="share" data-content-size-share class="text-meta text-muted">{{ share }}</span>
      <FieldHelp label="Size" :text="help" />
    </div>
    <!-- The buttons below say the same in words and numbers. -->
    <UProgressGroup
      v-if="bar.length > 0"
      data-content-size-bar
      aria-hidden="true"
      :items="bar"
      :max="total"
      size="md"
      :ui="{ base: 'gap-px', list: 'hidden' }"
    />
    <div class="flex min-w-0 flex-wrap items-center gap-1.5">
      <span class="text-meta text-muted">Always sent</span>
      <template v-if="props.reading">
        <UBadge
          v-for="part in shown.always"
          :key="part.key"
          :data-content-size-part="part.key"
          :label="label(part)"
          color="neutral"
          variant="subtle"
          class="max-w-full"
          :ui="{ label: 'whitespace-normal wrap-anywhere' }"
        >
          <template v-if="bar.length > 0" #leading>
            <span class="size-2.5 shrink-0 rounded-sm" :style="{ backgroundColor: colorOf(part.key) }" />
          </template>
        </UBadge>
      </template>
      <template v-else>
        <UButton
          v-for="part in shown.always"
          :key="part.key"
          :data-content-size-part="part.key"
          :label="label(part)"
          size="xs"
          color="neutral"
          variant="outline"
          class="touch-target max-w-full text-left"
          :ui="{ label: 'whitespace-normal wrap-anywhere' }"
          @click="emit('open', part.tab)"
        >
          <template v-if="bar.length > 0" #leading>
            <span class="size-2.5 shrink-0 rounded-sm" :style="{ backgroundColor: colorOf(part.key) }" />
          </template>
        </UButton>
      </template>
      <UButton
        v-if="largest"
        data-content-size-part="scenario"
        :label="`${shown.scenarios.length > 1 ? 'Largest scenario' : 'Scenario'}: ${aboutTokens(largest.tokens)}`"
        :title="largest.name"
        size="xs"
        color="neutral"
        variant="outline"
        class="touch-target"
        @click="emit('open', 'scenarios')"
      >
        <template v-if="bar.length > 0" #leading>
          <span class="size-2.5 shrink-0 rounded-sm" :style="{ backgroundColor: colorOf('scenario') }" />
        </template>
      </UButton>
      <span v-if="shown.always.length === 0 && !largest" class="text-meta text-muted">Nothing yet</span>
    </div>
    <UButton
      v-if="optionalCount > 0"
      data-content-size-optional
      :label="`Optional / triggered (${optionalCount})`"
      :icon="icons.list"
      size="xs"
      color="neutral"
      variant="soft"
      aria-haspopup="dialog"
      class="touch-target self-start"
      @click="listOpen = true"
    />
    <OptionalContentDialog
      v-if="listOpen"
      :groups="shown.optional"
      :free="shown.free"
      :tokens="known"
      :failed="failed"
      :reading="props.reading"
      @close="listOpen = false"
      @open="openTab"
    />
  </section>
</template>
