// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { defineComponent, h, reactive } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import { createPinia, setActivePinia } from 'pinia';
import UApp from '@nuxt/ui/components/App.vue';
import UCard from '@nuxt/ui/components/Card.vue';
import UFileUpload from '@nuxt/ui/components/FileUpload.vue';
import type { EntityMediaAssetResponse } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('../__tests__/sync-harness')).createSyncModule());

import EntityGallery from '../EntityGallery.vue';
import TagListInput from '../editors/TagListInput.vue';
import { galleryAssetDraftKey } from '../gallery-helpers';
import { draftKey } from '@/stores/drafts';
import type { GalleryAssetDraftValue } from '../gallery-helpers';
import { harness, resetSyncHarness } from '../__tests__/sync-harness';
import { entityDisplayName } from '@/shared/entities';
import { useDraftsStore, useJobsStore, useLibraryStore } from '@/stores';
import { setTags, tagsOf } from '@/components/library/editors/__tests__/tag-field';

enableAutoUnmount(afterEach);

const CARD = {
  character: { name: 'Mara Vell', data: { description: { description: '' }, notes: { description: '' } } },
};

function assetFixture(
  id: string,
  overrides: Partial<EntityMediaAssetResponse> = {},
): EntityMediaAssetResponse {
  return {
    id,
    short_id: `hero-${id}`,
    mime: 'image/png',
    size_bytes: 2048,
    tags: ['hero'],
    note: 'first',
    revision: 1,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

function jobFixture(
  overrides: Record<string, unknown> = {},
): Record<string, unknown> {
  return {
    id: 'j1',
    kind: 'entity_image',
    owner: { kind: 'character', id: 'ch1' },
    state: 'queued',
    localUpdatedAt: 1,
    created_at: 1,
    updated_at: 1,
    ...overrides,
  };
}

async function settle(): Promise<void> {
  await Promise.resolve();
  await flushPromises();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await flushPromises();
}

function mountGallery(
  props: {
    entityKind?: 'character' | 'universe';
    entityId?: string;
    entityLabel?: string;
    entity?: { name?: unknown; display_name?: unknown } | null;
  } = {},
) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const entityKind = props.entityKind ?? 'character';
  const entityId = props.entityId ?? 'ch1';
  const entityLabel = props.entityLabel ?? 'Mara Vell';
  const entity = props.entity ?? null;
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: {
      default: () => h(EntityGallery, { entityKind, entityId, entityLabel, entity, card: () => CARD }),
    },
    attachTo: document.body,
  });
  return app;
}

function mountReactiveGallery(
  initial: { entityKind?: 'character' | 'universe'; entityId?: string; entityLabel?: string } = {},
) {
  const pinia = createPinia();
  setActivePinia(pinia);
  const props = reactive({
    entityKind: initial.entityKind ?? ('character' as 'character' | 'universe'),
    entityId: initial.entityId ?? 'ch1',
    entityLabel: initial.entityLabel ?? 'Mara Vell',
  });
  const Host = defineComponent({
    name: 'GalleryHost',
    setup() {
      return () =>
        h(EntityGallery, {
          entityKind: props.entityKind,
          entityId: props.entityId,
          entityLabel: props.entityLabel,
          card: () => CARD,
        });
    },
  });
  const app = mount(UApp, {
    props: { toaster: null },
    global: { plugins: [pinia] },
    slots: { default: () => h(Host) },
    attachTo: document.body,
  });
  return { app, props };
}

function q<T extends Element = HTMLElement>(selector: string): T {
  const element = document.body.querySelector<T>(selector);
  expect(element, selector).not.toBeNull();
  return element as T;
}

function setInput(selector: string, value: string): void {
  if (setTags(selector, value)) return;
  const el = q<HTMLInputElement | HTMLTextAreaElement>(selector);
  el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
}

