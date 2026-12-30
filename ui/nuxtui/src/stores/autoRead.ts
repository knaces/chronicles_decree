import { defineStore } from 'pinia';
import { computed, onScopeDispose, shallowRef, watch } from 'vue';
import { useEventListener, useLocalStorage } from '@vueuse/core';
import { firstValueFrom } from 'rxjs';
import { sync } from '@/sync';
import type { RowDoc } from '@/sync';
import { prefixedId } from '../shared/ids';
import { PARTY_WATCH_MS } from '../shared/party-run';
import { useChatStore } from './chat';
import { useSoundStore } from './sound';
import { useSpeechStore } from './speech';

// Reads the new replies of the open chat by itself, in the order of the story,
// through the one reading of `speech.ts`. New is what was written while this
// window had the chat open and the switch on; the mirror marks it (`writtenAt`).
// One window of the browser does it, the one used last. In a free-form party the
// voice holds the break after a reply, so nobody writes ahead of it.

/** Long enough for a rule of the reply to ask for a rewording, or for a Stop to show. */
const SETTLE_MS = 250;

interface Waiting {
  rowId: string;
  writtenAt: number;
}

export const useAutoReadStore = defineStore('autoRead', () => {
  const chat = useChatStore();
  const sound = useSoundStore();
  const speech = useSpeechStore();

  // --- Which window -----------------------------------------------------------------

  const self = prefixedId('window');
  /** The window that reads, for all of this browser. */
  const reader = useLocalStorage('chronicles-reader', '');
  /** This window could read: the switch is on, there is a voice, and sound is not muted. */
  const ready = computed(
    () => chat.activeChatId !== null && speech.auto && speech.available && !sound.muted,
  );
  const reads = computed(() => ready.value && reader.value === self);

  function takeOver(): void {
    if (ready.value) reader.value = self;
  }
  function leave(): void {
    if (reader.value === self) reader.value = '';
  }
  watch(
    [ready, () => reader.value === ''],
    ([can, free]) => {
      if (!can) leave();
      else if (document.hasFocus()) takeOver();
      // Not all windows at the same moment, or each would see the other's name.
      else if (free) setTimeout(() => reader.value === '' && takeOver(), Math.random() * 300);
    },
    { immediate: true },
  );
  useEventListener(window, 'focus', takeOver);
  useEventListener(document, 'pointerdown', takeOver);
  useEventListener(window, 'pagehide', leave);

  // --- What is new --------------------------------------------------------------------

  let since = Date.now();
  /** Versions already seen, by message. */
  const seen = new Map<string, number>();
  const arriving = shallowRef<ReadonlySet<ReturnType<typeof setTimeout>>>(new Set());
  const queue = shallowRef<readonly Waiting[]>([]);
  /** The reply being read by itself. */
  const current = shallowRef<Waiting | null>(null);
  /** What was heard of a message, so a continued one goes on after it. */
  const heard = new Map<string, { text: string; parts: string[] }>();

  function look(rows: readonly RowDoc[]): void {
    for (const { id, chatId, writtenAt } of rows) {
      if (chatId !== chat.activeChatId || !writtenAt || writtenAt < since || seen.get(id) === writtenAt) continue;
      seen.set(id, writtenAt);
      if (reads.value) arrive({ rowId: id, writtenAt });
    }
  }

  function arrive(next: Waiting): void {
    const timer = setTimeout(() => {
      arriving.value = new Set([...arriving.value].filter((one) => one !== timer));
      if (!cutOff(next.rowId)) {
        // While the browser waits for a press only the newest reply is kept.
        queue.value = sound.waitsForPress ? [next] : [...queue.value, next];
      }
      pump();
    }, SETTLE_MS);
    arriving.value = new Set([...arriving.value, timer]);
  }

  /** The user stopped it while it was written. */
  function cutOff(rowId: string): boolean {
    const jobId = chat.rows.find((row) => row.id === rowId)?.meta?.job_id;
    return chat.composerPhase === 'stopping' || chat.chatJobs.some((job) => job.id === jobId && job.state === 'cancelled');
  }

  function clear(): void {
    arriving.value.forEach(clearTimeout);
    arriving.value = new Set();
    queue.value = [];
    if (current.value) speech.stop();
  }

  watch(
    [ready, () => chat.activeChatId],
    () => {
      since = Date.now();
      seen.clear();
      heard.clear();
      sound.waitsForPress = false;
      clear();
    },
    { flush: 'sync' },
  );
  watch(() => chat.rows, (rows) => {
    look(rows);
    pump();
  });
  // The user went on, or wants another version: what was said is over.
  watch(() => chat.lastReplyRequest, clear);

  // --- Reading ------------------------------------------------------------------------

  function pump(): void {
    if (!ready.value || current.value || sound.waitsForPress || sound.speaking) return;
    const rows = chat.rows;
    // Gone, or written anew since: the newer version waits by itself.
    queue.value = queue.value.filter(({ rowId, writtenAt }) => rows.some((row) => row.id === rowId && row.writtenAt === writtenAt));
    const row = rows.find(({ id }) => queue.value.some((one) => one.rowId === id));
    if (!row || row.rewording || chat.rewordingRows.has(row.id)) return;
    if (navigator.userActivation?.hasBeenActive === false) {
      waitForPress();
      return;
    }
    const next = queue.value.find((one) => one.rowId === row.id)!;
    queue.value = queue.value.filter((one) => one !== next);
    current.value = next;
    const before = heard.get(row.id);
    const text = row.text;
    speech.readNew(row.id, {
      skip: before && text.startsWith(before.text) ? before.parts : [],
      done: (end, parts) => {
        heard.set(row.id, { text, parts });
        current.value = null;
        if (end === 'heard') heardLast = row.id;
        if (end === 'stopped') clear();
        else pump();
      },
    });
  }
  watch([() => sound.speaking, () => chat.rewordingRows], pump);

  function waitForPress(): void {
    sound.waitsForPress = true;
    queue.value = queue.value.slice(-1);
  }
  watch(
    () => speech.current?.status,
    (status) => {
      if (status === 'blocked' && current.value) waitForPress();
    },
  );
  // After the button that was pressed, which may be the mute.
  for (const event of ['click', 'keydown'] as const) {
    useEventListener(document, event, () => {
      if (!sound.waitsForPress) return;
      sound.waitsForPress = false;
      if (current.value) speech.resume();
      else pump();
    });
  }

  // --- The break of a free-form party ---------------------------------------------------

  let heardLast: string | null = null;
  /** From the first word written until the last one is heard. */
  const holds = computed(() =>
    chat.isPartyChat && ready.value && !sound.waitsForPress &&
    (current.value !== null || queue.value.length > 0 || arriving.value.size > 0 || (reads.value && chat.activeTextJob !== null))
      ? chat.activeChatId
      : null,
  );
  let renewing: ReturnType<typeof setInterval> | undefined;

  async function letGo(chatId: string): Promise<void> {
    // A reply that just ended may not have reached this window's view yet.
    if (ready.value && chat.activeChatId === chatId) look(await firstValueFrom(sync.observeChatRows(chatId)));
    if (holds.value !== chatId) await sync.partyRun.releaseVoice(chatId, heardLast);
  }
  watch(holds, (now, before) => {
    clearInterval(renewing);
    if (before) void letGo(before);
    if (!now) return;
    heardLast = null;
    const hold = (): void => void sync.partyRun.holdForVoice(now);
    hold();
    renewing = setInterval(hold, PARTY_WATCH_MS);
  });

  onScopeDispose(() => {
    clearInterval(renewing);
    clear();
    leave();
  });

  return { reads };
});
