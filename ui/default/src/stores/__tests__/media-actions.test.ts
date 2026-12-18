import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type { ChatImageResponse } from '../../contracts/wire.generated';

// Focused media store test: mocked sync facade + mocked chat store expose the
// row revision used for CAS, 409 resync, and local pruning of inspector/lightbox.

interface MockChat {
  activeChatId: string | null;
  images: ChatImageResponse[];
  resyncChat: ReturnType<typeof vi.fn>;
  openChat: ReturnType<typeof vi.fn>;
  regenerateImage: ReturnType<typeof vi.fn>;
}

interface MockSync {
  media: Record<string, ReturnType<typeof vi.fn>>;
  chats: Record<string, ReturnType<typeof vi.fn>>;
  characterImage: ReturnType<typeof vi.fn>;
  universeImage: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => ({
  chat: null as unknown as MockChat,
  sync: null as unknown as MockSync,
}));

vi.mock('../chat', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    activeChatId: 'c1',
    images: [] as ChatImageResponse[],
    resyncChat: vi.fn(async () => null),
    openChat: vi.fn(async () => null),
    regenerateImage: vi.fn(async () => ({ ok: true, value: 'mk' })),
  });
  h.chat = chat as unknown as MockChat;
  return { useChatStore: () => chat };
});

vi.mock('@/sync', async () => {
  const { of } = await import('rxjs');
  const status = {
    state: 'authenticated',
    capabilities: null,
    authStatus: null,
    account: null,
    authMode: 'single',
    hasAccounts: true,
    setupAllowed: false,
    needsSetup: false,
    error: null,
    online: true,
    updatedAt: 1,
  };
  const mock = () => vi.fn();
  const sync = {
    status$: of(status),
    media: { list: mock(), upload: mock(), uploadRaw: mock(), update: mock(), delete: mock() },
    chats: {
      updateImage: mock(),
      deleteImage: mock(),
      deleteImageGroup: mock(),
      moveImage: mock(),
      reanchorImage: mock(),
    },
    characterImage: mock(),
    universeImage: mock(),
  };
  h.sync = sync as unknown as MockSync;
  return { sync };
});

import { useMediaStore } from '../media';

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

