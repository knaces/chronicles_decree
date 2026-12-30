<script setup lang="ts">
// The one collapsible section of settings and long forms: a card, or with `row`
// an item of a long list. Closed it shows what its fields are set to (`summary`
// or what they report), a mark when something differs from the default, and it
// opens by itself on an error or when the browser's page search finds text in
// it. Short everyday sections start open; pass `closed` for advanced or rarely
// changed ones and for big list items. With `later` a closed one is built after the page shows (InTurn). `form` lays the body out as a grid, so
// as many settings sit on one row as fit. `fields` (the group's field count)
// sizes the card in a wrapping row of cards; without it the card takes the full
// width and only the height of its content, in a row as in a column. Attributes
// go to the card root. `help` explains the whole section beside its title.
import { computed, onMounted, useId, useTemplateRef, watch } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UCollapsible from '@nuxt/ui/components/Collapsible.vue';
import UIcon from '@nuxt/ui/components/Icon.vue';
import { icons } from '@/design/icons';
import FieldHelp from './FieldHelp.vue';
import InTurn from './InTurn.vue';
import { reveal, sectionOpened } from './reveal';
import { useSection, wantedSection } from './sections';

const props = withDefaults(
  defineProps<{
    title: string;
    /** Name the open state is remembered under; the title when absent. */
    name?: string;
    headingId?: string;
    help?: string;
    summary?: string;
    closed?: boolean;
    changed?: boolean;
    /** What the mark of a closed changed section says. */
    changedLabel?: string;
    row?: boolean;
    /** One of a long list: build the fields of a closed one after the page shows. */
    later?: boolean;
    form?: boolean;
    fields?: number;
    bodyClass?: string;
  }>(),
  { name: '', headingId: undefined, help: '', summary: '', changedLabel: 'Changed', fields: undefined, bodyClass: '' },
);
defineSlots<{ default?: () => unknown; leading?: () => unknown; actions?: () => unknown }>();

const contentId = useId();
const MOST_CELLS = 4;
const section = useSection({
  key: () => props.name || props.title,
  defaultOpen: () => !props.closed,
  forget: props.row,
});
const { open, error } = section;
defineExpose({ show: () => section.setOpen(true) });

const card = useTemplateRef<{ $el?: unknown }>('card');
onMounted(() =>
  watch(
    wantedSection,
    async (wanted) => {
      if (!wanted || (wanted !== props.name && wanted !== props.title)) return;
      wantedSection.value = '';
      section.setOpen(true);
      const root = card.value?.$el;
      if (!(root instanceof HTMLElement)) return;
      await sectionOpened(root);
      reveal(root);
    },
    { immediate: true },
  ),
);
const summary = computed(() => props.summary || section.summary.value);
const changed = computed(() => props.changed || section.changed.value);

// Room for up to four 14rem cells (plus gaps and padding) before wrapping.
// Only for cards in a row: in a column a flex basis is a height.
const flexStyle = computed(() => {
  if (props.fields === undefined) return undefined;
  const cells = Math.max(1, Math.min(props.fields, MOST_CELLS));
  return { flex: `${cells} 1 ${cells * 14 + (cells - 1) * 1.5 + 2}rem` };
});
const body = computed(() => {
  if (props.bodyClass) return props.bodyClass;
  return props.form
    ? '@container grid min-w-0 grid-cols-[repeat(auto-fill,minmax(min(100%,14rem),1fr))] items-start gap-x-6 gap-y-3 [&>:not([data-profile-field],[data-browser-voice],[data-role-default],[data-role-universe-reaction],[data-form-cell],.contents)]:col-span-full'
    : 'min-w-0';
});
</script>

<template>
  <UCard
    ref="card"
    as="section"
    class="w-full min-w-0 max-w-full shrink-0"
    :class="open ? '' : 'self-start divide-y-0'"
    :style="props.row ? undefined : flexStyle"
    :data-form-section="props.name || props.title"
    :data-open="open ? 'true' : 'false'"
    :ui="{ header: 'p-1 sm:px-1', body: 'p-0 sm:p-0' }"
  >
    <template #header>
      <div class="flex min-w-0 flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <slot name="leading" />
        <div class="flex min-w-0 flex-1 items-center gap-1" :class="$slots.actions && 'basis-40'">
          <component :is="props.row ? 'h4' : 'h3'" :id="props.headingId" class="m-0 flex min-w-0" :class="!props.help && 'flex-1'">
            <button
              type="button"
              class="touch-target flex min-w-0 flex-1 cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-left hover:bg-accented/75 focus-visible:outline-2 focus-visible:outline-primary"
              :aria-expanded="open"
              :aria-controls="contentId"
              data-section-toggle
              @click="section.setOpen(!open)"
            >
              <UIcon
                :name="icons.chevronRight"
                class="size-4 shrink-0 text-muted transition-transform"
                :class="open && 'rotate-90'"
                aria-hidden="true"
              />
              <span
                class="min-w-0 text-sm wrap-anywhere text-highlighted"
                :class="[props.row ? 'font-medium' : 'font-semibold', summary && !open && 'max-w-[60%] shrink-0']"
              >{{ props.title }}</span>
              <UBadge v-if="error" label="Check this" color="error" variant="subtle" size="sm" class="shrink-0" />
              <UBadge
                v-else-if="changed && !open"
                :label="props.changedLabel"
                color="primary"
                variant="subtle"
                size="sm"
                class="shrink-0"
                data-section-changed
              />
              <span
                v-if="!open && summary"
                class="min-w-0 flex-1 truncate text-meta font-normal text-muted"
                :title="summary"
                data-section-summary
              >{{ summary }}</span>
            </button>
          </component>
          <template v-if="props.help">
            <FieldHelp :text="props.help" :label="props.title" />
            <!-- The rest of the bar opens the section too, as without a help mark. -->
            <span class="min-h-8 flex-1 cursor-pointer" aria-hidden="true" @click="section.setOpen(!open)" />
          </template>
        </div>
        <div v-if="$slots.actions" class="ms-auto flex max-w-full min-w-0 flex-wrap items-center justify-end gap-1">
          <slot name="actions" />
        </div>
      </div>
    </template>
    <UCollapsible :open="open" :unmount-on-hide="false" @update:open="section.setOpen">
      <template #content>
        <div :id="contentId" :class="props.row ? 'p-3' : 'p-3 sm:p-4'">
          <div :class="body">
            <InTurn v-if="props.later" :now="open"><slot /></InTurn>
            <slot v-else />
          </div>
        </div>
      </template>
    </UCollapsible>
  </UCard>
</template>
