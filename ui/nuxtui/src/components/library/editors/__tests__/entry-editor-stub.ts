// Controllable test stub for the frozen EntryEditor: exposes the received
// value key/spec and variant, and lets tests edit the description then emit
// save (`{key, spec}`) or cancel.
import { defineComponent, h, ref, watch } from 'vue';

export const EntryEditorStub = defineComponent({
  name: 'EntryEditorStub',
  props: {
    value: { type: Object, required: true },
    variant: { type: String, default: '' },
    readonly: { type: Boolean, default: false },
  },
  emits: ['save', 'cancel'],
  setup(props, { emit }) {
    const key = ref(String((props.value as { key?: string }).key ?? ''));
    const spec = ref<Record<string, unknown>>({
      ...((props.value as { spec?: Record<string, unknown> }).spec ?? {}),
    });
    watch(
      () => props.value,
      (value) => {
        const next = value as { key?: string; spec?: Record<string, unknown> };
        key.value = String(next.key ?? '');
        spec.value = { ...(next.spec ?? {}) };
      },
      { deep: true },
    );
    const editDescription = () => {
      spec.value = {
        ...spec.value,
        description: `${String(spec.value.description ?? '')}!`,
      };
    };
    return () =>
      h(
        'div',
        {
          'data-entry-editor-stub': '',
          'data-stub-key': key.value,
          'data-stub-variant': props.variant,
          'data-stub-description': String(spec.value.description ?? ''),
        },
        [
          h(
            'button',
            {
              type: 'button',
              'data-stub-edit': '',
              onClick: editDescription,
            },
            'edit',
          ),
          h(
            'button',
            {
              type: 'button',
              'data-stub-save': '',
              onClick: () => emit('save', { key: key.value, spec: { ...spec.value } }),
            },
            'save',
          ),
          h(
            'button',
            {
              type: 'button',
              'data-stub-cancel': '',
              onClick: () => emit('cancel'),
            },
            'cancel',
          ),
        ],
      );
  },
});