describe('media store image row actions', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
    h.chat.activeChatId = 'c1';
    h.chat.images = [];
    h.chat.resyncChat.mockResolvedValue(null);
  });

  it('routes entity image generation by kind to the owner actions route and group', async () => {
    const media = useMediaStore();
    h.sync.universeImage.mockResolvedValue({ messageKey: 'mk:universe' });
    h.sync.characterImage.mockResolvedValue({ messageKey: 'mk:character' });

    const universe = await media.generate('universes', 'u1', {
      prompt: 'Realm banner',
      width: 512,
    });
    expect(universe).toEqual({ ok: true, value: 'mk:universe' });
    expect(h.sync.universeImage).toHaveBeenCalledWith(
      'u1',
      { prompt: 'Realm banner', width: 512 },
      { group: 'universe:u1:actions' },
    );
    expect(h.sync.characterImage).not.toHaveBeenCalled();
    expect(media.gallery.busy).toBe(false);
    expect(media.gallery.error).toBeNull();

    const character = await media.generate('characters', 'ch1', {});
    expect(character).toEqual({ ok: true, value: 'mk:character' });
    expect(h.sync.characterImage).toHaveBeenCalledWith(
      'ch1',
      {},
      { group: 'character:ch1:actions' },
    );
  });

  it('updates metadata with the row revision as expected_revision and refreshes the draft', async () => {
    const media = useMediaStore();
    const row = makeImage({
      id: 'img1',
      revision: 7,
      prompt: 'old prompt',
      negative: 'old negative',
      focus: 'old focus',
    });
    h.chat.images = [row];
    media.openInspector(row, 'c1');
    media.setInspectorField('prompt', 'new prompt');

    const updated = {
      ...row,
      prompt: 'new prompt',
      negative: 'new negative',
      focus: 'new focus',
      revision: 8,
    };
    h.sync.chats.updateImage.mockResolvedValue(updated);

    const result = await media.updateImage(
      'img1',
      { prompt: 'new prompt', negative: 'new negative', focus: 'new focus' },
      'c1',
    );
    expect(h.sync.chats.updateImage).toHaveBeenCalledWith('c1', 'img1', {
      expected_revision: 7,
      prompt: 'new prompt',
      negative: 'new negative',
      focus: 'new focus',
    });
    expect(result).toEqual({ ok: true, value: updated });
    expect(media.inspector.draft).toMatchObject({
      prompt: 'new prompt',
      negative: 'new negative',
      focus: 'new focus',
    });
    expect(media.inspector.error).toBeNull();
    expect(media.inspector.saving).toBe(false);
  });

  it('records inspector errors and resyncs the chat on a 409 conflict', async () => {
    const media = useMediaStore();
    const row = makeImage({ id: 'img1', revision: 3 });
    h.chat.images = [row];
    media.openInspector(row, 'c1');
    h.sync.chats.updateImage.mockRejectedValue({
      status: 409,
      code: 'conflict',
      message: 'chat image revision conflict',
      current: { ...row, revision: 4 },
    });

    const result = await media.updateImage('img1', { prompt: 'stale' }, 'c1');
    expect(result.ok).toBe(false);
    expect(media.inspector.error).toMatchObject({
      status: 409,
      code: 'conflict',
      message: 'chat image revision conflict',
    });
    expect(h.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(media.inspector.saving).toBe(false);

    media.clearInspectorError();
    expect(media.inspector.error).toBeNull();
  });

  it('reports a target error without calling the server for a missing image row', async () => {
    const media = useMediaStore();
    const result = await media.updateImage('missing', { prompt: 'x' }, 'c1');
    expect(result.ok).toBe(false);
    expect(h.sync.chats.updateImage).not.toHaveBeenCalled();
    expect(media.inspector.error?.code).toBe('not_found');
  });

  it('applies and detaches the anchor with row revision CAS', async () => {
    const media = useMediaStore();
    const row = makeImage({ id: 'img1', revision: 2, anchor_turn_id: null });
    h.chat.images = [row];
    media.openInspector(row, 'c1');

    const anchored = { ...row, anchor_turn_id: 'r5', revision: 3 };
    h.sync.chats.reanchorImage.mockResolvedValueOnce(anchored);
    const applied = await media.reanchorImage('img1', ' r5 ', 'c1');
    expect(h.sync.chats.reanchorImage).toHaveBeenCalledWith('c1', 'img1', {
      expected_revision: 2,
      anchor_turn_id: 'r5',
    });
    expect(applied).toEqual({ ok: true, value: anchored });
    expect(media.inspector.draft.anchor_turn_id).toBe('r5');

    h.chat.images = [anchored];
    const detached = { ...anchored, anchor_turn_id: null, revision: 4 };
    h.sync.chats.reanchorImage.mockResolvedValueOnce(detached);
    const result = await media.reanchorImage('img1', null, 'c1');
    expect(h.sync.chats.reanchorImage).toHaveBeenLastCalledWith('c1', 'img1', {
      expected_revision: 3,
      anchor_turn_id: null,
    });
    expect(result).toEqual({ ok: true, value: detached });
    expect(media.inspector.draft.anchor_turn_id).toBeNull();
  });

  it('moves an image relative to neighbors with row revision CAS', async () => {
    const media = useMediaStore();
    const row = makeImage({ id: 'img1', revision: 4, position: 2000 });
    h.chat.images = [row];
    const moved = { ...row, position: 500, revision: 5 };
    h.sync.chats.moveImage.mockResolvedValue(moved);

    const result = await media.moveImage(
      'img1',
      {
        before: { kind: 'row', id: 'r1' },
        after: { kind: 'image', id: 'img2' },
      },
      'c1',
    );
    expect(h.sync.chats.moveImage).toHaveBeenCalledWith('c1', 'img1', {
      expected_revision: 4,
      before: { kind: 'row', id: 'r1' },
      after: { kind: 'image', id: 'img2' },
    });
    expect(result).toEqual({ ok: true, value: moved });
  });

  it('deletes a single image with the explicit revision and prunes inspector + lightbox', async () => {
    const media = useMediaStore();
    const img1 = makeImage({ id: 'img1', position: 0, revision: 1 });
    const img2 = makeImage({ id: 'img2', position: 1000, revision: 2 });
    const img3 = makeImage({ id: 'img3', position: 2000, revision: 3 });
    h.chat.images = [img1, img2, img3];
    media.openLightbox([img1, img2, img3], 1);
    media.openInspector(img2, 'c1');
    h.sync.chats.deleteImage.mockResolvedValue({});

    const result = await media.deleteImage('img2', 2, 'c1');
    expect(h.sync.chats.deleteImage).toHaveBeenCalledWith('c1', 'img2', {
      expected_revision: 2,
    });
    expect(result).toEqual({ ok: true, value: 'img2' });
    expect(media.inspector.open).toBe(false);
    expect(media.inspector.imageId).toBeNull();
    expect(media.lightbox.open).toBe(true);
    expect(media.lightbox.images.map((entry) => entry.id)).toEqual(['img1', 'img3']);
    expect(media.lightbox.index).toBe(1);
  });

  it('keeps the inspector and lightbox intact when a delete conflicts', async () => {
    const media = useMediaStore();
    const img1 = makeImage({ id: 'img1', revision: 1 });
    const img2 = makeImage({ id: 'img2', revision: 1 });
    h.chat.images = [img1, img2];
    media.openLightbox([img1, img2], 0);
    media.openInspector(img1, 'c1');
    h.sync.chats.deleteImage.mockRejectedValue({
      status: 409,
      code: 'conflict',
      message: 'chat image revision conflict',
    });

    const result = await media.deleteImage('img1', 1, 'c1');
    expect(result.ok).toBe(false);
    expect(media.inspector.open).toBe(true);
    expect(media.inspector.error?.status).toBe(409);
    expect(media.lightbox.images.map((entry) => entry.id)).toEqual(['img1', 'img2']);
    expect(h.chat.resyncChat).toHaveBeenCalledTimes(1);
  });

  it('deletes a variant group and prunes every returned deleted id', async () => {
    const media = useMediaStore();
    const root = makeImage({ id: 'root', position: 0 });
    const v1 = makeImage({ id: 'v1', position: 1000, variant_of: 'root' });
    const v2 = makeImage({ id: 'v2', position: 2000, variant_of: 'root' });
    const other = makeImage({ id: 'other', position: 3000 });
    h.chat.images = [root, v1, v2, other];
    media.openLightbox([root, v1, v2, other], 1);
    media.setZoom(3);
    media.openInspector(v1, 'c1');
    h.sync.chats.deleteImageGroup.mockResolvedValue({ deleted_ids: ['root', 'v1', 'v2'] });

    const result = await media.deleteImageGroup('v1', 1, 'c1');
    expect(h.sync.chats.deleteImageGroup).toHaveBeenCalledWith('c1', 'v1', {
      expected_revision: 1,
    });
    expect(result).toEqual({ ok: true, value: ['root', 'v1', 'v2'] });
    expect(media.inspector.open).toBe(false);
    expect(media.lightbox.open).toBe(true);
    expect(media.lightbox.images.map((entry) => entry.id)).toEqual(['other']);
    expect(media.lightbox.index).toBe(0);
    expect(media.lightbox.zoom).toBe(1);
  });
});
