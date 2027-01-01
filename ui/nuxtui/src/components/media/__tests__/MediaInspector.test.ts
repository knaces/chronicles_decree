// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { h, nextTick } from 'vue';
import { enableAutoUnmount, flushPromises, mount } from '@vue/test-utils';
import UApp from '@nuxt/ui/components/App.vue';
import USelect from '@nuxt/ui/components/Select.vue';
import type { ImageRow, Row, TurnVM } from '@/stores';
import type { SurfaceContext } from '@/surfaces/types';

const mocks = vi.hoisted(() => ({ chat: null as any, media: null as any }));

vi.mock('@/stores', async () => {
  const { reactive } = await import('vue');
  const chat = reactive({
    activeChatId: 'c1' as string | null,
    images: [] as ImageRow[],
    turns: [] as TurnVM[],
    error: null as any,
    lastMediaError: null as any,
    imageError: null as any,
    resyncing: false,
    updateImage: vi.fn(async () => null),
    reanchorImage: vi.fn(async () => null),
    moveImage: vi.fn(async () => null),
    deleteImage: vi.fn(async () => false),
    deleteImageGroup: vi.fn(async () => null),
    regenerateImage: vi.fn(async () => ({ ok: true, value: 'mk' })),
    resyncChat: vi.fn(async () => false),
    clearImageError: vi.fn(),
  });
  const media = reactive({
    lightbox: null as { chatId: string; imageId: string } | null,
    inspector: null as { chatId: string; imageId: string } | null,
    collapsedGroups: {} as Record<string, true>,
    openLightbox: vi.fn(),
    closeLightbox: vi.fn(),
    openInspector: vi.fn(),
    closeInspector: vi.fn(() => {
      media.inspector = null;
    }),
    isGroupCollapsed: vi.fn(() => false),
    toggleGroup: vi.fn(),
  });
  mocks.chat = chat;
  mocks.media = media;
  return { useChatStore: () => chat, useMediaStore: () => media };
});

import MediaInspector from '../MediaInspector.vue';

enableAutoUnmount(afterEach);

const TIMESTAMP = Date.parse('2026-01-01T00:00:00.000Z');

function makeImage(overrides: Partial<ImageRow> & { id: string }): ImageRow {
  return {
    position: 0,
    anchor_turn_id: null,
    cfg: 0,
    created_at: TIMESTAMP,
    error: '',
    focus: 'face',
    height: 512,
    mime: 'image/png',
    model: '',
    negative: 'blurry',
    origin: 'scene',
    prompt: 'Base prompt',
    provider: '',
    revision: 1,
    seed: 0,
    status: 'ready',
    steps: 0,
    updated_at: TIMESTAMP,
    variant_of: '',
    short_id: `picture-${overrides.id ?? 1}`,
    tags: [],
    width: 512,
    ...overrides,
  } as ImageRow;
}

function makeRow(overrides: Partial<Row> & { id: string; position: number }): Row {
  return {
    parent: '',
    role: 'assistant',
    author: 'Aria',
    member_id: '',
    text: `Text ${overrides.id}`,
    origin: '',
    meta: {},
    turn_ordinal: 1,
    created_at: TIMESTAMP,
    updated_at: TIMESTAMP,
    revision: 1,
    ...overrides,
  } as Row;
}

function makeTurns(): TurnVM[] {
  const b1 = makeRow({ id: 'b1', position: 1, role: 'user', text: 'First user message' });
  const r1 = makeRow({ id: 'r1', position: 2, text: 'First reply' });
  const b2 = makeRow({ id: 'b2', position: 5, role: 'user', text: 'Second user message' });
  const r2 = makeRow({ id: 'r2', position: 6, text: 'Second reply' });
  return [
    {
      key: 'turn-a',
      turnOrdinal: 1,
      boundary: b1,
      rows: [b1, r1],
      tailRows: [r1],
      isTail: false,
      orphan: false,
      liveStages: [],
      hasLive: false,
    },
    {
      key: 'turn-b',
      turnOrdinal: 2,
      boundary: b2,
      rows: [b2, r2],
      tailRows: [r2],
      isTail: true,
      orphan: false,
      liveStages: [],
      hasLive: false,
    },
  ];
}

