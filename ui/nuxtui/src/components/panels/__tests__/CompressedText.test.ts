// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import type { Row } from '@/stores';

const chat = vi.hoisted(() => ({
  contextPreview: null,
  readCompressed: vi.fn(),
  writeCompressed: vi.fn(),
}));
vi.mock('@/stores', () => ({ useChatStore: () => chat }));

import CompressedText from '../CompressedText.vue';

enableAutoUnmount(afterEach);

const row = { id: 'r1', revision: 1, text: 'x'.repeat(100) } as Row;

async function open(props = reactive({ chatId: 'c1', row })) {
  const app = mount({ render: () => h(UApp, null, { default: () => h(CompressedText, props) }) });
  await flushPromises();
  return { app, props };
}

describe('CompressedText', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    chat.readCompressed.mockResolvedValue({ value: { text: 'They left.', model: 'command' } });
  });

  it('shows the text, keeps a refused correction open, and saves an accepted one', async () => {
    const { app } = await open();
    expect(app.find('[data-compressed-value]').text()).toBe('They left.');
    expect(app.text()).toContain('by hand or by a command, 10% of the length');

    await app.find('[data-compressed-edit]').trigger('click');
    await app.find('textarea').setValue('They left at dawn.');
    chat.writeCompressed.mockResolvedValueOnce({ error: 'the compressed text must be shorter than the message' });
    const save = () => app.findAll('button').find((button) => button.text() === 'Save')!;
    await save().trigger('click');
    await flushPromises();
    expect(app.find('[role="alert"]').text()).toContain('must be shorter');
    expect(app.find('textarea').element.value).toBe('They left at dawn.');

    chat.writeCompressed.mockResolvedValueOnce({ value: { text: 'They left at dawn.', model: 'command' } });
    await save().trigger('click');
    await flushPromises();
    expect(chat.writeCompressed).toHaveBeenLastCalledWith('c1', 'r1', 'They left at dawn.');
    expect(app.find('[data-compressed-value]').text()).toBe('They left at dawn.');
  });

  it('clears the text and reads it again when the message changed', async () => {
    const { app, props } = await open();
    chat.writeCompressed.mockResolvedValueOnce({ value: { text: '', model: '' } });
    await app.find('[data-compressed-clear]').trigger('click');
    await flushPromises();
    expect(chat.writeCompressed).toHaveBeenLastCalledWith('c1', 'r1', '');
    expect(app.text()).toContain('sent as it is');

    props.row = { ...row, revision: 2 };
    await flushPromises();
    expect(chat.readCompressed).toHaveBeenCalledTimes(2);
  });
});
