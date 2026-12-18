// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';
import type { ChatImageResponse } from '@/contracts/wire.generated';

const h = vi.hoisted(() => ({
  chat: null as any,
  media: null as any,
  confirmRequire: vi.fn(),
}));

vi.mock('openvue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('openvue')>();
  return {
    ...actual,
    useConfirm: () => ({ require: h.confirmRequire }),
  };
});

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    activeChatId: 'c1' as string | null,
    resyncing: false,
    images: [] as ChatImageResponse[],
    openChat: vi.fn(async () => null),
    resyncChat: vi.fn(async () => null),
  });
  const media = reactive({
    inspector: {
      open: true,
      imageId: 'img-root' as string | null,
      chatId: 'c1' as string | null,
      draft: {} as Record<string, unknown>,
      saving: false,
      error: null as { message: string; requestId?: string } | null,
    },
    imageUrl: (image: { id: string }, _chatId?: string | null) =>
      `/chats/c1/images/${image.id}/bytes`,
    setInspectorField: vi.fn((key: string, value: unknown) => {
      media.inspector.draft = { ...media.inspector.draft, [key]: value };
    }),
    clearInspectorError: vi.fn(() => {
      media.inspector.error = null;
    }),
    updateImage: vi.fn(async () => ({ ok: true, value: null })),
    reanchorImage: vi.fn(async () => ({ ok: true, value: null })),
    moveImage: vi.fn(async () => ({ ok: true, value: null })),
    deleteImage: vi.fn(async () => ({ ok: true, value: 'img-root' })),
    deleteImageGroup: vi.fn(async () => ({ ok: true, value: [] })),
    regenerate: vi.fn(async () => ({ ok: true, value: 'mk' })),
    openInspector: vi.fn(),
    closeInspector: vi.fn(),
  });
  h.chat = chat;
  h.media = media;
  return { useChatStore: () => chat, useMediaStore: () => media };
});

import MediaInspector from '../MediaInspector.vue';

const DialogStub = {
  name: 'DialogStub',
  inheritAttrs: false,
  props: ['visible'],
  emits: ['update:visible'],
  template: '<div v-if="visible" class="dialog-stub"><slot /></div>',
};

function makeImage(overrides: Partial<ChatImageResponse> & { id: string }): ChatImageResponse {
  return {
    position: 0,
    anchor_turn_id: null,
    variant_of: '',
    status: 'ready',
    origin: 'scene',
    prompt: 'a scene',
    negative: '',
    focus: '',
    width: 512,
    height: 512,
    seed: 1,
    steps: 4,
    cfg: 7,
    provider: 'mock',
    model: 'mock-image',
    mime: 'image/png',
    error: '',
    created_at: 1_000,
    updated_at: 1_000,
    revision: 1,
    ...overrides,
  };
}

const root = makeImage({
  id: 'img-root',
  position: 0,
  revision: 3,
  prompt: 'root prompt',
  anchor_turn_id: 'r1',
});
const variant = makeImage({
  id: 'img-variant',
  position: 1000,
  revision: 2,
  prompt: 'variant prompt',
  variant_of: 'img-root',
});
const other = makeImage({ id: 'img-other', position: 2000, revision: 1, prompt: 'other prompt' });

function selectImage(image: ChatImageResponse): void {
  h.media.inspector.open = true;
  h.media.inspector.imageId = image.id;
  h.media.inspector.chatId = 'c1';
  h.media.inspector.draft = {
    prompt: image.prompt,
    negative: image.negative,
    focus: image.focus,
    width: image.width,
    height: image.height,
    seed: image.seed,
    steps: image.steps,
    cfg: image.cfg,
    anchor_turn_id: image.anchor_turn_id ?? null,
  };
  h.media.inspector.error = null;
  h.media.inspector.saving = false;
}

function mountInspector() {
  return mount(MediaInspector, {
    global: { plugins: [openVueTestPlugin], stubs: { Dialog: DialogStub } },
  });
}

function buttonByText(wrapper: ReturnType<typeof mountInspector>, text: string) {
  const button = wrapper.findAll('button').find((entry) => entry.text().trim() === text);
  expect(button, `button "${text}"`).toBeTruthy();
  return button!;
}

enableAutoUnmount(afterEach);

beforeEach(() => {
  h.chat.activeChatId = 'c1';
  h.chat.resyncing = false;
  h.chat.images = [root, variant, other];
  h.chat.resyncChat.mockClear();
  h.chat.openChat.mockClear();
  h.media.setInspectorField.mockClear();
  h.media.clearInspectorError.mockClear();
  h.media.updateImage.mockClear();
  h.media.reanchorImage.mockClear();
  h.media.moveImage.mockClear();
  h.media.deleteImage.mockClear();
  h.media.deleteImageGroup.mockClear();
  h.media.regenerate.mockClear();
  h.media.updateImage.mockResolvedValue({ ok: true, value: root });
  h.media.reanchorImage.mockResolvedValue({ ok: true, value: root });
  h.media.moveImage.mockResolvedValue({ ok: true, value: root });
  h.media.deleteImage.mockResolvedValue({ ok: true, value: 'img-root' });
  h.media.deleteImageGroup.mockResolvedValue({ ok: true, value: ['img-root', 'img-variant'] });
  h.confirmRequire.mockClear();
  selectImage(root);
});