function openTarget(imageId: string): SurfaceContext {
  mocks.media.inspector = { chatId: 'c1', imageId };
  return { surfaceId: 'media.inspector', chatId: 'c1', extra: { image: imageId } };
}

function mountInspector(context: SurfaceContext) {
  return mount(UApp, {
    props: { toaster: null },
    slots: { default: () => h(MediaInspector, { context }) },
    attachTo: document.body,
  });
}

async function flush(): Promise<void> {
  await nextTick();
  await flushPromises();
}

function q<T extends Element = HTMLElement>(selector: string): T | null {
  return document.body.querySelector<T>(selector);
}

function headerClose(): HTMLButtonElement | null {
  return document.body.querySelector<HTMLButtonElement>(
    '[role="dialog"] [data-slot="close"]',
  );
}

function setText(selector: string, value: string): void {
  const el = q<HTMLInputElement | HTMLTextAreaElement>(selector);
  expect(el, selector).not.toBeNull();
  el!.value = value;
  el!.dispatchEvent(new Event('input', { bubbles: true }));
}

function selectAt(app: ReturnType<typeof mountInspector>, index: number) {
  const selects = app.findAllComponents(USelect);
  expect(selects.length).toBeGreaterThan(index);
  return selects[index]!;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.chat.activeChatId = 'c1';
  mocks.chat.images = [];
  mocks.chat.turns = makeTurns();
  mocks.chat.error = null;
  mocks.chat.lastMediaError = null;
  mocks.chat.imageError = null;
  mocks.chat.updateImage = vi.fn(async () => null);
  mocks.chat.reanchorImage = vi.fn(async () => null);
  mocks.chat.moveImage = vi.fn(async () => null);
  mocks.chat.deleteImage = vi.fn(async () => false);
  mocks.chat.deleteImageGroup = vi.fn(async () => null);
  mocks.chat.regenerateImage = vi.fn(async () => ({ ok: true, value: 'mk' }));
  mocks.chat.resyncChat = vi.fn(async () => false);
  mocks.chat.clearImageError = vi.fn(() => {
    mocks.chat.imageError = null;
  });
  mocks.media.lightbox = null;
  mocks.media.inspector = null;
  mocks.media.closeInspector = vi.fn(() => {
    mocks.media.inspector = null;
  });
});

