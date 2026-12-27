<script setup lang="ts">
// The summary on top of a card or character editor: what goes along with every
// message, its share of the context, and what is only sent when it is chosen or
// triggered. In an editor each part opens the tab that holds it.
import { computed, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue';
import { useDebounceFn } from '@vueuse/core';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UButton from '@nuxt/ui/components/Button.vue';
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

const texts = computed(() => [
  ...new Set(
    [
      ...[...props.parts.always, ...props.parts.chosen].flatMap((part) => part.texts),
      ...props.parts.scenarios.map((scenario) => scenario.text),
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
  [() => JSON.stringify(props.parts), counter],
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

function label(part: SizePart): string {
  if (part.texts.length === 0 || pending.value || failed.value) return part.label;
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
        />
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
        />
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
      />
      <span v-if="shown.always.length === 0 && !largest" class="text-meta text-muted">Nothing yet</span>
    </div>
    <div v-if="shown.chosen.length > 0" class="flex min-w-0 flex-wrap items-center gap-1.5">
      <span class="text-meta text-muted">Only when chosen or triggered</span>
      <template v-if="props.reading">
        <UBadge
          v-for="part in shown.chosen"
          :key="part.key"
          :data-content-size-part="part.key"
          :label="label(part)"
          color="neutral"
          variant="subtle"
          class="max-w-full"
          :ui="{ label: 'whitespace-normal wrap-anywhere' }"
        />
      </template>
      <template v-else>
        <UButton
          v-for="part in shown.chosen"
          :key="part.key"
          :data-content-size-part="part.key"
          :label="label(part)"
          size="xs"
          color="neutral"
          variant="ghost"
          class="touch-target max-w-full text-left"
          :ui="{ label: 'whitespace-normal wrap-anywhere' }"
          @click="emit('open', part.tab)"
        />
      </template>
    </div>
  </section>
</template>
