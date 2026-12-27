<script lang="ts">
// Draws the layout a card brings for one stored entry: a small tree of tags
// and text that the server read and filled in. Only the tags and class words
// below exist, each drawn with the app's own look. Text goes in as text, so
// markup in a stored value is only ever read.
import { defineComponent, h } from 'vue';
import type { PropType, VNodeChild } from 'vue';
import UBadge from '@nuxt/ui/components/Badge.vue';
import UProgress from '@nuxt/ui/components/Progress.vue';
import USeparator from '@nuxt/ui/components/Separator.vue';
import StatePictures from '@/components/panels/StatePictures.vue';
import StateValue from '@/components/panels/StateValue.vue';
import { layoutField } from '@/components/context/state-view';
import type { StateEntry, StateField, StateLayoutNode } from '@/components/context/state-view';

type Tone = 'success' | 'warning' | 'error' | 'primary';
const TONES: Record<string, Tone> = { good: 'success', warn: 'warning', bad: 'error', accent: 'primary' };

const CLASSES: Record<string, string> = {
  row: 'flex min-w-0 flex-wrap items-center justify-between gap-x-3 gap-y-1 *:my-0',
  columns: 'grid min-w-0 grid-cols-[repeat(auto-fit,minmax(min(100%,7rem),1fr))] gap-x-4 gap-y-2 *:my-0',
  box: 'rounded-md bg-muted px-3 py-2',
  right: 'text-right',
  center: 'text-center',
  big: 'text-heading-sm font-semibold text-highlighted',
  muted: 'text-muted',
  good: 'text-success',
  warn: 'text-warning',
  bad: 'text-error',
  accent: 'text-primary',
};

const EDGES = '[&>*:first-child]:mt-0 [&>*:last-child]:mb-0';
const HEADING = 'text-control font-semibold text-highlighted';
const TAGS: Record<string, string> = {
  div: `my-2 min-w-0 ${EDGES}`,
  p: 'my-1.5 min-w-0',
  span: 'min-w-0',
  b: 'font-semibold',
  strong: 'font-semibold',
  i: 'italic',
  em: 'italic',
  small: 'text-meta text-muted',
  h3: `my-2 ${HEADING}`,
  h4: 'mt-3 mb-1 text-meta font-medium text-muted',
  ul: 'my-1.5 list-disc pl-5',
  ol: 'my-1.5 list-decimal pl-5',
  li: 'my-0.5',
  table: 'my-2 w-full border-collapse',
  tr: 'border-b border-default last:border-b-0',
  th: 'py-1 pr-3 text-left align-baseline text-meta font-medium text-muted last:pr-0',
  td: 'py-1 pr-3 align-baseline last:pr-0',
  br: '',
};

export default defineComponent({
  name: 'StateLayout',
  props: {
    nodes: { type: Array as PropType<StateLayoutNode[]>, required: true },
    entry: { type: Object as PropType<StateEntry>, required: true },
    disabled: { type: Boolean, default: false },
  },
  emits: { save: (_field: StateField, _value: unknown) => true },
  setup(props, { emit }) {
    function text(node: StateLayoutNode, key: number, inBadge: boolean): VNodeChild {
      const field = node.field ? layoutField(props.entry, node.field) : null;
      if (!field) return node.text ?? '';
      // The value's own side padding would read as a second space here.
      return h(
        'span',
        {
          key,
          // The room to press a value would make its badge taller.
          class: ['-mx-1 inline-flex max-w-[calc(100%+0.5rem)] align-baseline has-[input]:mx-0', inBadge && !props.disabled && '-my-1.5 max-md:-my-4 pointer-coarse:-my-4'],
          'data-state-field': field.key,
        },
        h(StateValue, { field, disabled: props.disabled, onSave: (value: unknown) => emit('save', field, value) }),
      );
    }
    function draw(node: StateLayoutNode, key: number, inBadge = false): VNodeChild {
      const tag = node.tag;
      if (!tag) return text(node, key, inBadge);
      const words = node.class ?? [];
      const tone = words.map((word) => TONES[word]).find(Boolean);
      const look = words.flatMap((word) => CLASSES[word] ?? []);
      if (tag === 'img') {
        const items = [{ name: node.text ?? '', picture: node.picture ?? null }];
        return h(StatePictures, { key, items, size: words.includes('big') ? 'large' : 'small', class: words.includes('big') ? 'my-2 flex' : 'mr-2 inline-block w-24 max-w-full align-middle last:mr-0' });
      }
      if (tag === 'progress' || tag === 'meter') {
        const max = node.max ?? 1;
        if (!(max > 0)) return null;
        const value = Math.min(Math.max(node.value ?? 0, 0), max);
        return h(UProgress, {
          key, modelValue: value, max, size: 'sm', color: tone ?? 'primary', class: 'my-1.5', 'aria-label': `${value} of ${max}`,
        });
      }
      if (tag === 'hr') return h(USeparator, { key, class: 'my-3' });
      const children = (node.children ?? []).map((child, i) => draw(child, i, inBadge || tag === 'mark'));
      if (tag === 'mark') {
        return h(
          UBadge,
          { key, color: tone ?? 'neutral', variant: 'subtle', size: 'sm', class: 'max-w-full whitespace-normal break-words' },
          () => children,
        );
      }
      const base = TAGS[tag];
      return base === undefined ? children : h(tag, { key, class: [base, ...look] }, children);
    }
    return () =>
      h('div', { class: `min-w-0 break-words text-compact text-default ${EDGES}`, 'data-state-layout': '' }, props.nodes.map((node, i) => draw(node, i)));
  },
});
</script>