describe('MediaInspector metadata editor', () => {
  it('prefills metadata, saves with revision CAS, and adopts the server echo', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mocks.chat.updateImage = vi.fn(async (id: string, body: any) => {
      const updated = makeImage({
        id,
        revision: body.expected_revision + 1,
        prompt: 'Server normalized',
        negative: body.negative,
        focus: body.focus,
      });
      mocks.chat.images = [updated];
      return updated;
    });
    const app = mountInspector(openTarget('i1'));
    await flush();

    expect((q<HTMLTextAreaElement>('[data-inspector-prompt]')!).value).toBe('Base prompt');
    expect((q<HTMLTextAreaElement>('[data-inspector-negative]')!).value).toBe('blurry');
    expect((q<HTMLTextAreaElement>('[data-inspector-focus]')!).value).toBe('face');
    const save = q<HTMLButtonElement>('[data-inspector-metadata-save]')!;
    expect(save.disabled).toBe(true);
    expect(q('[data-inspector-dirty]')).toBeNull();

    setText('[data-inspector-prompt]', 'New prompt');
    await flush();
    expect(q('[data-inspector-dirty]')?.textContent).toContain('Unsaved changes');
    expect(save.disabled).toBe(false);

    save.click();
    await flush();
    expect(mocks.chat.updateImage).toHaveBeenCalledWith('i1', {
      expected_revision: 1,
      short_id: 'picture-i1',
      tags: [],
      prompt: 'New prompt',
      negative: 'blurry',
      focus: 'face',
    });
    expect((q<HTMLTextAreaElement>('[data-inspector-prompt]')!).value).toBe('Server normalized');
    expect(q('[data-inspector-dirty]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-inspector-metadata-save]')!.disabled).toBe(true);
  });

  it('holds a dirty draft when the image row changes externally, marks stale, and syncs when clean', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    const app = mountInspector(openTarget('i1'));
    await flush();

    // Clean row refresh adopts the new server values.
    mocks.chat.images = [makeImage({ id: 'i1', revision: 2, prompt: 'Server prompt' })];
    await flush();
    expect((q<HTMLTextAreaElement>('[data-inspector-prompt]')!).value).toBe('Server prompt');
    expect(q<HTMLButtonElement>('[data-inspector-metadata-save]')!.disabled).toBe(true);
    expect(q('[data-inspector-stale]')).toBeNull();

    setText('[data-inspector-prompt]', 'My draft');
    await flush();
    expect(q('[data-inspector-dirty]')).not.toBeNull();
    // Unrelated server refresh while dirty does not mark stale.
    mocks.chat.images = [makeImage({ id: 'i1', revision: 3, prompt: 'Server prompt' })];
    await flush();
    expect(q<HTMLTextAreaElement>('[data-inspector-prompt]')!.value).toBe('My draft');
    expect(q('[data-inspector-stale]')).toBeNull();

    // External server change while dirty: draft holds, stale marker + hint show.
    mocks.chat.images = [makeImage({ id: 'i1', revision: 4, prompt: 'External change' })];
    await flush();
    expect(q<HTMLTextAreaElement>('[data-inspector-prompt]')!.value).toBe('My draft');
    expect(q<HTMLButtonElement>('[data-inspector-metadata-save]')!.disabled).toBe(false);
    expect(q('[data-inspector-stale]')?.textContent).toContain('Server changed');
    expect(q('[data-inspector-stale-hint]')?.textContent).toContain(
      'Reload discards local draft.',
    );
  });

  it('explicit Reload adopts the server snapshot, discards local drafts, and re-disables Save', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mountInspector(openTarget('i1'));
    await flush();

    setText('[data-inspector-prompt]', 'My draft');
    await flush();
    mocks.chat.images = [makeImage({ id: 'i1', revision: 2, prompt: 'Server prompt' })];
    await flush();
    expect(q('[data-inspector-stale]')).not.toBeNull();

    let resolveResync!: (value: unknown) => void;
    mocks.chat.resyncChat = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveResync = resolve;
        }),
    );
    const reload = q<HTMLButtonElement>('[data-inspector-server-reload]')!;
    expect(reload.title).toBe('Reload discards local draft');
    reload.click();
    await flush();
    // Awaiting resync: loading indicator visible, draft not yet adopted.
    expect(q('[data-inspector-reloading]')?.textContent).toContain('Reloading image');
    expect(reload.disabled).toBe(true);
    expect((q<HTMLTextAreaElement>('[data-inspector-prompt]')!).value).toBe('My draft');

    resolveResync(true);
    await flush();
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(q('[data-inspector-reloading]')).toBeNull();
    expect((q<HTMLTextAreaElement>('[data-inspector-prompt]')!).value).toBe('Server prompt');
    expect(q('[data-inspector-dirty]')).toBeNull();
    expect(q('[data-inspector-stale]')).toBeNull();
    expect(q('[data-inspector-stale-hint]')).toBeNull();
    expect(q<HTMLButtonElement>('[data-inspector-metadata-save]')!.disabled).toBe(true);
  });

  it('shows inline Reload failure without closing the inspector and recovers on retry', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mountInspector(openTarget('i1'));
    await flush();

    mocks.chat.error = {
      message: 'Reload failed offline',
      code: 'offline',
      requestId: 'req-reload',
    };
    const resyncChat = vi
      .fn()
      .mockResolvedValueOnce(false)
      .mockResolvedValueOnce(true);
    mocks.chat.resyncChat = resyncChat;
    q<HTMLButtonElement>('[data-inspector-server-reload]')!.click();
    await flush();

    const alert = q('[data-inspector-reload-error]');
    expect(alert).not.toBeNull();
    expect(alert?.textContent).toContain('Reload failed offline');
    expect(alert?.textContent).toContain('Code: offline - Request ID: req-reload');
    // Inspector remains open and usable.
    expect(q('[data-media-inspector]')).not.toBeNull();
    expect(q('[data-inspector-server-reload]')).not.toBeNull();
    expect(q('[data-inspector-reloading]')).toBeNull();

    mocks.chat.error = null;
    const serverReload = q<HTMLButtonElement>('[data-inspector-server-reload]')!;
    expect(serverReload.disabled).toBe(false);
    serverReload.click();
    await flush();
    expect(resyncChat).toHaveBeenCalledTimes(2);
    expect(q('[data-inspector-reload-error]')).toBeNull();
  });
});

