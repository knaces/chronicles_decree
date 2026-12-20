// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import { FileUpload } from 'openvue';
import EntityGallery from '../EntityGallery.vue';
import { openVueTestPlugin } from '@/components/chat/__tests__/a11y-fixtures';

const h = vi.hoisted(() => ({
  media: null as Record<string, unknown> | null,
}));

vi.mock('@/stores', () => {
  const media = {
    gallery: {
      kind: 'universes',
      entityId: 'u1',
      assets: [],
      loading: false,
      busy: false,
      error: null as { message: string } | null,
    },
    loadGallery: vi.fn(async () => null),
    galleryAssetUrl: vi.fn(() => null),
    upload: vi.fn(async () => ({
      id: 'a1',
      mime: 'image/png',
      tags: [],
      note: '',
      size_bytes: 3,
      revision: 1,
    })),
    updateAsset: vi.fn(async () => null),
    deleteAsset: vi.fn(async () => true),
    generate: vi.fn(async () => ({ ok: true })),
  };
  h.media = media;
  return { useMediaStore: () => media };
});

describe('EntityGallery vendor FileUpload', () => {
  it('selects an image through FileUpload and uploads through the media store', async () => {
    const wrapper = mount(EntityGallery, {
      props: { kind: 'universes', entityId: 'u1' },
      global: { plugins: [openVueTestPlugin] },
    });
    await nextTick();
    const upload = wrapper.findComponent(FileUpload);
    expect(upload.exists()).toBe(true);
    expect(upload.props('mode')).toBe('basic');
    expect(upload.props('auto')).toBe(false);

    const file = new File(['abc'], 'cover.png', { type: 'image/png' });
    upload.vm.$emit('select', { files: [file] });
    await nextTick();

    const uploadButtons = wrapper
      .findAll('button')
      .filter((button) => button.text().trim() === 'Upload image');
    const uploadButton = uploadButtons[uploadButtons.length - 1];
    expect(uploadButton).toBeTruthy();
    await uploadButton!.trigger('click');
    await nextTick();

    expect(h.media!.upload).toHaveBeenCalledWith('universes', 'u1', {
      file,
      filename: 'cover.png',
      mime: 'image/png',
      tags: [],
      note: '',
    });
  });

  it('enables image generation for universes and submits through the media store', async () => {
    h.media!.generate = vi.fn(async () => ({ ok: true, value: 'mk:1' }));
    const wrapper = mount(EntityGallery, {
      props: { kind: 'universes', entityId: 'u1' },
      global: { plugins: [openVueTestPlugin] },
    });
    await nextTick();
    const promptInput = wrapper.find('#gallery-gen-u1');
    expect(promptInput.exists()).toBe(true);
    await promptInput.setValue('A lantern-lit tavern exterior');

    const generateButtons = wrapper
      .findAll('button')
      .filter((button) => button.text().trim() === 'Generate image');
    const generateButton = generateButtons[generateButtons.length - 1];
    expect(generateButton).toBeTruthy();
    await generateButton!.trigger('click');
    await nextTick();

    expect(h.media!.generate).toHaveBeenCalledWith('universes', 'u1', {
      prompt: 'A lantern-lit tavern exterior',
    });
  });
});