beforeEach(() => {
  resetSyncHarness();
  document.body.innerHTML = '';
  harness.media.list.mockResolvedValue([]);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('EntityGallery', () => {
  it('loads assets, shows initials avatar fallback, validates uploads inline, and uploads with bytes URL display', async () => {
    const app = mountGallery();
    await settle();
    expect(harness.media.list).toHaveBeenCalledWith('characters', 'ch1');
    expect(q('[data-gallery-avatar]').textContent?.trim()).toBe('MV');
    expect(q('[data-gallery-empty]').textContent).toContain('No gallery images yet');
    expect(q('[data-gallery-count]').textContent?.trim()).toBe('0 pictures');

    // Upload form validation: unsupported type, oversized, tag/note limits.
    const upload = app.findComponent(UFileUpload);
    const badFile = new File(['hello'], 'notes.txt', { type: 'text/plain' });
    upload.vm.$emit('update:modelValue', badFile);
    await settle();
    expect(q('[data-gallery-upload-field-error="file"]').textContent).toContain(
      'Unsupported image type',
    );
    expect(q<HTMLButtonElement>('[data-gallery-upload-submit]').disabled).toBe(true);

    const oversized = { name: 'big.png', size: 9 * 1024 * 1024, type: 'image/png' };
    upload.vm.$emit('update:modelValue', oversized);
    await settle();
    expect(q('[data-gallery-upload-field-error="file"]').textContent).toContain('too large');

    const goodFile = new File(['png-bytes'], 'hero.png', { type: 'image/png' });
    upload.vm.$emit('update:modelValue', goodFile);
    await settle();
    expect(q('[data-gallery-upload-file]').textContent).toContain('hero.png');

    setInput('[data-gallery-upload-tags]', Array.from({ length: 33 }, (_, i) => `t${i}`).join(', '));
    await settle();
    expect(q('[data-gallery-upload-field-error="tags"]').textContent).toContain('At most 32 tags');
    setInput('[data-gallery-upload-tags]', `${'a'.repeat(65)}, b`);
    await settle();
    expect(q('[data-gallery-upload-field-error="tags"]').textContent).toContain('at most 64');

    setInput('[data-gallery-upload-tags]', 'a, b\nA');
    setInput('[data-gallery-upload-note]', 'x'.repeat(501));
    await settle();
    expect(q('[data-gallery-upload-field-error="note"]').textContent).toContain('at most 500');
    setInput('[data-gallery-upload-note]', 'Nice portrait');
    await settle();
    expect(document.body.querySelector('[data-gallery-upload-field-error="file"]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-gallery-upload-submit]').disabled).toBe(false);

    const created = assetFixture('a1', { tags: ['a', 'b', 'A'], note: 'Nice portrait' });
    harness.media.upload.mockResolvedValueOnce(created);
    q<HTMLButtonElement>('[data-gallery-upload-submit]').click();
    await settle();

    expect(harness.media.upload).toHaveBeenCalledWith('characters', 'ch1', {
      file: goodFile,
      filename: 'hero.png',
      mime: 'image/png',
      tags: ['a', 'b', 'A'],
      note: 'Nice portrait',
      field: 'file',
    });
    expect(q('[data-gallery-asset="a1"]')).not.toBeNull();
    expect(q('[data-gallery-asset="a1"]').tagName).toBe('ARTICLE');
    expect(app.findAllComponents(UCard)).toHaveLength(1);
    expect(q('[data-gallery-avatar] img').getAttribute('src')).toBe(
      '/characters/ch1/media/a1/bytes',
    );
    expect((q<HTMLInputElement>('[data-gallery-upload-tags]') as HTMLInputElement).value).toBe('');
    expect(document.body.querySelector('[data-gallery-upload-file]')).toBeNull();
    app.unmount();
  });

  it('opens a picture at full size and steps through the others', async () => {
    harness.media.list.mockResolvedValue([
      assetFixture('a1', { note: 'At the gate' }),
      assetFixture('a2', { note: 'By the sea' }),
    ]);
    const app = mountGallery();
    await settle();
    const shown = () => q('[data-gallery-viewer-img]').getAttribute('src');
    const press = async (key: string) => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));
      await settle();
    };

    expect(document.body.querySelector('[data-gallery-viewer]')).toBeNull();
    q<HTMLButtonElement>('[data-gallery-asset-open="a1"]').click();
    await settle();
    expect(shown()).toBe('/characters/ch1/media/a1/bytes');
    expect(q('[data-gallery-viewer]').textContent).toContain('At the gate');

    await press('ArrowRight');
    expect(shown()).toBe('/characters/ch1/media/a2/bytes');
    await press('ArrowRight');
    expect(shown()).toBe('/characters/ch1/media/a2/bytes');
    await press('ArrowLeft');
    expect(shown()).toBe('/characters/ch1/media/a1/bytes');

    q('[data-gallery-viewer-img]').dispatchEvent(new Event('error'));
    await settle();
    expect(q('[data-gallery-viewer]').textContent).toContain('Image unavailable');
    q<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]').click();
    await settle();
    expect(document.body.querySelector('[data-gallery-viewer]')).toBeNull();
    app.unmount();
  });

  it('edits asset tags/note with revision CAS, inline conflict Reload, and delete confirm CAS + initials fallback on image error', async () => {
    const a1 = assetFixture('a1', { tags: ['old'], note: 'old note' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();

    expect(document.body.querySelector('[data-gallery-avatar] img')).not.toBeNull();
    q('[data-gallery-avatar] img').dispatchEvent(new Event('error'));
    await settle();
    expect(q('[data-gallery-avatar]').textContent?.trim()).toBe('MV');

    setInput('[data-gallery-asset-tags="a1"]', 'new, tags');
    setInput('[data-gallery-asset-note="a1"]', 'new note');
    await settle();
    expect(q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').disabled).toBe(false);

    harness.media.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'media asset revision conflict',
      current: assetFixture('a1', { revision: 3, tags: ['server'], note: 'server note' }),
    });
    q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').click();
    await settle();
    expect(harness.media.update).toHaveBeenCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 1,
      short_id: 'hero-a1',
      tags: ['new', 'tags'],
      note: 'new note',
    });
    const assetConflict = q('[data-gallery-asset-conflict="a1"]');
    expect(assetConflict.textContent).toContain('media asset revision conflict');
    expect(assetConflict.getAttribute('data-gallery-asset-conflict-action')).toBe('update');
    expect(document.body.querySelector('[data-gallery-conflict]')).toBeNull();
    expect(
      useDraftsStore().get(galleryAssetDraftKey('characters', 'ch1', 'a1'))?.conflict,
    ).not.toBeNull();

    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 3, tags: ['server'], note: 'server note' }),
    ]);
    q<HTMLButtonElement>('[data-gallery-asset-conflict-reload="a1"]').click();
    await settle();
    expect(document.body.querySelector('[data-gallery-asset-conflict="a1"]')).toBeNull();
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['server']);
    expect((q<HTMLTextAreaElement>('[data-gallery-asset-note="a1"]') as HTMLTextAreaElement).value).toBe(
      'server note',
    );
    expect(q('[data-gallery-asset-revision]').getAttribute('data-gallery-asset-revision')).toBe('3');

    // Successful update replaces the asset with the echo and resets the draft.
    setInput('[data-gallery-asset-tags="a1"]', 'saved');
    await settle();
    harness.media.update.mockResolvedValueOnce(
      assetFixture('a1', { revision: 4, tags: ['saved'], note: 'server note' }),
    );
    q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').click();
    await settle();
    expect(harness.media.update).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 3,
      short_id: 'hero-a1',
      tags: ['saved'],
      note: 'server note',
    });
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['saved']);
    expect(q('[data-gallery-asset-revision]').getAttribute('data-gallery-asset-revision')).toBe('4');

    // Delete conflict surfaces inline error in the open confirm and keeps the asset.
    q<HTMLButtonElement>('[data-gallery-asset-delete="a1"]').click();
    await settle();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    harness.media.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'media asset revision conflict',
      current: assetFixture('a1', { revision: 5, tags: ['saved'], note: 'server note' }),
    });
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(harness.media.delete).toHaveBeenCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 4,
    });
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    expect(q<HTMLButtonElement>('[data-confirm-dialog-confirm]').disabled).toBe(false);
    const deleteConflictAlert = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(deleteConflictAlert?.textContent).toContain('media asset revision conflict');
    expect(q('[data-gallery-conflict]').getAttribute('data-gallery-conflict-action')).toBe(
      'delete',
    );
    expect(q('[data-gallery-asset="a1"]')).not.toBeNull();

    // Cancel closes only the confirm and clears its inline error.
    q<HTMLButtonElement>('[data-confirm-dialog-cancel]').click();
    await settle();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();

    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 5, tags: ['saved'], note: 'server note' }),
    ]);
    q<HTMLButtonElement>('[data-gallery-conflict-reload]').click();
    await settle();
    expect(document.body.querySelector('[data-gallery-conflict]')).toBeNull();

    // Delete success removes the asset and closes its draft.
    q<HTMLButtonElement>('[data-gallery-asset-delete="a1"]').click();
    await settle();
    harness.media.delete.mockResolvedValueOnce({});
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(harness.media.delete).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 5,
    });
    expect(document.body.querySelector('[data-gallery-asset="a1"]')).toBeNull();
    expect(useDraftsStore().drafts[galleryAssetDraftKey('characters', 'ch1', 'a1')]).toBeUndefined();
    expect(q('[data-gallery-empty]')).not.toBeNull();
    app.unmount();
  });

  it('uses the draft baseline revision for save CAS, holds dirty on mirror change, and closes clean drafts on unmount', async () => {
    const a1 = assetFixture('a1', { revision: 1, tags: ['old'], note: 'old note' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();
    setInput('[data-gallery-asset-tags="a1"]', 'local');
    await settle();

    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 2, tags: ['server'], note: 'server note' }),
    ]);
    await useLibraryStore().loadEntityMedia('characters', 'ch1');
    await settle();
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['local']);
    expect(q('[data-gallery-asset-stale="a1"]')).not.toBeNull();
    expect(q('[data-gallery-asset-revision]').getAttribute('data-gallery-asset-revision')).toBe('2');

    harness.media.update.mockResolvedValueOnce(
      assetFixture('a1', { revision: 3, tags: ['local'], note: 'old note' }),
    );
    q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').click();
    await settle();
    expect(harness.media.update).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 1,
      short_id: 'hero-a1',
      tags: ['local'],
      note: 'old note',
    });
    expect(q('[data-gallery-asset-revision]').getAttribute('data-gallery-asset-revision')).toBe('3');
    expect(document.body.querySelector('[data-gallery-asset-stale="a1"]')).toBeNull();

    expect(useDraftsStore().drafts[galleryAssetDraftKey('characters', 'ch1', 'a1')]).toBeDefined();
    app.unmount();
    expect(useDraftsStore().drafts[galleryAssetDraftKey('characters', 'ch1', 'a1')]).toBeUndefined();
  });

  it('overwrites an asset conflict using the conflict revision and local edits', async () => {
    const a1 = assetFixture('a1', { revision: 1, tags: ['old'], note: 'old note' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();
    setInput('[data-gallery-asset-tags="a1"]', 'local');
    await settle();
    harness.media.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'media asset revision conflict',
      current: assetFixture('a1', { revision: 4, tags: ['server'], note: 'server note' }),
    });
    q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').click();
    await settle();
    expect(q('[data-gallery-asset-conflict="a1"]')).not.toBeNull();

    harness.media.update.mockResolvedValueOnce(
      assetFixture('a1', { revision: 5, tags: ['local'], note: 'old note' }),
    );
    q<HTMLButtonElement>('[data-gallery-asset-conflict-overwrite="a1"]').click();
    await settle();
    expect(harness.media.update).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 4,
      short_id: 'hero-a1',
      tags: ['local'],
      note: 'old note',
    });
    expect(document.body.querySelector('[data-gallery-asset-conflict="a1"]')).toBeNull();
    expect(q('[data-gallery-asset-revision]').getAttribute('data-gallery-asset-revision')).toBe('5');
    app.unmount();
  });

  it('guards unsaved upload drafts through the shared drafts store and resets on discard', async () => {
    harness.media.list.mockResolvedValue([assetFixture('a1')]);
    const app = mountGallery();
    await settle();
    const upload = app.findComponent(UFileUpload);
    const goodFile = new File(['png-bytes'], 'hero.png', { type: 'image/png' });
    upload.vm.$emit('update:modelValue', goodFile);
    await settle();
    setInput('[data-gallery-upload-tags]', 'draft tags');
    await settle();

    const drafts = useDraftsStore();
    const uploadKey = draftKey('entity_media_upload', 'ch1', 'characters');
    expect(drafts.dirtyKeys).toContain(uploadKey);

    const staying = drafts.requestLeave();
    expect(drafts.pendingGuard?.keys).toContain(uploadKey);
    drafts.guardStay();
    await expect(staying).resolves.toBe(false);
    await settle();
    expect(tagsOf('[data-gallery-upload-tags]')).toEqual(['draft tags']);
    expect(q('[data-gallery-upload-file]').textContent).toContain('hero.png');

    const discarding = drafts.requestLeave();
    expect(drafts.pendingGuard?.keys).toContain(uploadKey);
    drafts.guardDiscard();
    await expect(discarding).resolves.toBe(true);
    await settle();
    expect(drafts.drafts[uploadKey]).toBeUndefined();
    expect(tagsOf('[data-gallery-upload-tags]')).toEqual([]);
    expect(document.body.querySelector('[data-gallery-upload-file]')).toBeNull();
    app.unmount();
  });

  it('shows entity_image job queued/running/error states and refreshes assets on terminal success', async () => {
    const app = mountGallery();
    await settle();
    expect(q('[data-gallery-generate]')).not.toBeNull();

    const jobs = harness.jobs$;
    jobs.next([jobFixture({ state: 'queued' })]);
    await settle();
    expect(q('[data-gallery-job]').getAttribute('data-gallery-job-state')).toBe('queued');
    expect(q('[data-gallery-job]').textContent).toContain('Queued');
    expect(q<HTMLButtonElement>('[data-gallery-generate]').disabled).toBe(true);

    jobs.next([jobFixture({ state: 'running', image_percent: 40, localUpdatedAt: 2 })]);
    await settle();
    expect(q('[data-gallery-job]').getAttribute('data-gallery-job-state')).toBe('running');
    expect(q('[data-gallery-job]').textContent).toContain('40% done');
    const cancel = vi.spyOn(useJobsStore(), 'cancelJob').mockResolvedValue({ ok: false, reason: 'Already done' });
    q('[data-gallery-job]').querySelector('button')!.click();
    await settle();
    expect(cancel).toHaveBeenCalledWith(expect.objectContaining({ id: 'j1' }));
    expect(q('[data-gallery-job]').textContent).toContain('Already done');

    jobs.next([
      jobFixture({ state: 'error', error: 'provider down', code: 'upstream', localUpdatedAt: 3 }),
    ]);
    await settle();
    expect(q('[data-gallery-job]').getAttribute('data-gallery-job-state')).toBe('error');
    expect(q('[data-gallery-job]').textContent).toContain('provider down');
    expect(q<HTMLButtonElement>('[data-gallery-generate]').disabled).toBe(false);

    // Terminal success refreshes the asset list.
    harness.media.list.mockClear();
    harness.media.list.mockResolvedValue([assetFixture('a9', { tags: ['generated'] })]);
    jobs.next([
      jobFixture({
        state: 'done',
        image_id: 'a9',
        localUpdatedAt: 4,
        outcome: { asset_id: 'a9', status: 'ready' },
      }),
    ]);
    await settle();
    expect(harness.media.list).toHaveBeenCalledWith('characters', 'ch1');
    expect(q('[data-gallery-asset="a9"]')).not.toBeNull();
    expect(q('[data-gallery-job]').getAttribute('data-gallery-job-state')).toBe('done');
    app.unmount();
  });

  it('makes a picture from the card in the editor, with a mood, and keeps the last prompt', async () => {
    harness.media.picturePrompt.mockResolvedValue({ prompt: 'Portrait of Mara Vell', width: 768, height: 1024 });
    const app = mountGallery();
    await settle();
    q<HTMLButtonElement>('[data-gallery-generate]').click();
    await settle();
    expect(harness.media.picturePrompt).toHaveBeenCalledWith(CARD);
    const prompt = () => q<HTMLTextAreaElement>('[data-image-job-dialog] textarea').value;
    expect(prompt()).toBe('Portrait of Mara Vell');

    const mood = q('[data-image-job-mood]');
    const field = (mood.matches('input') ? mood : mood.querySelector('input')) as HTMLInputElement;
    for (const [value, shown] of [
      ['anger', 'Portrait of Mara Vell\nFacial expression: anger'],
      ['joy', 'Portrait of Mara Vell\nFacial expression: joy'],
    ] as const) {
      field.value = value;
      field.dispatchEvent(new Event('change', { bubbles: true }));
      await settle();
      expect(prompt()).toBe(shown);
    }

    harness.characterImage.mockRejectedValueOnce({
      status: 400,
      code: 'not_configured',
      message: 'image connection is not configured',
    });
    q<HTMLButtonElement>('[data-image-job-generate]').click();
    await settle();
    expect(q('[data-image-job-dialog]').textContent).toContain('image connection is not configured');
    harness.characterImage.mockResolvedValueOnce({ messageKey: 'mk', group: 'g', idempotencyKey: 'ik' });
    q<HTMLButtonElement>('[data-image-job-generate]').click();
    await settle();
    expect(harness.characterImage).toHaveBeenLastCalledWith('ch1', {
      mode: 'raw',
      prompt: 'Portrait of Mara Vell\nFacial expression: joy',
      width: 768,
      height: 1024,
      tags: ['expression:joy'],
    });
    expect(document.body.querySelector('[data-image-job-dialog]')).toBeNull();

    q<HTMLButtonElement>('[data-gallery-generate]').click();
    await settle();
    expect(prompt()).toContain('Facial expression: joy');
    expect(harness.media.picturePrompt).toHaveBeenCalledOnce();
    q<HTMLButtonElement>('[data-gallery-prompt-from-card]').click();
    await settle();
    expect(prompt()).toBe('Portrait of Mara Vell');
    app.unmount();
  });

  it('shows whose avatars go along and leaves one out of one picture', async () => {
    const mara = { entity_kind: 'character', entity_id: 'ch1', asset_id: 'a1', name: 'Mara Vell' };
    harness.media.pictureAvatars.mockImplementation((async (query: { without_avatars?: string[] }) => ({
      avatars: query.without_avatars?.length ? [] : [mara],
    })) as never);
    harness.media.picturePrompt.mockResolvedValue({ prompt: 'Portrait of Mara Vell', width: 768, height: 1024 });
    const app = mountGallery();
    await settle();
    const open = async () => {
      q<HTMLButtonElement>('[data-gallery-generate]').click();
      await settle();
    };
    const row = () => q('[data-picture-avatar="character:ch1"]');
    const press = async () => {
      row().querySelector('button')!.click();
      await settle();
    };
    await open();
    // A changed prompt is asked about once it rests.
    await vi.waitFor(
      () =>
        expect(harness.media.pictureAvatars).toHaveBeenLastCalledWith({
          entity_kind: 'character',
          entity_id: 'ch1',
          prompt: 'Portrait of Mara Vell',
        }),
      { timeout: 5000 },
    );
    await settle();
    expect(row().dataset.sent).toBe('true');
    await press();
    expect(row().dataset.sent).toBe('false');
    await press();
    expect(row().dataset.sent).toBe('true');
    await press();
    harness.characterImage.mockResolvedValue({ messageKey: 'mk', group: 'g', idempotencyKey: 'ik' });
    q<HTMLButtonElement>('[data-image-job-generate]').click();
    await settle();
    expect(harness.characterImage).toHaveBeenLastCalledWith(
      'ch1',
      expect.objectContaining({ without_avatars: ['character:ch1'] }),
    );
    await open();
    expect(row().dataset.sent).toBe('true');
    app.unmount();
  });

  it('asks for no avatars any more once the dialog is closed', async () => {
    harness.media.pictureAvatars.mockResolvedValue({ avatars: [] });
    harness.media.picturePrompt.mockResolvedValue({ prompt: 'Portrait of Mara Vell', width: 768, height: 1024 });
    const app = mountGallery();
    await settle();
    q<HTMLButtonElement>('[data-gallery-generate]').click();
    await settle();
    const asked = harness.media.pictureAvatars.mock.calls.length;
    app.unmount();
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(harness.media.pictureAvatars).toHaveBeenCalledTimes(asked);
  });

  it('keeps the prompt of one card out of the dialog of another', async () => {
    harness.media.pictureAvatars.mockResolvedValue({ avatars: [] });
    harness.media.picturePrompt.mockResolvedValue({ prompt: 'Portrait of Mara Vell', width: 768, height: 1024 });
    const { app, props } = mountReactiveGallery();
    await settle();
    const open = async () => {
      q<HTMLButtonElement>('[data-gallery-generate]').click();
      await settle();
    };
    const prompt = () => q<HTMLTextAreaElement>('[data-image-job-dialog] textarea').value;
    await open();
    expect(prompt()).toBe('Portrait of Mara Vell');
    let finish = (_sent: { messageKey: string; group: string; idempotencyKey: string }) => {};
    harness.characterImage.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }) as never);
    q<HTMLButtonElement>('[data-image-job-generate]').click();
    await settle();

    // The other card is opened while the picture of the first is still sent,
    // and cannot be read.
    props.entityId = 'ch2';
    await settle();
    finish({ messageKey: 'mk', group: 'g', idempotencyKey: 'ik' });
    await settle();
    harness.media.picturePrompt.mockRejectedValueOnce({ status: 500, code: 'internal', message: 'no luck' });
    await open();
    expect(prompt()).toBe('');
    expect(q('[data-image-job-dialog]').textContent).toContain('no luck');
    app.unmount();
  });

  it('makes a picture the avatar by moving it to the first place', async () => {
    harness.media.list.mockResolvedValue([assetFixture('a1'), assetFixture('a2')]);
    harness.media.reorder.mockResolvedValue([assetFixture('a2'), assetFixture('a1')]);
    const app = mountGallery();
    await settle();
    expect(document.body.querySelector('[data-gallery-asset-avatar="a1"]')).toBeNull();
    q<HTMLButtonElement>('[data-gallery-asset-avatar="a2"]').click();
    await settle();
    expect(harness.media.reorder).toHaveBeenCalledWith('characters', 'ch1', { asset_ids: ['a2', 'a1'] });
    expect(q('[data-gallery-avatar] img').getAttribute('src')).toContain('/a2/');
    app.unmount();
  });

  it('shows no job indicator for a different owner and uses the universes media kind', async () => {
    harness.media.list.mockResolvedValueOnce([
      assetFixture('u-asset', { mime: 'image/jpeg', tags: [], note: '' }),
    ]);
    harness.jobs$.next([
      { ...jobFixture(), owner: { kind: 'character', id: 'other' } },
      { ...jobFixture(), owner: { kind: 'universe', id: 'u1' }, id: 'j2' },
    ]);
    const app = mountGallery({ entityKind: 'universe', entityId: 'u1', entityLabel: 'World' });
    await settle();
    expect(harness.media.list).toHaveBeenCalledWith('universes', 'u1');
    expect(q('[data-gallery-avatar] img').getAttribute('src')).toBe(
      '/universes/u1/media/u-asset/bytes',
    );
    expect(q('[data-gallery-job]')).not.toBeNull();
    expect(document.body.querySelector('[data-gallery-avatar] img')).not.toBeNull();
    app.unmount();
  });

  it('scopes drafts per gallery channel, closes clean drafts on target switch, and keeps dirty drafts', async () => {
    harness.media.list.mockImplementation(async (kind: string, id: string) => {
      if (kind === 'characters' && id === 'ch1') {
        return [
          assetFixture('c1', { tags: ['c1-old'], note: 'c1 note' }),
          assetFixture('c2', { tags: ['c2-old'], note: 'c2 note' }),
        ];
      }
      if (kind === 'universes' && id === 'ch1') {
        return [assetFixture('u1', { tags: ['u1-old'], note: 'u1 note' })];
      }
      return [];
    });
    const { app, props } = mountReactiveGallery({ entityKind: 'character', entityId: 'ch1' });
    await settle();
    const drafts = useDraftsStore();
    const charAsset1 = galleryAssetDraftKey('characters', 'ch1', 'c1');
    const charAsset2 = galleryAssetDraftKey('characters', 'ch1', 'c2');
    const charUpload = draftKey('entity_media_upload', 'ch1', 'characters');
    expect(drafts.get(charAsset1)).toMatchObject({ channel: 'characters:ch1', revision: 1 });
    expect(drafts.get(charAsset2)).toMatchObject({ channel: 'characters:ch1', revision: 1 });
    expect(drafts.get(charUpload)).toMatchObject({ channel: 'characters', id: 'ch1', revision: 0 });

    const upload = app.findComponent(UFileUpload);
    const goodFile = new File(['png-bytes'], 'char.png', { type: 'image/png' });
    upload.vm.$emit('update:modelValue', goodFile);
    setInput('[data-gallery-asset-tags="c1"]', 'char local');
    setInput('[data-gallery-upload-tags]', 'upload local');
    await settle();
    expect(drafts.isDirty(charAsset1)).toBe(true);
    expect(drafts.isDirty(charAsset2)).toBe(false);
    expect(drafts.isDirty(charUpload)).toBe(true);
    expect(q('[data-gallery-upload-file]').textContent).toContain('char.png');

    // Switch media kind while keeping the entity id: channel-scoped draft keys
    // stay isolated, clean drafts close, and dirty drafts survive for the guard.
    props.entityKind = 'universe';
    props.entityLabel = 'World';
    await settle();
    const uniAsset = galleryAssetDraftKey('universes', 'ch1', 'u1');
    const uniUpload = draftKey('entity_media_upload', 'ch1', 'universes');
    expect(drafts.drafts[charAsset2]).toBeUndefined();
    expect(drafts.drafts[charAsset1]).toBeDefined();
    expect(drafts.isDirty(charAsset1)).toBe(true);
    expect(drafts.drafts[charUpload]).toBeDefined();
    expect(drafts.isDirty(charUpload)).toBe(true);
    expect(drafts.get(uniUpload)).toMatchObject({
      channel: 'universes',
      id: 'ch1',
      value: { tags: [], note: '', fileKey: '' },
    });
    expect(drafts.get(uniAsset)).toMatchObject({ channel: 'universes:ch1', revision: 1 });
    expect(drafts.isDirty(uniAsset)).toBe(false);
    expect(q('[data-gallery-asset="u1"]')).not.toBeNull();
    expect(tagsOf('[data-gallery-asset-tags="u1"]')).toEqual(['u1-old']);
    expect(tagsOf('[data-gallery-upload-tags]')).toEqual([]);
    expect(document.body.querySelector('[data-gallery-upload-file]')).toBeNull();

    app.unmount();
    expect(drafts.drafts[uniAsset]).toBeUndefined();
    expect(drafts.drafts[uniUpload]).toBeUndefined();
    expect(drafts.drafts[charAsset1]).toBeDefined();
    expect(drafts.drafts[charUpload]).toBeDefined();
  });

  it('ignores older mirror snapshots for open drafts and refreshes only on revision >= baseline', async () => {
    const a1 = assetFixture('a1', { revision: 3, tags: ['v3'], note: 'v3 note' });
    harness.media.list.mockResolvedValueOnce([a1]);
    const app = mountGallery();
    await settle();
    const drafts = useDraftsStore();
    const key = galleryAssetDraftKey('characters', 'ch1', 'a1');
    expect(drafts.get(key)).toMatchObject({
      revision: 3,
      value: { tags: ['v3'], note: 'v3 note' },
    });

    // A clean draft ignores an older mirror snapshot.
    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 2, tags: ['v2'], note: 'v2 note' }),
    ]);
    await useLibraryStore().loadEntityMedia('characters', 'ch1');
    await settle();
    expect(drafts.get(key)).toMatchObject({
      revision: 3,
      baseline: { tags: ['v3'], note: 'v3 note' },
      value: { tags: ['v3'], note: 'v3 note' },
    });
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['v3']);

    // A dirty draft ignores an older mirror without marking stale.
    setInput('[data-gallery-asset-tags="a1"]', 'local edits');
    await settle();
    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 2, tags: ['v2'], note: 'v2 note' }),
    ]);
    await useLibraryStore().loadEntityMedia('characters', 'ch1');
    await settle();
    expect(drafts.get(key)?.revision).toBe(3);
    expect(drafts.get(key)?.stale).toBe(false);
    expect(drafts.isDirty(key)).toBe(true);
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['local edits']);
    expect(document.body.querySelector('[data-gallery-asset-stale="a1"]')).toBeNull();

    // A newer mirror marks the dirty draft stale while keeping local edits.
    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 4, tags: ['v4'], note: 'v4 note' }),
    ]);
    await useLibraryStore().loadEntityMedia('characters', 'ch1');
    await settle();
    expect(drafts.get(key)?.revision).toBe(3);
    expect(drafts.get(key)?.stale).toBe(true);
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['local edits']);
    expect(q('[data-gallery-asset-stale="a1"]')).not.toBeNull();
    app.unmount();
  });

  it('closes clean upload and asset drafts on unmount and keeps dirty drafts for the leave guard', async () => {
    harness.media.list.mockResolvedValue([assetFixture('a1')]);
    const app = mountGallery();
    await settle();
    const drafts = useDraftsStore();
    const assetKey = galleryAssetDraftKey('characters', 'ch1', 'a1');
    const uploadKey = draftKey('entity_media_upload', 'ch1', 'characters');
    expect(drafts.drafts[assetKey]).toBeDefined();
    expect(drafts.drafts[uploadKey]).toBeDefined();
    app.unmount();
    expect(drafts.drafts[assetKey]).toBeUndefined();
    expect(drafts.drafts[uploadKey]).toBeUndefined();

    harness.media.list.mockResolvedValue([assetFixture('a1')]);
    const dirtyApp = mountGallery();
    await settle();
    const dirtyDrafts = useDraftsStore();
    setInput('[data-gallery-asset-tags="a1"]', 'unmount local');
    setInput('[data-gallery-upload-tags]', 'unmount upload');
    await settle();
    expect(dirtyDrafts.isDirty(assetKey)).toBe(true);
    expect(dirtyDrafts.isDirty(uploadKey)).toBe(true);
    dirtyApp.unmount();
    expect(dirtyDrafts.drafts[assetKey]).toBeDefined();
    expect(dirtyDrafts.isDirty(assetKey)).toBe(true);
    expect(dirtyDrafts.drafts[uploadKey]).toBeDefined();
    expect(dirtyDrafts.isDirty(uploadKey)).toBe(true);
  });

  it('maps upload failures into the upload draft error and clears it on dismiss', async () => {
    const app = mountGallery();
    await settle();
    const upload = app.findComponent(UFileUpload);
    const goodFile = new File(['png-bytes'], 'hero.png', { type: 'image/png' });
    upload.vm.$emit('update:modelValue', goodFile);
    await settle();
    harness.media.upload.mockRejectedValueOnce({
      status: 500,
      code: 'server',
      message: 'upload exploded',
    });
    q<HTMLButtonElement>('[data-gallery-upload-submit]').click();
    await settle();
    const drafts = useDraftsStore();
    const uploadKey = draftKey('entity_media_upload', 'ch1', 'characters');
    expect(drafts.get(uploadKey)?.error?.message).toBe('upload exploded');
    expect(q('[data-gallery-error]').textContent).toContain('upload exploded');
    // The selected file stays available for retry after a failed upload.
    expect(q('[data-gallery-upload-file]').textContent).toContain('hero.png');

    q<HTMLButtonElement>('[data-gallery-error-dismiss]').click();
    await settle();
    expect(drafts.get(uploadKey)?.error).toBeNull();
    expect(document.body.querySelector('[data-gallery-error]')).toBeNull();
    app.unmount();
  });

  it('resolves delete revision from the dirty draft baseline, not a newer mirror, and discards the draft on success', async () => {
    const a1 = assetFixture('a1', { revision: 1, tags: ['old'], note: 'old note' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();
    setInput('[data-gallery-asset-tags="a1"]', 'local edits');
    await settle();
    const assetKey = galleryAssetDraftKey('characters', 'ch1', 'a1');
    const drafts = useDraftsStore();
    expect(drafts.isDirty(assetKey)).toBe(true);

    // A newer mirror marks the dirty draft stale while keeping the baseline revision.
    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 2, tags: ['server'], note: 'server note' }),
    ]);
    await useLibraryStore().loadEntityMedia('characters', 'ch1');
    await settle();
    expect(q('[data-gallery-asset-revision]').getAttribute('data-gallery-asset-revision')).toBe('2');
    expect(q('[data-gallery-asset-stale="a1"]')).not.toBeNull();
    expect(drafts.get(assetKey)?.revision).toBe(1);

    q<HTMLButtonElement>('[data-gallery-asset-delete="a1"]').click();
    await settle();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    harness.media.delete.mockResolvedValueOnce({});
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(harness.media.delete).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 1,
    });
    expect(document.body.querySelector('[data-gallery-asset="a1"]')).toBeNull();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
    expect(drafts.drafts[assetKey]).toBeUndefined();
    expect(drafts.hasDirty).toBe(false);
    app.unmount();
  });

  it('uses the refreshed draft revision for a clean asset after a newer mirror loads', async () => {
    const a1 = assetFixture('a1', { revision: 1, tags: ['old'], note: 'old note' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();
    const assetKey = galleryAssetDraftKey('characters', 'ch1', 'a1');
    harness.media.list.mockResolvedValueOnce([
      assetFixture('a1', { revision: 2, tags: ['server'], note: 'server note' }),
    ]);
    await useLibraryStore().loadEntityMedia('characters', 'ch1');
    await settle();
    expect(useDraftsStore().get(assetKey)?.revision).toBe(2);
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['server']);

    q<HTMLButtonElement>('[data-gallery-asset-delete="a1"]').click();
    await settle();
    harness.media.delete.mockResolvedValueOnce({});
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(harness.media.delete).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 2,
    });
    expect(useDraftsStore().drafts[assetKey]).toBeUndefined();
    app.unmount();
  });

  it('disables delete confirm with a reason while the asset draft has an unresolved conflict', async () => {
    const a1 = assetFixture('a1', { revision: 1, tags: ['old'], note: 'old note' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();
    setInput('[data-gallery-asset-tags="a1"]', 'local');
    await settle();
    harness.media.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'media asset revision conflict',
      current: assetFixture('a1', { revision: 4, tags: ['server'], note: 'server note' }),
    });
    q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').click();
    await settle();
    expect(q('[data-gallery-asset-conflict="a1"]')).not.toBeNull();

    q<HTMLButtonElement>('[data-gallery-asset-delete="a1"]').click();
    await settle();
    expect(q('[data-confirm-dialog-reason]').textContent).toContain('conflict');
    expect(q<HTMLButtonElement>('[data-confirm-dialog-confirm]').disabled).toBe(true);
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await settle();
    expect(harness.media.delete).not.toHaveBeenCalled();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    q<HTMLButtonElement>('[data-confirm-dialog-cancel]').click();
    await settle();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
    expect(q('[data-gallery-asset="a1"]')).not.toBeNull();
    expect(q('[data-gallery-asset-conflict="a1"]')).not.toBeNull();
    app.unmount();
  });

  it('keeps confirm open with inline error, clears busy, and guards double-confirm on delete failure', async () => {
    const a1 = assetFixture('a1', { revision: 1, tags: ['old'], note: 'old note' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();
    setInput('[data-gallery-asset-tags="a1"]', 'local');
    await settle();
    const assetKey = galleryAssetDraftKey('characters', 'ch1', 'a1');
    const drafts = useDraftsStore();

    q<HTMLButtonElement>('[data-gallery-asset-delete="a1"]').click();
    await settle();
    let rejectDelete!: (reason?: unknown) => void;
    const pendingDelete = new Promise<never>((_resolve, reject) => {
      rejectDelete = reject;
    });
    harness.media.delete.mockReturnValueOnce(pendingDelete);
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]').click();
    await flushPromises();
    expect(harness.media.delete).toHaveBeenCalledTimes(1);
    const busyConfirm = q<HTMLButtonElement>('[data-confirm-dialog-confirm]');
    expect(busyConfirm.disabled).toBe(true);
    expect(busyConfirm.getAttribute('aria-busy')).toBe('true');
    expect(q<HTMLButtonElement>('[data-confirm-dialog-cancel]').disabled).toBe(true);
    busyConfirm.click();
    q<HTMLButtonElement>('[data-confirm-dialog-cancel]').click();
    await flushPromises();
    expect(harness.media.delete).toHaveBeenCalledTimes(1);
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();

    rejectDelete({
      status: 500,
      code: 'server',
      message: 'delete exploded',
      request_id: 'req-7',
    });
    await settle();
    expect(q('[data-confirm-dialog-confirm]')).not.toBeNull();
    expect(q<HTMLButtonElement>('[data-confirm-dialog-confirm]').disabled).toBe(false);
    const dialogAlert = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(dialogAlert?.textContent).toContain('delete exploded');
    expect(dialogAlert?.textContent).toContain('req-7');
    expect(q('[data-gallery-asset="a1"]')).not.toBeNull();
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['local']);
    expect(drafts.drafts[assetKey]).toBeDefined();
    expect(drafts.isDirty(assetKey)).toBe(true);
    expect(q('[data-gallery-error]').textContent).toContain('delete exploded');

    // Cancel closes only the confirm and keeps the dirty draft for retry.
    q<HTMLButtonElement>('[data-confirm-dialog-cancel]').click();
    await settle();
    expect(document.body.querySelector('[data-confirm-dialog-confirm]')).toBeNull();
    expect(drafts.drafts[assetKey]).toBeDefined();
    expect(drafts.isDirty(assetKey)).toBe(true);
    app.unmount();
  });

  it('shows an accessible thumbnail placeholder on image load error and retries on demand', async () => {
    const a1 = assetFixture('a1', { note: '' });
    const a2 = assetFixture('a2', { note: 'second shot' });
    harness.media.list.mockResolvedValue([a1, a2]);
    const app = mountGallery();
    await settle();
    const firstThumb = q<HTMLImageElement>('[data-gallery-asset-thumb="a1"]');
    expect(firstThumb.getAttribute('alt')).toBe('Gallery asset a1');
    expect(firstThumb.getAttribute('src')).toBe('/characters/ch1/media/a1/bytes');
    expect(q<HTMLImageElement>('[data-gallery-asset-thumb="a2"]').getAttribute('alt')).toBe(
      'second shot',
    );

    firstThumb.dispatchEvent(new Event('error'));
    await settle();
    expect(document.body.querySelector('[data-gallery-asset-thumb="a1"]')).toBeNull();
    const fallback = q('[data-gallery-asset-thumb-fallback="a1"]');
    expect(fallback.getAttribute('role')).toBe('img');
    expect(fallback.getAttribute('aria-label')).toContain('Gallery asset a1');
    expect(fallback.getAttribute('aria-label')).toContain('image unavailable');
    expect(fallback.textContent).toContain('Image unavailable');
    expect(q('[data-gallery-asset-thumb="a2"]')).not.toBeNull();

    q<HTMLButtonElement>('[data-gallery-asset-thumb-retry="a1"]').click();
    await settle();
    expect(document.body.querySelector('[data-gallery-asset-thumb-fallback="a1"]')).toBeNull();
    const retried = q<HTMLImageElement>('[data-gallery-asset-thumb="a1"]');
    expect(retried.getAttribute('src')).toBe('/characters/ch1/media/a1/bytes');
    retried.dispatchEvent(new Event('error'));
    await settle();
    expect(q('[data-gallery-asset-thumb-fallback="a1"]')).not.toBeNull();
    app.unmount();
  });

  it('edits asset tags through TagListInput and the shared parser, preserving add/remove/save/dirty', async () => {
    const a1 = assetFixture('a1', { tags: ['hero'], note: 'first' });
    harness.media.list.mockResolvedValue([a1]);
    const app = mountGallery();
    await settle();
    const assetKey = galleryAssetDraftKey('characters', 'ch1', 'a1');
    const drafts = useDraftsStore();
    expect(app.findAllComponents(TagListInput)).toHaveLength(2);
    expect(drafts.get<GalleryAssetDraftValue>(assetKey)?.value.tags).toEqual(['hero']);
    expect(q('[data-gallery-upload-tags]').getAttribute('aria-label')).toBe('Upload tags');
    const assetTags = q<HTMLTextAreaElement>('[data-gallery-asset-tags="a1"]');
    expect(assetTags.getAttribute('aria-label')).toBe('Tags for picture 1');
    expect(tagsOf('[data-gallery-asset-tags="a1"]')).toEqual(['hero']);

    setInput('[data-gallery-asset-tags="a1"]', 'alpha, beta\nALPHA, alpha, ');
    await settle();
    expect(drafts.get<GalleryAssetDraftValue>(assetKey)?.value.tags).toEqual(['alpha', 'beta', 'ALPHA']);
    expect(drafts.isDirty(assetKey)).toBe(true);
    expect(q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').disabled).toBe(false);
    harness.media.update.mockResolvedValueOnce(
      assetFixture('a1', { revision: 2, tags: ['alpha', 'beta', 'ALPHA'], note: 'first' }),
    );
    q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').click();
    await settle();
    expect(harness.media.update).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 1,
      short_id: 'hero-a1',
      tags: ['alpha', 'beta', 'ALPHA'],
      note: 'first',
    });
    expect(drafts.get<GalleryAssetDraftValue>(assetKey)?.value.tags).toEqual(['alpha', 'beta', 'ALPHA']);
    expect(drafts.isDirty(assetKey)).toBe(false);

    setInput('[data-gallery-asset-tags="a1"]', 'beta');
    await settle();
    expect(drafts.get<GalleryAssetDraftValue>(assetKey)?.value.tags).toEqual(['beta']);
    expect(drafts.isDirty(assetKey)).toBe(true);
    harness.media.update.mockResolvedValueOnce(
      assetFixture('a1', { revision: 3, tags: ['beta'], note: 'first' }),
    );
    q<HTMLButtonElement>('[data-gallery-asset-save="a1"]').click();
    await settle();
    expect(harness.media.update).toHaveBeenLastCalledWith('characters', 'ch1', 'a1', {
      expected_revision: 2,
      short_id: 'hero-a1',
      tags: ['beta'],
      note: 'first',
    });
    expect(drafts.get<GalleryAssetDraftValue>(assetKey)?.value.tags).toEqual(['beta']);
    expect(drafts.isDirty(assetKey)).toBe(false);
    app.unmount();
  });

  it('derives gallery entity labels via entityDisplayName with label and id fallbacks', async () => {
    async function checkLabel(
      props: {
        entityId?: string;
        entityLabel?: string;
        entity?: { name?: unknown; display_name?: unknown } | null;
      },
      expected: string,
      expectedInitials: string,
    ): Promise<void> {
      document.body.innerHTML = '';
      const app = mountGallery(props);
      await settle();
      expect(q('[data-gallery-entity-label]').textContent?.trim()).toBe(expected);
      expect(q('[data-gallery-avatar]').textContent?.trim()).toBe(expectedInitials);
      app.unmount();
    }

    const entity = { name: '7L7_Mara Vell' };
    expect(entityDisplayName(entity)).toBe('Mara Vell');
    await checkLabel(
      { entityId: 'ch1', entityLabel: 'Fallback', entity },
      entityDisplayName(entity),
      'MV',
    );
    await checkLabel(
      { entityId: 'ch1', entityLabel: 'Fallback', entity: { name: '7L7_Mara', display_name: ' Display Hero ' } },
      'Display Hero',
      'DH',
    );
    await checkLabel(
      { entityId: 'ch1', entityLabel: 'Fallback Name', entity: { name: '   ' } },
      'Fallback Name',
      'FN',
    );
    await checkLabel({ entityId: 'ch1', entityLabel: '', entity: null }, 'ch1', 'CH');
  });
});