describe('MediaInspector mutation guards and errors', () => {
  it.each(['queued', 'generating'] as const)(
    'disables mutations with a hint while the image is %s',
    async (status) => {
      mocks.chat.images = [makeImage({ id: 'i1', status })];
      mountInspector(openTarget('i1'));
      await flush();

      expect(q('[data-inspector-disabled-hint]')?.textContent).toContain(
        'Image is still generating - editing is disabled until it finishes.',
      );
      const save = q<HTMLButtonElement>('[data-inspector-metadata-save]')!;
      expect(save.disabled).toBe(true);
      expect(save.title).toContain('still generating');
      expect(q<HTMLTextAreaElement>('[data-inspector-prompt]')!.disabled).toBe(true);
      expect(q<HTMLButtonElement>('[data-inspector-anchor-apply]')!.disabled).toBe(true);
      expect(q<HTMLButtonElement>('[data-inspector-anchor-detach]')!.disabled).toBe(true);
      expect(q<HTMLButtonElement>('[data-inspector-move]')!.disabled).toBe(true);
      expect(q<HTMLButtonElement>('[data-inspector-delete]')!.disabled).toBe(true);
      expect(q<HTMLButtonElement>('[data-inspector-regenerate]')!.disabled).toBe(true);
    },
  );

  it('shows a visible busy hint while a write is in flight', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    let resolveUpdate!: (value: any) => void;
    mocks.chat.updateImage = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveUpdate = resolve;
        }),
    );
    mountInspector(openTarget('i1'));
    await flush();

    setText('[data-inspector-prompt]', 'Busy prompt');
    await flush();
    q<HTMLButtonElement>('[data-inspector-metadata-save]')!.click();
    await flush();

    const hint = q('[data-inspector-disabled-hint]');
    expect(hint?.textContent).toContain('A change is being saved.');
    expect(q<HTMLButtonElement>('[data-inspector-metadata-save]')!.disabled).toBe(true);

    resolveUpdate(makeImage({ id: 'i1', revision: 2, prompt: 'Busy prompt' }));
    await flush();
    expect(q('[data-inspector-disabled-hint]')).toBeNull();
  });

  it('shows chat.imageError with canonical code/request id and awaits Reload on 409 conflict', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    const app = mountInspector(openTarget('i1'));
    await flush();
    expect(mocks.chat.clearImageError).toHaveBeenCalledTimes(1);

    mocks.chat.imageError = {
      message: 'Image changed elsewhere',
      code: 'conflict',
      status: 409,
      requestId: 'req-409',
    };
    await flush();
    const alert = q('[data-inspector-error]');
    expect(alert?.textContent).toContain('Image changed elsewhere');
    expect(alert?.textContent).toContain('Code: conflict - Request ID: req-409');
    let resolveResync!: (value: unknown) => void;
    mocks.chat.resyncChat = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveResync = resolve;
        }),
    );
    const reload = q<HTMLButtonElement>('[data-inspector-reload]');
    expect(reload).not.toBeNull();
    reload!.click();
    await flush();
    expect(mocks.chat.resyncChat).toHaveBeenCalledTimes(1);
    expect(mocks.chat.clearImageError).toHaveBeenCalledTimes(2);
    expect(q('[data-inspector-error]')).toBeNull();
    expect(q('[data-inspector-reloading]')).not.toBeNull();
    resolveResync(true);
    await flush();
    expect(q('[data-inspector-reloading]')).toBeNull();

    mocks.chat.imageError = { message: 'Save failed', code: 'internal', status: 500 };
    await flush();
    expect(q('[data-inspector-error]')?.textContent).toContain('Save failed');
    expect(q('[data-inspector-error]')?.textContent).toContain('Code: internal');
    expect(q('[data-inspector-error]')?.textContent).not.toContain('Request ID:');
    expect(q('[data-inspector-reload]')).toBeNull();

    app.unmount();
    await flush();
    expect(mocks.chat.clearImageError).toHaveBeenCalledTimes(3);
  });
});

