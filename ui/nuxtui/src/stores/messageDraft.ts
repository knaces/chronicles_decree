import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive, shallowRef, watch } from 'vue';
import type { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { ActionProgress } from '@/sync';
import { useChatStore } from './chat';
import { toUiError } from './helpers';

// "Draft my next message": the model writes what the user could say next, and
// the text goes into the message box of the window that asked. It is never sent
// from here, and no text of the user is lost: what is not in the box is kept beside
// it until the user drops it or sends. Only a draft nobody changed gives way to the next.

/** The text that is not in the box. */
export interface OtherText {
  text: string;
  of: 'user' | 'model';
}

interface Run {
  chatId: string;
  /** The box when the draft was asked for. */
  typed: string;
  messageKey?: string;
  watching?: Subscription;
}

interface JobResult {
  kind?: string;
  error?: string | null;
}

export const useMessageDraftStore = defineStore('messageDraft', () => {
  const chat = useChatStore();

  const run = shallowRef<Run | null>(null);
  const error = shallowRef('');
  /** Per chat, the next one to swap in first. */
  const others = reactive(new Map<string, OtherText[]>());
  /** The last draft put in each chat's box, to tell it from text the user changed. */
  const placed = new Map<string, string>();

  const writing = computed(() => run.value !== null);
  const other = computed(() => others.get(chat.activeChatId ?? '')?.[0] ?? null);

  /** Why no draft can be written now (null = it can). */
  const blockedReason = computed(() => {
    if (chat.isGenerating) return 'Wait for the reply to finish.';
    if (['offline', 'blocked', 'queued', 'no_connection'].includes(chat.sendState)) {
      return chat.sendDisabledReason ?? 'Not available right now.';
    }
    return null;
  });

  function end(ended: Run, message = ''): void {
    ended.watching?.unsubscribe();
    if (run.value !== ended) return;
    run.value = null;
    error.value = message;
  }

  function cancel(ended: Run): void {
    // Best effort: a draft that is written anyway goes nowhere.
    if (ended.messageKey) void sync.stopAction(ended.chatId, ended.messageKey).catch(() => undefined);
  }

  function deliver(done: Run, text: string): void {
    end(done);
    const own = (others.get(done.chatId) ?? []).filter((kept) => kept.of === 'user');
    // Typing went on meanwhile: the box stays as it is and the draft is offered.
    if (chat.draftText !== done.typed) {
      others.set(done.chatId, [{ text, of: 'model' }, ...own]);
      return;
    }
    const isDraft = done.typed === placed.get(done.chatId);
    others.set(done.chatId, isDraft && own.length > 0 ? own : [{ text: done.typed, of: 'user' }, ...own]);
    place(done.chatId, text);
  }

  function place(chatId: string, text: string): void {
    placed.set(chatId, text);
    chat.setDraft(text);
  }

  function follow(current: Run, { row, job }: ActionProgress): void {
    if (run.value !== current) return;
    if (row?.state === 'failed') {
      const failure = toUiError(row.error);
      end(current, failure.message);
      // Shown in the composer; left in the queue it would hold up the next one.
      if (row.seq !== undefined) void sync.discardFailed(row.seq);
      return;
    }
    if (row && row.state !== 'done') return;
    const result = row?.result as JobResult | null | undefined;
    const draft = job?.artifacts?.find((artifact) => artifact.kind === 'draft');
    if (draft?.kind === 'draft') deliver(current, draft.row.text);
    else if (result?.kind === 'cancelled') end(current);
    else end(current, result?.error || 'Could not write a draft.');
  }

  /** Write a draft from the chat and what is typed so far. */
  function start(): void {
    const chatId = chat.activeChatId;
    if (!chatId || run.value || blockedReason.value) return;
    const current: Run = { chatId, typed: chat.draftText };
    run.value = current;
    error.value = '';
    sync.draftMessage(chatId, current.typed).then(
      ({ messageKey }) => {
        current.messageKey = messageKey;
        if (run.value !== current) {
          cancel(current);
          return;
        }
        current.watching = sync.observeAction(messageKey).subscribe((progress) => follow(current, progress));
        if (run.value !== current) current.watching.unsubscribe();
      },
      (err: unknown) => end(current, toUiError(err).message),
    );
  }

  function stop(): void {
    const current = run.value;
    if (!current) return;
    end(current);
    cancel(current);
  }

  /** Put the next kept text in the box and keep the one that was there, after the others. */
  function swap(): void {
    const chatId = chat.activeChatId;
    const [kept, ...rest] = others.get(chatId ?? '') ?? [];
    if (!chatId || !kept) return;
    const inBox: OtherText = {
      text: chat.draftText,
      of: chat.draftText === placed.get(chatId) ? 'model' : 'user',
    };
    others.set(chatId, [...rest, inBox]);
    if (kept.of === 'model') place(chatId, kept.text);
    else chat.setDraft(kept.text);
  }

  function dropOther(): void {
    if (chat.activeChatId) others.delete(chat.activeChatId);
  }

  function clearError(): void {
    error.value = '';
  }

  watch(
    () => chat.activeChatId,
    () => {
      stop();
      clearError();
    },
  );
  // Sent: a draft for the message before would land in the next one.
  watch(
    () => chat.lastReplyRequest,
    (request) => {
      if (!request) return;
      stop();
      others.delete(request.chatId);
    },
  );
  onScopeDispose(stop);

  return { writing, error, other, blockedReason, start, stop, swap, dropOther, clearError };
});
