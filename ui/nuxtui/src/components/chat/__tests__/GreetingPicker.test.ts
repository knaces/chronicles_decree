// @vitest-environment happy-dom
import { computed, h, ref } from 'vue';
import { expect, it, vi } from 'vitest';
import { createPinia } from 'pinia';
import { DOMWrapper, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import GreetingPicker from '../GreetingPicker.vue';

// Room for the text beside the list.
vi.mock('@/composables/use-container-width', () => ({
  useContainerWidth: () => ({ target: ref(null), width: computed(() => 900), narrow: computed(() => false) }),
}));

it('shows a greeting only while the pointer is on its line, then the picked one again', async () => {
  const picker = mount(
    { render: () => h(UApp, null, { default: () => h(GreetingPicker, { greetings: ['First.', 'Second.', 'Third.'], universe: null, index: 0 }) }) },
    { attachTo: document.body, global: { plugins: [createPinia()] } },
  );
  try {
    await flushPromises();
    // The text is drawn a moment after the line changes.
    const shows = (text: string) =>
      vi.waitFor(() => expect(picker.find('[data-greeting-panel]').text()).toBe(text));
    const list = new DOMWrapper(picker.find('[data-greeting-panel]').element.previousElementSibling!);
    await shows('First.');
    // Out of the list on the side of the text.
    await picker.find('[data-greeting-line="1"]').trigger('pointermove');
    await shows('Second.');
    await list.trigger('pointerleave');
    await shows('First.');
    // Onto the empty space of the list.
    await picker.find('[data-greeting-line="2"]').trigger('pointermove');
    await shows('Third.');
    await list.trigger('pointermove');
    await shows('First.');
  } finally {
    picker.unmount();
  }
});