describe('MediaInspector anchor and move', () => {
  it('applies a boundary anchor with revision CAS and adopts the echo', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', anchor_turn_id: 'b1' })];
    mocks.chat.reanchorImage = vi.fn(async (id: string, body: any) => {
      const current = mocks.chat.images.find((img: ImageRow) => img.id === id);
      const updated = {
        ...current,
        anchor_turn_id: body.anchor_turn_id,
        revision: body.expected_revision + 1,
      };
      mocks.chat.images = [updated];
      return updated;
    });
    const app = mountInspector(openTarget('i1'));
    await flush();

    expect(q('[data-inspector-anchor-current]')?.textContent).toContain('Turn 1');
    const apply = q<HTMLButtonElement>('[data-inspector-anchor-apply]')!;
    expect(apply.disabled).toBe(true);
    expect(apply.title).toContain('Anchor is unchanged');
    const anchorHint = q('[data-inspector-anchor-hint]');
    expect(anchorHint?.textContent).toContain('Anchor is unchanged.');
    expect(anchorHint?.id).toBeTruthy();
    expect(apply.getAttribute('aria-describedby')).toBe(anchorHint?.id);
    expect(q<HTMLButtonElement>('[data-inspector-anchor-detach]')!.disabled).toBe(false);

    selectAt(app, 0).vm.$emit('update:modelValue', 'b2');
    await flush();
    expect(q('[data-inspector-anchor-hint]')).toBeNull();
    expect(apply.disabled).toBe(false);
    apply.click();
    await flush();
    expect(mocks.chat.reanchorImage).toHaveBeenCalledWith('i1', {
      expected_revision: 1,
      anchor_turn_id: 'b2',
    });
    expect(q('[data-inspector-anchor-current]')?.textContent).toContain('Turn 2');
    expect(q<HTMLButtonElement>('[data-inspector-anchor-apply]')!.disabled).toBe(true);
    expect(q('[data-inspector-anchor-hint]')?.textContent).toContain('Anchor is unchanged.');
  });

  it('detaches the anchor with null', async () => {
    mocks.chat.images = [makeImage({ id: 'i1', anchor_turn_id: 'b1' })];
    mocks.chat.reanchorImage = vi.fn(async (id: string, body: any) => {
      const current = mocks.chat.images.find((img: ImageRow) => img.id === id);
      const updated = {
        ...current,
        anchor_turn_id: body.anchor_turn_id,
        revision: body.expected_revision + 1,
      };
      mocks.chat.images = [updated];
      return updated;
    });
    mountInspector(openTarget('i1'));
    await flush();

    q<HTMLButtonElement>('[data-inspector-anchor-detach]')!.click();
    await flush();
    expect(mocks.chat.reanchorImage).toHaveBeenCalledWith('i1', {
      expected_revision: 1,
      anchor_turn_id: null,
    });
    expect(q('[data-inspector-anchor-current]')?.textContent).toContain('Detached');
    expect(q<HTMLButtonElement>('[data-inspector-anchor-detach]')!.disabled).toBe(true);
  });

  it('moves before an image neighbor or after a row neighbor and clears the selection', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i1', position: 3 }),
      makeImage({ id: 'i2', position: 4, prompt: 'Other image' }),
    ];
    mocks.chat.moveImage = vi.fn(async (id: string, body: any) => {
      const current = mocks.chat.images.find((img: ImageRow) => img.id === id);
      return { ...current, revision: body.expected_revision + 1 };
    });
    const app = mountInspector(openTarget('i1'));
    await flush();

    const move = q<HTMLButtonElement>('[data-inspector-move]')!;
    expect(move.disabled).toBe(true);
    expect(move.title).toContain('Choose a neighbor first');
    const moveHint = q('[data-inspector-move-hint]');
    expect(moveHint?.textContent).toContain('Choose a neighbor first.');
    expect(moveHint?.id).toBeTruthy();
    expect(move.getAttribute('aria-describedby')).toBe(moveHint?.id);

    selectAt(app, 1).vm.$emit('update:modelValue', 'image:i2');
    await flush();
    expect(q('[data-inspector-move-hint]')).toBeNull();
    expect(move.disabled).toBe(false);
    move.click();
    await flush();
    expect(mocks.chat.moveImage).toHaveBeenCalledWith('i1', {
      expected_revision: 1,
      before: { kind: 'image', id: 'i2' },
    });
    expect(q<HTMLButtonElement>('[data-inspector-move]')!.disabled).toBe(true);
    expect(q('[data-inspector-move-hint]')?.textContent).toContain('Choose a neighbor first.');

    selectAt(app, 1).vm.$emit('update:modelValue', 'row:b1');
    selectAt(app, 2).vm.$emit('update:modelValue', 'after');
    await flush();
    q<HTMLButtonElement>('[data-inspector-move]')!.click();
    await flush();
    expect(mocks.chat.moveImage).toHaveBeenLastCalledWith('i1', {
      expected_revision: 1,
      after: { kind: 'row', id: 'b1' },
    });
  });
});