describe('MediaInspector row actions', () => {
  it('saves editable metadata with Save metadata separate from regenerate', async () => {
    const wrapper = mountInspector();
    await nextTick();
    const save = buttonByText(wrapper, 'Save metadata');
    expect(save.attributes('disabled')).toBeDefined();

    const prompt = wrapper.find('#media-inspector-prompt');
    expect(prompt.exists()).toBe(true);
    await prompt.setValue('new prompt');
    await nextTick();
    expect(h.media.setInspectorField).toHaveBeenCalledWith('prompt', 'new prompt');
    expect(buttonByText(wrapper, 'Save metadata').attributes('disabled')).toBeUndefined();

    await buttonByText(wrapper, 'Save metadata').trigger('click');
    await flushPromises();
    expect(h.media.updateImage).toHaveBeenCalledWith(
      'img-root',
      { prompt: 'new prompt', negative: '', focus: '' },
      'c1',
    );
    expect(h.media.regenerate).not.toHaveBeenCalled();
  });

  it('applies and detaches the anchor boundary row', async () => {
    selectImage(root);
    const wrapper = mountInspector();
    await nextTick();
    const anchorInput = wrapper.find('#media-inspector-anchor');
    await anchorInput.setValue('r5');
    await nextTick();
    expect(buttonByText(wrapper, 'Apply anchor').attributes('disabled')).toBeUndefined();
    await buttonByText(wrapper, 'Apply anchor').trigger('click');
    await flushPromises();
    expect(h.media.reanchorImage).toHaveBeenCalledWith('img-root', 'r5', 'c1');

    selectImage(root);
    await nextTick();
    expect(buttonByText(wrapper, 'Detach anchor').attributes('disabled')).toBeUndefined();
    await buttonByText(wrapper, 'Detach anchor').trigger('click');
    await flushPromises();
    expect(h.media.reanchorImage).toHaveBeenLastCalledWith('img-root', null, 'c1');
  });

  it('moves earlier/later using sorted chat.images neighbors', async () => {
    selectImage(other);
    const wrapper = mountInspector();
    await nextTick();
    expect(buttonByText(wrapper, 'Move later').attributes('disabled')).toBeDefined();
    await buttonByText(wrapper, 'Move earlier').trigger('click');
    await flushPromises();
    expect(h.media.moveImage).toHaveBeenCalledWith(
      'img-other',
      {
        before: { kind: 'image', id: 'img-root' },
        after: { kind: 'image', id: 'img-variant' },
      },
      'c1',
    );

    selectImage(root);
    await nextTick();
    expect(buttonByText(wrapper, 'Move earlier').attributes('disabled')).toBeDefined();
    await buttonByText(wrapper, 'Move later').trigger('click');
    await flushPromises();
    expect(h.media.moveImage).toHaveBeenLastCalledWith(
      'img-root',
      {
        before: { kind: 'image', id: 'img-variant' },
        after: { kind: 'image', id: 'img-other' },
      },
      'c1',
    );
  });

  it('confirms single delete and group delete with the variant count', async () => {
    selectImage(root);
    const wrapper = mountInspector();
    await nextTick();
    expect(buttonByText(wrapper, 'Delete image').attributes('disabled')).toBeDefined();
    const groupButton = buttonByText(wrapper, 'Delete group (2)');
    await groupButton.trigger('click');
    expect(h.confirmRequire).toHaveBeenCalledTimes(1);
    const groupOptions = h.confirmRequire.mock.calls[0]?.[0] as {
      header: string;
      message: string;
      accept: () => Promise<void>;
    };
    expect(groupOptions.header).toBe('Delete image group');
    expect(groupOptions.message).toContain('2 images');
    await groupOptions.accept();
    expect(h.media.deleteImageGroup).toHaveBeenCalledWith('img-root', 3, 'c1');

    selectImage(variant);
    await nextTick();
    expect(buttonByText(wrapper, 'Delete image').attributes('disabled')).toBeUndefined();
    await buttonByText(wrapper, 'Delete image').trigger('click');
    expect(h.confirmRequire).toHaveBeenCalledTimes(2);
    const singleOptions = h.confirmRequire.mock.calls[1]?.[0] as {
      header: string;
      accept: () => Promise<void>;
    };
    expect(singleOptions.header).toBe('Delete image');
    await singleOptions.accept();
    expect(h.media.deleteImage).toHaveBeenCalledWith('img-variant', 2, 'c1');
  });

  it('disables row mutations/deletes while generating and shows a hint', async () => {
    const generating = makeImage({
      id: 'img-root',
      position: 0,
      revision: 3,
      status: 'generating',
      prompt: 'root prompt',
    });
    h.chat.images = [generating, variant, other];
    selectImage(generating);
    h.media.inspector.draft = { ...h.media.inspector.draft, prompt: 'dirty draft' };
    const wrapper = mountInspector();
    await nextTick();
    expect(wrapper.text()).toContain('still generating');
    expect(buttonByText(wrapper, 'Save metadata').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Apply anchor').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Detach anchor').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Move earlier').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Delete image').attributes('disabled')).toBeDefined();
    expect(buttonByText(wrapper, 'Delete group (2)').attributes('disabled')).toBeDefined();
  });

  it('shows inspector errors and reloads the chat', async () => {
    h.media.inspector.error = { message: 'chat image revision conflict', requestId: 'req-1' };
    const wrapper = mountInspector();
    await nextTick();
    expect(wrapper.text()).toContain('chat image revision conflict');
    expect(wrapper.text()).toContain('req-1');
    await buttonByText(wrapper, 'Reload chat').trigger('click');
    await flushPromises();
    expect(h.media.clearInspectorError).toHaveBeenCalledTimes(1);
    expect(h.chat.resyncChat).toHaveBeenCalledTimes(1);
  });
});
