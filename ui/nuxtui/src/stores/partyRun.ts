import { defineStore } from 'pinia';
import { computed, ref, watch } from 'vue';
import { useObservable } from '@vueuse/rxjs';
import { useIntervalFn, useTimestamp } from '@vueuse/core';
import { BehaviorSubject, of, switchMap } from 'rxjs';
import { sync } from '@/sync';
import { PARTY_SETTINGS, WORLD_ID, gapEnd, partyBrakes, readingMs, stoppedMs, whyNobody } from '@/shared/party-run';
import type { PartyBrakes, PartyRun } from '@/shared/party-run';
import { useChatStore } from './chat';

/** What a party chat does right now, for its bar. */
export type PartyRunView =
  | { state: 'idle' }
  | { state: 'writing'; memberId: string; name: string; pausing: boolean }
  | { state: 'choosing' }
  | { state: 'held'; memberId: string; name: string }
  /** The next one waits until the voice has read the reply. */
  | { state: 'voice'; memberId: string; name: string }
  | { state: 'gap'; memberId: string; name: string; seconds: number; done: number }
  | { state: 'paused'; reason: NonNullable<PartyRun['paused']>; memberId: string; name: string; error: string | null; seconds: number }
  /** Nobody can write by themselves. */
  | { state: 'nobody'; why: 'empty' | 'muted' | 'asked_only' };

export const usePartyRunStore = defineStore('partyRun', () => {
  const chat = useChatStore();
  const chatId = computed(() => (chat.isPartyChat ? chat.activeChatId : null));
  const chatId$ = new BehaviorSubject<string | null>(null);
  watch(chatId, (id) => chatId$.next(id), { immediate: true });
  const runObs = useObservable(
    chatId$.pipe(switchMap((id) => (id ? sync.partyRun.observe(id) : of(undefined)))),
  );
  const voiceUntil = useObservable(
    chatId$.pipe(switchMap((id) => (id ? sync.partyRun.observeVoice(id) : of(undefined)))),
  );
  const run = computed<PartyRun | null>(() => (chatId.value && runObs.value) || null);
  const brakes = computed<PartyBrakes>(() => partyBrakes(chat.settings?.values));
  const now = useTimestamp({ scheduler: (tick) => useIntervalFn(tick, 250) });
  const speakerName = (next: { memberId: string; name: string } | null | undefined): string =>
    next ? (next.memberId === WORLD_ID ? 'The world' : next.name) : '';

  /** The user asked the world to react and it has not finished. */
  const worldAsked = ref(false);
  watch(
    () => chat.isGenerating,
    (busy) => {
      if (!busy) worldAsked.value = false;
    },
  );

  const view = computed<PartyRunView>(() => {
    const at = run.value;
    const writing = chat.party?.members.find((member) => {
      const state = chat.partyActivity[member.id]?.state;
      return state === 'writing' || state === 'waiting';
    });
    if (at?.asked || writing || worldAsked.value) {
      const name = at?.asked ? speakerName(at.next) : worldAsked.value ? 'The world' : (writing?.name ?? '');
      const memberId = (at?.asked ? at.next?.memberId : worldAsked.value ? WORLD_ID : writing?.id) ?? '';
      return { state: 'writing', memberId, name, pausing: at?.paused != null };
    }
    const why = chat.party ? whyNobody(chat.party.members, chat.settings?.values['party.enabled'] !== false) : null;
    if (why) return { state: 'nobody', why };
    if (!at) return { state: 'idle' };
    const name = speakerName(at.next);
    const memberId = at.next?.memberId ?? '';
    const left = at.next && at.gap?.rowId === at.next.afterRowId ? Math.ceil(stoppedMs(at, brakes.value.readingSpeed) / 1000) : 0;
    if (at.paused !== null) return { state: 'paused', reason: at.paused, memberId, name, error: at.error, seconds: left };
    if (!at.next) return { state: 'choosing' };
    if (chat.draftText.trim() !== '') return { state: 'held', memberId, name };
    if (!at.go && (voiceUntil.value ?? 0) > now.value) return { state: 'voice', memberId, name };
    const end = gapEnd(at, brakes.value.readingSpeed, at.next.afterRowId);
    if (end === null || !at.gap || end <= now.value) return { state: 'choosing' };
    const length = Math.max(1, readingMs(at.gap.words, brakes.value.readingSpeed));
    return {
      state: 'gap',
      memberId,
      name,
      seconds: Math.ceil((end - now.value) / 1000),
      done: Math.min(100, Math.max(0, ((now.value - at.gap.from) / length) * 100)),
    };
  });

  /** Let the members go on: the count of replies starts again, a break goes on where it stopped. */
  async function resume(): Promise<void> {
    if (!chatId.value) return;
    chat.dismissJobError();
    chat.clearActionError();
    await sync.partyRun.resume(chatId.value);
  }

  /** The reply being written finishes unless the chat says Pause cuts it off. */
  async function pause(): Promise<void> {
    if (!chatId.value) return;
    if (brakes.value.cutOnPause && chat.canStop) await chat.stop();
    else await sync.partyRun.pause(chatId.value);
  }

  /** Nothing holds the members back; one of them may be writing. */
  const running = computed(() => run.value !== null && run.value.paused === null);
  const toggle = (): Promise<void> => (running.value ? pause() : resume());

  async function skipGap(): Promise<void> {
    if (chatId.value) await sync.partyRun.skipGap(chatId.value);
  }

  /** Renewed while a window shows the chat; nobody writes for an empty room. */
  async function watching(): Promise<void> {
    if (chatId.value) await sync.partyRun.watch(chatId.value);
  }

  async function setBrakes(change: Partial<PartyBrakes>): Promise<boolean> {
    const patch = Object.fromEntries(
      Object.entries(change).map(([key, value]) => [PARTY_SETTINGS[key as keyof PartyBrakes], value]),
    );
    return (await chat.updateSettings(patch)) !== null;
  }

  const worldError = ref<string | null>(null);
  watch(chatId, () => (worldError.value = null));
  /** One reply of the universe, whether or not it takes turns by itself. */
  async function worldReacts(): Promise<boolean> {
    const id = chatId.value;
    if (!id || chat.isGenerating) return false;
    worldError.value = null;
    const result = await chat.askWorld();
    if (chatId.value !== id) return result.ok;
    worldAsked.value = result.ok && chat.isGenerating;
    if (!result.ok) worldError.value = result.reason ?? result.error?.message ?? 'The world could not react';
    return result.ok;
  }

  return { chatId, run, brakes, worldError, worldReacts, view, running, resume, pause, toggle, skipGap, watching, setBrakes };
});