describe('EntityGallery bulk actions', () => {
  beforeEach(() => resetSyncHarness());

  it('uploads several pictures in one call with shared tags', async () => {
    harness.media.list.mockResolvedValue([]);
    const app = mountGallery();
    await settle();
    const files = [
      new File(['a'], 'a.png', { type: 'image/png' }),
      new File(['b'], 'b.png', { type: 'image/png' }),
    ];
    app.findComponent(UFileUpload).vm.$emit('update:modelValue', files);
    await settle();
    expect(q('[data-gallery-upload-file]').textContent).toContain('2 images');
    setInput('[data-gallery-upload-tags]', 'cast');
    harness.media.bulkUpload.mockResolvedValueOnce([assetFixture('a1'), assetFixture('a2')]);
    await settle();
    q<HTMLButtonElement>('[data-gallery-upload-submit]').click();
    await settle();
    expect(harness.media.bulkUpload).toHaveBeenCalledWith('characters', 'ch1', {
      files,
      tags: ['cast'],
      note: '',
    });
    expect(harness.media.upload).not.toHaveBeenCalled();
    expect(q('[data-gallery-asset="a2"]')).not.toBeNull();
  });

  it('tags selected pictures, saves a tag set, and reorders', async () => {
    harness.media.list.mockResolvedValue([assetFixture('a1'), assetFixture('a2')]);
    const app = mountGallery();
    await settle();
    expect(document.body.querySelector('[data-gallery-tag-bar]')).toBeNull();

    q<HTMLButtonElement>('[data-gallery-asset-select="a2"]').click();
    await settle();
    setInput('[data-gallery-bulk-tags]', 'smile');
    harness.media.tags.mockResolvedValueOnce([
      assetFixture('a2', { tags: ['hero', 'smile'], revision: 2 }),
    ]);
    await settle();
    q<HTMLButtonElement>('[data-gallery-bulk-add]').click();
    await settle();
    expect(harness.media.tags).toHaveBeenCalledWith('characters', 'ch1', {
      asset_ids: ['a2'],
      add: ['smile'],
    });

    setInput('[data-gallery-bulk-tags]', 'x, y');
    const name = document.body.querySelector<HTMLInputElement>(
      '[data-gallery-tag-bar] [data-tag-set-name] input, [data-gallery-tag-bar] input[data-tag-set-name]',
    )!;
    name.value = 'Pair';
    name.dispatchEvent(new Event('input'));
    await settle();
    q<HTMLButtonElement>('[data-gallery-tag-bar] [data-tag-set-save]').click();
    await settle();
    expect(harness.writeUiStateValue.mock.calls[0]?.[1]).toEqual([
      { name: 'Pair', tags: ['x', 'y'] },
    ]);

    harness.media.reorder.mockResolvedValueOnce([assetFixture('a2'), assetFixture('a1')]);
    q('[data-gallery-asset="a1"] [data-drag-grip]').dispatchEvent(
      new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }),
    );
    await settle();
    expect(harness.media.reorder).toHaveBeenCalledWith('characters', 'ch1', {
      asset_ids: ['a2', 'a1'],
    });
    const order = [...document.body.querySelectorAll('[data-gallery-asset-id]')].map((node) =>
      node.getAttribute('data-gallery-asset-id'),
    );
    expect(order).toEqual(['a2', 'a1']);
    app.unmount();
  });
});
