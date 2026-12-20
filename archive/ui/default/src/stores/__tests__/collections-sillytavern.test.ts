import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import type {
  SillyTavernImportResponse,
  SillyTavernPreviewResponse,
} from '../../contracts/wire.generated';

const h = vi.hoisted(() => ({
  preview: null as ReturnType<typeof vi.fn> | null,
  importUpload: null as ReturnType<typeof vi.fn> | null,
}));

vi.mock('@/sync', async () => {
  const { of } = await import('rxjs');
  const preview = vi.fn();
  const importUpload = vi.fn();
  h.preview = preview;
  h.importUpload = importUpload;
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
  return {
    sync: {
      status$: of(status),
      library: {
        sillyTavern: { preview, import: importUpload },
      },
    },
  };
});

import { useCollectionsStore } from '../collections';

function previewResponse(): SillyTavernPreviewResponse {
  return {
    source: { format: 'png', spec: 'v2', kind: 'character_card' },
    display_name: 'Mira',
    canonical_name: '7L7_Mira',
    universe: { name: '7L7_Mira', data: {} },
    lorebook: null,
    existing: [],
    warnings: [],
    unresolved: [],
  };
}

function importResponse(): SillyTavernImportResponse {
  return {
    tally: { added: 1, updated: 0, overwritten: 0, renamed: 0, skipped: 0, duplicate: 0 },
    results: [{ index: 0, action: 'added', name: '7L7_Mira', id: 'u9' }],
    warnings: [],
    unresolved: [],
  };
}

describe('collections store SillyTavern import actions', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    vi.clearAllMocks();
  });

  it('forwards preview bytes, content type and options through the sync facade', async () => {
    const collections = useCollectionsStore();
    const response = previewResponse();
    h.preview!.mockResolvedValue(response);
    const bytes = new Uint8Array([1, 2, 3]).buffer;

    const result = await collections.previewSillyTavern(bytes, 'image/png', {
      mode: 'overwrite',
      lorebook: 'user',
      name: 'Mira Hint',
    });

    expect(result).toEqual(response);
    expect(h.preview).toHaveBeenCalledWith(bytes, 'image/png', {
      mode: 'overwrite',
      lorebook: 'user',
      name: 'Mira Hint',
    });
    expect(collections.libraryError).toBeNull();
  });

  it('forwards import bytes, content type and options and clears prior errors', async () => {
    const collections = useCollectionsStore();
    const response = importResponse();
    h.importUpload!.mockResolvedValue(response);
    collections.libraryError = { message: 'previous failure', code: 'validation' };
    const bytes = new Uint8Array([4, 5]).buffer;

    const result = await collections.importSillyTavern(bytes, 'application/json', {
      mode: 'copy',
      lorebook: 'none',
    });

    expect(result).toEqual(response);
    expect(h.importUpload).toHaveBeenCalledWith(bytes, 'application/json', {
      mode: 'copy',
      lorebook: 'none',
    });
    expect(collections.libraryError).toBeNull();
  });

  it('records libraryError and returns null on preview/import failures', async () => {
    const collections = useCollectionsStore();
    h.preview!.mockRejectedValue({
      message: 'invalid PNG',
      code: 'validation',
      status: 400,
    });
    const failedPreview = await collections.previewSillyTavern(
      new Uint8Array([1]).buffer,
      'image/png',
      { mode: 'skip' },
    );
    expect(failedPreview).toBeNull();
    expect(collections.libraryError?.message).toBe('invalid PNG');
    expect(collections.libraryError?.code).toBe('validation');

    collections.clearLibraryError();
    expect(collections.libraryError).toBeNull();

    h.importUpload!.mockRejectedValue({
      message: 'request body is too large',
      code: 'validation',
      status: 413,
    });
    const failedImport = await collections.importSillyTavern(
      new Uint8Array([1]).buffer,
      'image/png',
      { mode: 'skip', lorebook: 'embedded' },
    );
    expect(failedImport).toBeNull();
    expect(collections.libraryError?.message).toBe('request body is too large');

    h.importUpload!.mockResolvedValue(importResponse());
    const recovered = await collections.importSillyTavern(
      new Uint8Array([1]).buffer,
      'image/png',
      { mode: 'skip', lorebook: 'embedded' },
    );
    expect(recovered).not.toBeNull();
    expect(collections.libraryError).toBeNull();
  });
});
