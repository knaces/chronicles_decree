// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { enableAutoUnmount } from '@vue/test-utils';
import type { QuickReply } from '@/contracts/wire.generated';

vi.mock('@/sync', async () => (await import('../../__tests__/sync-harness')).createSyncModule());

import QuickRepliesEditor from '../QuickRepliesEditor.vue';
import {
  clickButton,
  mountEditor,
  query,
  setInput,
  settle,
} from './editor-test-utils';
import { harness, resetSyncHarness } from '../../__tests__/sync-harness';
import { useDraftsStore } from '@/stores';

enableAutoUnmount(afterEach);

function replyFixture(overrides: Partial<QuickReply> = {}): QuickReply {
  return {
    id: 'q1',
    name: 'greet',
    display_name: 'Greet',
    shortcut: '/greet',
    text: 'Hello there',
    category: 'social',
    scope: [],
    position: 0,
    created_by: 'admin',
    version: '1.0',
    tags: ['intro'],
    created_at: 1,
    updated_at: 1,
    revision: 1,
    ...overrides,
  };
}

function context(entityId = 'q1') {
  return { surfaceId: 'library.editor', entityKind: 'quick_reply', entityId };
}

beforeEach(() => {
  resetSyncHarness();
  document.body.innerHTML = '';
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('QuickRepliesEditor', () => {
  it('validates shortcut UX rules inline (syntax, reserved, duplicate) and saves the strict server fields only', async () => {
    harness.library.quickReplies.list.mockResolvedValueOnce([
      replyFixture({ scope: ['narrative'] }),
      replyFixture({ id: 'q2', name: 'other', shortcut: '/other', position: 1 }),
    ]);
    const { app } = mountEditor(QuickRepliesEditor, context());
    await settle();

    expect(query('[data-quickreply-editor]').getAttribute('data-quickreply-id')).toBe('q1');
    expect(query<HTMLInputElement>('[data-quickreply-name]').value).toBe('Greet');
    expect(query<HTMLInputElement>('[data-quickreply-shortcut]').value).toBe('/greet');
    expect(useDraftsStore().get('quick_reply:q1')?.value).toEqual({
      name: 'Greet',
      shortcut: '/greet',
      text: 'Hello there',
      category: 'social',
      scope: ['narrative'],
      created_by: 'admin',
      version: '1.0',
      tags: ['intro'],
    });
    expect(query('[data-quickreply-style]').textContent).toContain('Narrative');
    // No invented kind/insert/send/commands fields exist on the form.
    expect(document.body.querySelector('[data-quickreply-kind]')).toBeNull();

    // Syntax error.
    setInput('[data-quickreply-shortcut]', '/bad name');
    await settle();
    expect(query('[data-quickreply-field-error="shortcut"]').textContent).toContain(
      'letters, digits, _ and -',
    );
    expect(query<HTMLButtonElement>('[data-footer-save]').disabled).toBe(true);

    // Reserved command name.
    setInput('[data-quickreply-shortcut]', '/DB');
    await settle();
    expect(query('[data-quickreply-field-error="shortcut"]').textContent).toContain(
      'reserved command name',
    );

    // Case-insensitive duplicate against the other reply.
    setInput('[data-quickreply-shortcut]', 'OTHER');
    await settle();
    expect(query('[data-quickreply-field-error="shortcut"]').textContent).toContain(
      'already uses this shortcut',
    );

    // Valid input normalizes lowercase + leading slash; empty shortcut is allowed.
    setInput('[data-quickreply-shortcut]', 'Hi_There');
    await settle();
    expect(document.body.querySelector('[data-quickreply-field-error="shortcut"]')).toBeNull();
    expect(query('[data-quickreply-shortcut-preview]').textContent).toContain('/hi_there');

    setInput('[data-quickreply-name]', '  greet-next  ');
    setInput('[data-quickreply-text]', '  New text  ');
    setInput('[data-quickreply-category]', '  utility ');
    setInput('[data-quickreply-tags]', 'x, y\nx');
    setInput('[data-quickreply-created-by]', 'editor');
    setInput('[data-quickreply-version]', '2.0');
    await settle();

    harness.library.quickReplies.update.mockResolvedValueOnce(
      replyFixture({
        name: 'greet-next',
        shortcut: '/hi_there',
        text: 'New text',
        category: 'utility',
        tags: ['x', 'y'],
        created_by: 'editor',
        version: '2.0',
        revision: 2,
      }),
    );
    clickButton('[data-footer-save]');
    await settle();
    expect(harness.library.quickReplies.update).toHaveBeenCalledWith('q1', {
      expected_revision: 1,
      name: 'greet-next',
      shortcut: '/hi_there',
      text: 'New text',
      category: 'utility',
      scope: ['narrative'],
      created_by: 'editor',
      version: '2.0',
      tags: ['x', 'y'],
    });
    expect(useDraftsStore().get('quick_reply:q1')).toMatchObject({ revision: 2 });
    expect(useDraftsStore().isDirty('quick_reply:q1')).toBe(false);

    // Empty shortcut clears it (allowed) and sends ''.
    setInput('[data-quickreply-shortcut]', '');
    await settle();
    harness.library.quickReplies.update.mockResolvedValueOnce(
      replyFixture({ name: 'greet-next', shortcut: '', text: 'New text', revision: 3 }),
    );
    clickButton('[data-footer-save]');
    await settle();
    expect(
      (harness.library.quickReplies.update.mock.calls.at(-1) as unknown[])[1],
    ).toMatchObject({ expected_revision: 2, shortcut: '' });
    app.unmount();
  });

  it('maps duplicate shortcut/name server conflicts to inline fields and CAS conflicts to footer actions', async () => {
    // Collection misses the conflicting reply so local validation lets the save reach the server.
    harness.library.quickReplies.list.mockResolvedValueOnce([replyFixture()]);
    const { app } = mountEditor(QuickRepliesEditor, context());
    await settle();

    setInput('[data-quickreply-shortcut]', '/TAKEN');
    await settle();
    harness.library.quickReplies.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'quick reply shortcut "/taken" is already in use',
      current: replyFixture({ id: 'q2', name: 'other', shortcut: '/taken' }),
    });
    clickButton('[data-footer-save]');
    await settle();
    expect(query('[data-quickreply-field-error="shortcut"]').textContent).toContain(
      'already in use',
    );
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get('quick_reply:q1')?.error?.code).toBe('duplicate_shortcut');

    // Same shortcut state, foreign name collision -> duplicate name inline.
    setInput('[data-quickreply-name]', 'taken-name');
    await settle();
    harness.library.quickReplies.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'quick reply "taken-name" already exists',
      current: replyFixture({ id: 'q3', name: 'taken-name', shortcut: '/other' }),
    });
    clickButton('[data-footer-save]');
    await settle();
    expect(query('[data-quickreply-field-error="name"]').textContent).toContain('already exists');
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get('quick_reply:q1')?.error?.code).toBe('duplicate_name');

    // CAS conflict with the same reply id surfaces footer Reload/Overwrite.
    setInput('[data-quickreply-text]', 'Local edit');
    await settle();
    harness.library.quickReplies.update.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'quick reply revision conflict',
      current: replyFixture({
        name: 'greet',
        shortcut: '/greet',
        text: 'Server edit',
        revision: 4,
      }),
    });
    clickButton('[data-footer-save]');
    await settle();
    expect(query('[data-footer-conflict]').textContent).toContain('quick reply revision conflict');
    clickButton('[data-footer-reload]');
    await settle();
    expect(document.body.querySelector('[data-footer-conflict]')).toBeNull();
    expect(useDraftsStore().get('quick_reply:q1')).toMatchObject({
      revision: 4,
      value: { text: 'Server edit' },
    });
    expect(query<HTMLTextAreaElement>('[data-quickreply-text]').value).toBe('Server edit');
    app.unmount();
  });

  it('deletes after confirm using the baseline revision', async () => {
    harness.library.quickReplies.list.mockResolvedValueOnce([replyFixture()]);
    const { app } = mountEditor(QuickRepliesEditor, context());
    await settle();
    clickButton('[data-footer-destructive-action]');
    await settle();
    expect(query('[data-confirm-dialog-confirm]')).not.toBeNull();
    harness.library.quickReplies.delete.mockResolvedValueOnce(true);
    clickButton('[data-confirm-dialog-confirm]');
    await settle();
    expect(harness.library.quickReplies.delete).toHaveBeenCalledWith('q1', {
      expected_revision: 1,
    });
    expect(document.body.querySelector('[data-editor-missing]')?.textContent).toContain(
      'Quick reply was deleted',
    );
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).not.toBeNull();
    expect(document.body.querySelector('[data-editor-missing-retry]')).toBeNull();
    expect(useDraftsStore().get('quick_reply:q1')).toBeUndefined();
    app.unmount();
  });

  it('keeps the delete confirm open with an inline error on failure', async () => {
    harness.library.quickReplies.list.mockResolvedValueOnce([replyFixture()]);
    const { app } = mountEditor(QuickRepliesEditor, context());
    await settle();
    clickButton('[data-footer-destructive-action]');
    await settle();
    expect(query('[data-confirm-dialog-confirm]')).not.toBeNull();

    harness.library.quickReplies.delete.mockRejectedValueOnce({
      status: 409,
      code: 'conflict',
      message: 'quick reply delete conflict',
    });
    clickButton('[data-confirm-dialog-confirm]');
    await settle();

    expect(document.body.querySelector('[role="dialog"]')).not.toBeNull();
    const inlineError = document.body.querySelector('[role="dialog"] [role="alert"]');
    expect(inlineError?.textContent).toContain('quick reply delete conflict');
    expect(document.body.querySelector('[data-editor-missing-deleted="true"]')).toBeNull();
    expect(query('[data-quickreply-editor]').getAttribute('data-quickreply-id')).toBe('q1');
    expect(useDraftsStore().get('quick_reply:q1')).toBeDefined();

    clickButton('[data-confirm-dialog-cancel]');
    await settle();
    expect(document.body.querySelector('[role="dialog"]')).toBeNull();
    app.unmount();
  });
});