describe('MediaInspector delete confirms', () => {
  it('deletes a single image after confirm, closes the inspector, and cancels cleanly', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mocks.chat.deleteImage = vi.fn(async () => true);
    mountInspector(openTarget('i1'));
    await flush();

    expect(q('[data-inspector-delete]')).not.toBeNull();
    expect(q('[data-inspector-delete-group]')).toBeNull();

    q<HTMLButtonElement>('[data-inspector-delete]')!.click();
    await flush();
    expect(document.body.textContent).toContain('Delete image i1? This cannot be undone.');
    q<HTMLButtonElement>('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(mocks.chat.deleteImage).not.toHaveBeenCalled();
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();

    q<HTMLButtonElement>('[data-inspector-delete]')!.click();
    await flush();
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.chat.deleteImage).toHaveBeenCalledWith('i1', 1);
    expect(mocks.media.closeInspector).toHaveBeenCalledTimes(1);
  });

  it('hides single delete for a root with variants and deletes the group with count confirm', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-var', position: 2, variant_of: 'i-root' }),
    ];
    mocks.chat.deleteImageGroup = vi.fn(async () => ['i-root', 'i-var']);
    mountInspector(openTarget('i-root'));
    await flush();

    expect(q('[data-inspector-delete]')).toBeNull();
    const groupButton = q<HTMLButtonElement>('[data-inspector-delete-group]')!;
    expect(groupButton.textContent).toContain('Delete group (2)');
    groupButton.click();
    await flush();
    expect(document.body.textContent).toContain(
      'Delete all 2 variants of this picture? This cannot be undone.',
    );
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.chat.deleteImageGroup).toHaveBeenCalledWith('i-root', 1);
    expect(mocks.media.closeInspector).toHaveBeenCalledTimes(1);
  });

  it('allows single delete and group delete for a variant member', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-var', position: 2, variant_of: 'i-root' }),
    ];
    mocks.chat.deleteImage = vi.fn(async () => true);
    mountInspector(openTarget('i-var'));
    await flush();

    expect(q('[data-inspector-delete]')).not.toBeNull();
    expect(q('[data-inspector-delete-group]')?.textContent).toContain('Delete group (2)');

    q<HTMLButtonElement>('[data-inspector-delete]')!.click();
    await flush();
    expect(document.body.textContent).toContain('Delete image i-var? This cannot be undone.');
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.chat.deleteImage).toHaveBeenCalledWith('i-var', 1);
    expect(mocks.media.closeInspector).toHaveBeenCalledTimes(1);
  });

  it('keeps the single-delete confirm open with an inline error on failure', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mocks.chat.deleteImage = vi.fn(async () => {
      mocks.chat.imageError = { message: 'image delete blocked', code: 'conflict' };
      return false;
    });
    mountInspector(openTarget('i1'));
    await flush();

    q<HTMLButtonElement>('[data-inspector-delete]')!.click();
    await flush();
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent,
    ).toContain('image delete blocked');
    expect(mocks.media.closeInspector).not.toHaveBeenCalled();
    expect(q('[data-inspector-delete]')).not.toBeNull();
    q<HTMLButtonElement>('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();
  });

  it('keeps the group-delete confirm open with an inline error on failure', async () => {
    mocks.chat.images = [
      makeImage({ id: 'i-root', position: 1 }),
      makeImage({ id: 'i-var', position: 2, variant_of: 'i-root' }),
    ];
    mocks.chat.deleteImageGroup = vi.fn(async () => {
      mocks.chat.imageError = { message: 'group delete blocked', code: 'conflict' };
      return null;
    });
    mountInspector(openTarget('i-root'));
    await flush();

    q<HTMLButtonElement>('[data-inspector-delete-group]')!.click();
    await flush();
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    expect(
      document.body.querySelector('[role="dialog"] [role="alert"]')?.textContent,
    ).toContain('group delete blocked');
    expect(mocks.media.closeInspector).not.toHaveBeenCalled();
    q<HTMLButtonElement>('[data-confirm-dialog-cancel]')!.click();
    await flush();
    expect(q('[data-confirm-dialog-confirm]')).toBeNull();
  });
});

