import { nextTick, reactive } from 'vue';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import { Subject } from 'rxjs';

const mocks = vi.hoisted(() => ({
  chat: {} as any,
  progress: undefined as any,
  draftMessage: vi.fn(),
  stopAction: vi.fn(async () => undefined),
  discardFailed: vi.fn(async () => true),
}));

vi.mock('@/sync', () => ({
  sync: {
    draftMessage: mocks.draftMessage,
    stopAction: mocks.stopAction,
    discardFailed: mocks.discardFailed,
    observeAction: () => mocks.progress,
  },
}));
vi.mock('../chat', () => ({ useChatStore: () => mocks.chat }));

import { useMessageDraftStore } from '../messageDraft';

const flush = async () => {
  for (let i = 0; i < 5; i += 1) await Promise.resolve();
};
const written = (text: string) => ({
  row: { state: 'done', result: { kind: 'done' } },
  job: { artifacts: [{ kind: 'draft', row: { text } }] },
});

beforeEach(() => {
  setActivePinia(createPinia());
  vi.clearAllMocks();
  mocks.progress = new Subject();
  mocks.draftMessage.mockResolvedValue({ messageKey: 'm1' });
  mocks.chat = reactive({
    activeChatId: 'c1',
    draftText: 'look at the door',
    isGenerating: false,
    sendState: 'text',
    sendDisabledReason: null,
    lastReplyRequest: null,
    setDraft(text: string) {
      this.draftText = text;
    },
  });
});

describe('drafting the next message', () => {
  it('puts the draft in the box and keeps the typed text one click away', async () => {
    const draft = useMessageDraftStore();
    draft.start();
    await flush();
    expect(mocks.draftMessage).toHaveBeenCalledWith('c1', 'look at the door');
    mocks.progress.next({ row: { state: 'inflight' } });
    expect(draft.writing).toBe(true);
    mocks.progress.next(written('I study the door.'));
    expect(draft.writing).toBe(false);
    expect(mocks.chat.draftText).toBe('I study the door.');
    expect(draft.other).toEqual({ text: 'look at the door', of: 'user' });

    draft.swap();
    expect(mocks.chat.draftText).toBe('look at the door');
    expect(draft.other).toEqual({ text: 'I study the door.', of: 'model' });
    draft.swap();
    expect(mocks.chat.draftText).toBe('I study the door.');
  });

  it('keeps the exact original through repeated drafts until dismissed', async () => {
    const draft = useMessageDraftStore();
    const original = '  My paragraph.\nSecond line.  ';
    mocks.chat.draftText = original;
    for (const text of ['First', 'Second']) {
      draft.start();
      await flush();
      mocks.progress.next(written(text));
      expect(mocks.chat.draftText).toBe(text);
    }
    draft.swap();
    expect(mocks.chat.draftText).toBe(original);
    expect(draft.other?.text).toBe('Second');
    draft.dropOther();
    expect(draft.other).toBeNull();
  });

  it('keeps what the user wrote between two drafts, and the text before it', async () => {
    const draft = useMessageDraftStore();
    draft.start();
    await flush();
    mocks.progress.next(written('First'));
    mocks.chat.draftText = 'A new paragraph of mine';
    draft.start();
    await flush();
    mocks.progress.next(written('Second'));
    const seen: string[] = [];
    for (let i = 0; i < 3; i++) {
      draft.swap();
      seen.push(mocks.chat.draftText);
    }
    expect(seen).toEqual(['A new paragraph of mine', 'look at the door', 'Second']);
  });

  it('keeps what was typed during a second draft when that draft is used', async () => {
    const draft = useMessageDraftStore();
    draft.start();
    await flush();
    mocks.progress.next(written('First'));
    draft.start();
    await flush();
    mocks.chat.draftText = 'typed meanwhile';
    mocks.progress.next(written('Second'));
    draft.swap();
    expect(mocks.chat.draftText).toBe('Second');
    draft.swap();
    expect(mocks.chat.draftText).toBe('look at the door');
    draft.swap();
    expect(mocks.chat.draftText).toBe('typed meanwhile');
  });

  it('offers the draft instead of replacing what was typed meanwhile', async () => {
    const draft = useMessageDraftStore();
    draft.start();
    await flush();
    mocks.chat.draftText = 'look at the door and knock';
    mocks.progress.next(written('I study the door.'));
    expect(mocks.chat.draftText).toBe('look at the door and knock');
    expect(draft.other).toEqual({ text: 'I study the door.', of: 'model' });
  });

  it('reports a refused draft and takes it out of the queue', async () => {
    const draft = useMessageDraftStore();
    draft.start();
    await flush();
    mocks.progress.next({ row: { state: 'failed', seq: 7, error: { message: 'busy', status: 409 } } });
    expect(draft.error).toBe('busy');
    expect(mocks.discardFailed).toHaveBeenCalledWith(7);
    expect(mocks.chat.draftText).toBe('look at the door');
  });

  it('stops by name, also when the chat is left or a message is sent', async () => {
    const draft = useMessageDraftStore();
    draft.start();
    await flush();
    draft.stop();
    expect(mocks.stopAction).toHaveBeenCalledWith('c1', 'm1');
    mocks.progress.next(written('late'));
    expect(mocks.chat.draftText).toBe('look at the door');

    draft.start();
    await flush();
    mocks.chat.lastReplyRequest = { chatId: 'c1', messageKey: 's1' };
    await nextTick();
    expect(draft.writing).toBe(false);

    draft.start();
    await flush();
    mocks.chat.activeChatId = 'c2';
    await nextTick();
    expect(draft.writing).toBe(false);
    expect(mocks.stopAction).toHaveBeenCalledTimes(3);
  });

  it('waits for a running reply', () => {
    mocks.chat.isGenerating = true;
    const draft = useMessageDraftStore();
    draft.start();
    expect(draft.blockedReason).toBeTruthy();
    expect(mocks.draftMessage).not.toHaveBeenCalled();
  });
});
