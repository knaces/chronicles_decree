// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { formatJson } from '../collection-helpers';
import JsonFormEditor from '../JsonFormEditor.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

function mountEditor(modelValue: Record<string, unknown>) {
  return mount(JsonFormEditor, {
    props: { modelValue },
    global: { plugins: [openVueTestPlugin] },
  });
}

function buttonByText(wrapper: ReturnType<typeof mount>, label: string) {
  const found = wrapper.findAll('button').find((candidate) => candidate.text().trim() === label);
  if (!found) throw new Error(`button not found: ${label}`);
  return found;
}

describe('JsonFormEditor external model sync', () => {
  it('resyncs JSON text and clears parse errors when the model changes externally', async () => {
    const wrapper = mountEditor({ name: 'First' });
    await buttonByText(wrapper, 'JSON').trigger('click');
    await nextTick();

    const textarea = wrapper.find('textarea');
    expect((textarea.element as HTMLTextAreaElement).value).toBe(formatJson({ name: 'First' }));

    await textarea.setValue('{broken');
    await nextTick();
    expect(wrapper.text()).toContain('Invalid JSON');

    await wrapper.setProps({ modelValue: { name: 'Guided merge' } });
    await nextTick();

    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      formatJson({ name: 'Guided merge' }),
    );
    expect(wrapper.text()).not.toContain('Invalid JSON');
  });

  it('keeps local valid JSON text on its own emit but resyncs external updates', async () => {
    const wrapper = mountEditor({ name: 'Start' });
    await buttonByText(wrapper, 'JSON').trigger('click');
    await nextTick();

    const textarea = wrapper.find('textarea');
    await textarea.setValue('{"name":"Typed"}');
    await nextTick();
    const emitted = wrapper.emitted('update:modelValue');
    expect(emitted?.[emitted.length - 1]).toEqual([{ name: 'Typed' }]);

    // Parent echoes our emitted value: keep the raw local text.
    await wrapper.setProps({ modelValue: { name: 'Typed' } });
    await nextTick();
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      '{"name":"Typed"}',
    );

    // External change replaces the text even though no parse error is shown.
    await wrapper.setProps({ modelValue: { name: 'External' } });
    await nextTick();
    expect((wrapper.find('textarea').element as HTMLTextAreaElement).value).toBe(
      formatJson({ name: 'External' }),
    );
  });
});