describe('MediaInspector regenerate overrides', () => {
  it('validates numeric overrides and calls image.regenerate with set keys', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mocks.chat.regenerateImage = vi.fn(async () => ({ ok: true, value: 'mk' }));
    mountInspector(openTarget('i1'));
    await flush();

    expect((q<HTMLTextAreaElement>('[data-inspector-regenerate-prompt]')!).value).toBe('Base prompt');
    expect((q<HTMLInputElement>('[data-inspector-regenerate-width]')!).value).toBe('');
    const regenerate = q<HTMLButtonElement>('[data-inspector-regenerate]')!;

    setText('[data-inspector-regenerate-width]', '0');
    await flush();
    regenerate.click();
    await flush();
    expect(mocks.chat.regenerateImage).not.toHaveBeenCalled();
    expect(document.body.textContent).toContain('Width must be a positive whole number');

    setText('[data-inspector-regenerate-width]', '1024');
    setText('[data-inspector-regenerate-height]', '768');
    setText('[data-inspector-regenerate-seed]', '0');
    setText('[data-inspector-regenerate-steps]', '20');
    setText('[data-inspector-regenerate-cfg]', '7.5');
    setText('[data-inspector-regenerate-prompt]', 'New prompt');
    await flush();
    regenerate.click();
    await flush();
    expect(mocks.chat.regenerateImage).toHaveBeenCalledWith('i1', {
      prompt: 'New prompt',
      negative: 'blurry',
      focus: 'face',
      width: 1024,
      height: 768,
      seed: 0,
      steps: 20,
      cfg: 7.5,
    });
    expect(document.body.textContent).not.toContain('Width must be a positive whole number');
    expect(q('[data-inspector-regenerate-error]')).toBeNull();
  });

  it('shows the action failure inline when regenerate is rejected', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mocks.chat.regenerateImage = vi.fn(async () => ({
      ok: false,
      error: { message: 'Action failed', code: 'upstream' },
    }));
    mountInspector(openTarget('i1'));
    await flush();

    q<HTMLButtonElement>('[data-inspector-regenerate]')!.click();
    await flush();
    expect(q('[data-inspector-regenerate-error]')?.textContent).toContain('Action failed');
    expect(mocks.chat.clearImageError).toHaveBeenCalledTimes(2);
  });
});

describe('MediaInspector unavailable states', () => {
  it('asks before closing when something typed is not saved', async () => {
    mocks.chat.images = [makeImage({ id: 'i1' })];
    mountInspector(openTarget('i1'));
    await flush();
    setText('[data-inspector-prompt]', 'New prompt');
    await flush();
    headerClose()!.click();
    await flush();
    expect(mocks.media.closeInspector).not.toHaveBeenCalled();
    q<HTMLButtonElement>('[data-confirm-dialog-confirm]')!.click();
    await flush();
    expect(mocks.media.closeInspector).toHaveBeenCalledTimes(1);
  });

  it('shows a removed-image placeholder closed via the dialog header Close', async () => {
    mocks.chat.images = [];
    mountInspector(openTarget('gone'));
    await flush();

    const placeholder = q('[data-inspector-unavailable]');
    expect(placeholder?.textContent).toContain('This image is no longer available in the loaded chat.');
    expect(placeholder?.querySelector('button')).toBeNull();
    headerClose()!.click();
    await flush();
    expect(mocks.media.closeInspector).toHaveBeenCalledTimes(1);
  });

  it('shows a no-chat placeholder when no chat is resolved and closes via the header', async () => {
    mocks.chat.activeChatId = null;
    mocks.media.inspector = null;
    mountInspector({ surfaceId: 'media.inspector' });
    await flush();

    const placeholder = q('[data-inspector-unavailable]');
    expect(placeholder?.textContent).toContain(
      'No chat is selected for this image.',
    );
    expect(placeholder?.querySelector('button')).toBeNull();
    headerClose()!.click();
    await flush();
    expect(mocks.media.closeInspector).not.toHaveBeenCalled();
  });
});
