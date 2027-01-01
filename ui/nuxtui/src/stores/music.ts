import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, shallowReactive, shallowRef, watch } from 'vue';
import { useEventListener, useLocalStorage } from '@vueuse/core';
import { useObservable } from '@vueuse/rxjs';
import { BehaviorSubject, of, startWith, switchMap } from 'rxjs';
import { sync } from '@/sync';
import type { RecordDoc } from '@/sync';
import type { MusicState, Sound, Track } from '../contracts/wire.generated';
import { OWN_MUSIC_ID } from '../shared/entity-kinds';
import type { TrackKind } from '../shared/entity-kinds';
import { evenVolume, measureSound, storyChooses } from '../shared/music';
import { useChatStore } from './chat';
import { useHealthStore } from './health';
import { useLibraryStore } from './library';
import { runStoreMutation } from './mutation';
import { useSoundStore } from './sound';
import type { Speaker } from './sound';
import { useSpeechStore } from './speech';

// The music behind the open chat (ddecr_media.38). The server says which
// tracks fit now; this store plays them in turn on two decks that fade into each
// other, steps back while a voice reads, and keeps to one window at a time.

const FADE_MS = 2000;
/** A press on pause answers at once. */
const QUICK_FADE_MS = 300;
const STEP_MS = 50;
/** What is left of the volume while a voice reads. */
const BEHIND_VOICE = 0.25;
/** Back within these first seconds goes to the track before. */
const RESTART_SECONDS = 3;
const CHANNEL = 'chronicles-music';
/** Low on purpose: enough to measure the level, and little memory. */
const MEASURE_RATE = 22050;

interface Deck {
  audio: HTMLAudioElement;
  track: Track | null;
  /** 0 to 1, moving toward `target` within `fadeMs`. */
  fade: number;
  target: number;
  fadeMs: number;
}

/** `elsewhere`: another window plays. `blocked`: the browser waits for a press. */
export type MusicStatus = 'silent' | 'muted' | 'playing' | 'paused' | 'blocked' | 'elsewhere';

type PeerMessage = { type: 'play'; at: number; from: string } | { type: 'free' };

/** Where the bytes of a track of the chat are. */
function homeOf(track: Track): { kind: TrackKind; id: string } {
  if (track.entity_kind === 'universe') return { kind: 'tracks', id: track.entity_id };
  return track.entity_kind === 'chat' ? { kind: 'chat', id: track.entity_id } : { kind: 'music', id: OWN_MUSIC_ID };
}

export const useMusicStore = defineStore('music', () => {
  const chat = useChatStore();
  const library = useLibraryStore();
  const sound = useSoundStore();
  const health = useHealthStore();
  const speech = useSpeechStore();

  // --- What the chat may play ---------------------------------------------------

  const chatId$ = new BehaviorSubject<string | null>(null);
  watch(() => chat.activeChatId, (id) => chatId$.next(id ?? null), { immediate: true });
  const record = useObservable(
    chatId$.pipe(
      switchMap((id) =>
        id ? sync.observeRecord<MusicState>('chat_music', id).pipe(startWith(undefined)) : of(undefined),
      ),
    ),
    { initialValue: undefined as RecordDoc<MusicState> | undefined },
  );
  const state = computed<MusicState | null>(() => record.value?.data ?? null);
  const mode = computed(() => state.value?.mode ?? 'off');
  const tracks = computed(() => state.value?.tracks ?? []);
  const now = computed(() => state.value?.now ?? null);
  /** The tracks that fit what is asked for; they take turns. */
  const fitting = computed(() => {
    const ids = new Set(now.value?.track_ids ?? []);
    return tracks.value.filter((track) => ids.has(track.id) && !broken.has(track.id));
  });

  /** Without the answer the chat is simply silent. */
  async function load(): Promise<void> {
    const id = chat.activeChatId;
    if (id) await runStoreMutation(() => sync.chats.music(id));
  }

  // Tracks change with the universe, the settings and the galleries; the mood
  // with every reply that names one, and with its swipes and deletions.
  watch(
    () => {
      const values = chat.settings?.values ?? {};
      const marks = storyChooses(values['music.mode'])
        ? (chat.rows ?? []).flatMap((row) =>
            row.meta?.music || row.meta?.expression ? [[row.id, row.meta.music, row.meta.expression]] : [],
          )
        : [];
      return JSON.stringify([
        chat.activeChatId,
        values['music.mode'],
        values['music.categories'],
        values['music.pick'],
        values['universe_id'],
        marks,
        library.galleryChanges,
        // Asked for, being made, done or failed: each changes what is offered.
        library.trackJobs('chat', chat.activeChatId ?? '').map((job) => [job.id, job.state]),
      ]);
    },
    () => void load(),
    { immediate: true },
  );

  // --- Choices ------------------------------------------------------------------

  /** Play a mood, or one track by its id; `none` is silence. */
  async function pick(play: string): Promise<void> {
    playHere();
    pickError.value = null;
    const id = chat.activeChatId;
    const result = await chat.runCommand(`/music ${play}`);
    if (id !== chat.activeChatId) return;
    if (!result || result.kind === 'error') pickError.value = chat.commandError?.message ?? 'The music could not be changed';
    if (result) await load();
  }

  async function change(patch: Record<string, string | string[]>): Promise<boolean> {
    const saved = await chat.updateSettings(patch);
    if (saved) await load();
    return saved !== null;
  }
  const setMode = (next: string): Promise<boolean> => change({ 'music.mode': next });
  const setCategories = (next: string[]): Promise<boolean> => change({ 'music.categories': next });

  // --- New tracks -----------------------------------------------------------------

  const makeError = shallowRef<string | null>(null);
  const pickError = shallowRef<string | null>(null);
  watch(() => chat.activeChatId, () => (makeError.value = pickError.value = null));

  /** Have a track of this mood made now, whatever the limits say. */
  async function make(mood: string, words = ''): Promise<void> {
    const id = chat.activeChatId;
    if (!id) return;
    makeError.value = null;
    const sent = await runStoreMutation(
      () => sync.chats.makeMusic(id, { moods: [mood], ...(words ? { words } : {}) }),
      { onError: (err) => (makeError.value = err.message) },
    );
    if (sent.ok) await load();
  }

  /** Move a track of this chat to the user's own music; it goes on playing. */
  async function keep(track: Track, categories: string[]): Promise<boolean> {
    const kept = await runStoreMutation(() => sync.chats.keepTrack(track.entity_id, track.id, { categories }), {
      onError: (err) => (makeError.value = err.message),
    });
    if (!kept.ok) return false;
    move(track, { ...track, id: kept.value.id, entity_kind: 'profile', entity_id: OWN_MUSIC_ID, revision: kept.value.revision });
    await load();
    return true;
  }

  /** The file has another address now: go on there, at the same place. */
  function move(from: Track, to: Track): void {
    const deck = decks[front];
    if (deck?.track?.id !== from.id) return;
    const at = deck.audio.currentTime;
    const home = homeOf(to);
    deck.track = to;
    current.value = to;
    deck.audio.src = library.entityMediaBytesUrl(home.kind, home.id, to.id);
    deck.audio.currentTime = at;
    if (!held.value) sounds(deck);
  }

  async function drop(track: Track): Promise<boolean> {
    const gone = await runStoreMutation(
      () => sync.media.delete('chat', track.entity_id, track.id, { expected_revision: track.revision }),
      { onError: (err) => (makeError.value = err.message), onConflict: (err) => (makeError.value = err.message) },
    );
    await load();
    return gone.ok;
  }

  // --- Decks --------------------------------------------------------------------

  /** Kept in this browser, like its voices. */
  const volume = useLocalStorage('chronicles-music-volume', 0.5);
  const paused = ref(false);
  const elsewhere = ref(false);
  const blocked = ref(false);
  const current = shallowRef<Track | null>(null);
  /** Tracks this browser cannot play. */
  const broken = shallowReactive(new Set<string>());
  // A server that was away fails a track the same way; then they get another try.
  watch(() => health.connection, (state) => state === 'ok' && broken.clear());
  const measured = shallowReactive(new Map<string, Sound>());

  let decks: Deck[] = [];
  let front = 0;
  /** iPhone: a page cannot change the volume, so nothing fades there. */
  const volumeWorks = ref(true);
  let timer: ReturnType<typeof setInterval> | undefined;
  let behind = 1;
  const heardAt = new Map<string, number>();
  let heardCount = 0;

  const reading = computed(
    () => speech.current?.status === 'playing' || sound.previewing?.status === 'playing',
  );
  const soundOf = (track: Track): Sound | null | undefined => measured.get(track.id) ?? track.sound;

  function build(): void {
    if (decks.length > 0) return;
    decks = [0, 1].map(() => {
      const deck: Deck = { audio: new Audio(), track: null, fade: 0, target: 0, fadeMs: FADE_MS };
      deck.audio.addEventListener('timeupdate', () => nearEnd(deck));
      deck.audio.addEventListener('ended', () => {
        if (deck === decks[front] && deck.track && deck.target > 0) step(1);
      });
      deck.audio.addEventListener('error', () => fail(deck));
      return deck;
    });
    const probe = decks[0]!.audio;
    probe.volume = 0.5;
    volumeWorks.value = probe.volume === 0.5;
  }

  /** The next track fades in where this one gets quiet, not after its silent end. */
  function nearEnd(deck: Deck): void {
    if (deck !== decks[front] || !deck.track || deck.target === 0) return;
    const ends = soundOf(deck.track)?.ends ?? deck.audio.duration;
    const lead = FADE_MS / 1000;
    if (Number.isFinite(ends) && ends > lead * 2 && deck.audio.currentTime >= ends - lead) step(1);
  }

  function fail(deck: Deck): void {
    if (!deck.track) return;
    broken.add(deck.track.id);
    stopDeck(deck);
    settle();
  }

  function stopDeck(deck: Deck): void {
    deck.audio.pause();
    deck.track = null;
    deck.fade = 0;
    deck.target = 0;
  }

  function setVolumes(): void {
    for (const deck of decks) {
      if (!deck.track) continue;
      deck.audio.volume = Math.max(0, Math.min(1, volume.value * evenVolume(soundOf(deck.track)) * behind * deck.fade));
    }
  }

  function toward(value: number, target: number, ms: number): number {
    const by = STEP_MS / ms;
    return value < target ? Math.min(target, value + by) : Math.max(target, value - by);
  }

  /** A timer, because a hidden window gets no animation frames. */
  function fadeOn(): void {
    timer ??= setInterval(() => {
      behind = toward(behind, reading.value ? BEHIND_VOICE : 1, QUICK_FADE_MS);
      for (const deck of decks) {
        deck.fade = volumeWorks.value ? toward(deck.fade, deck.target, deck.fadeMs) : deck.target;
        if (deck.fade > 0 || deck.target > 0) continue;
        deck.audio.pause();
        // The one in front keeps its place for going on after a pause.
        if (deck !== decks[front] || !wantsTrack()) deck.track = null;
      }
      setVolumes();
      if (behind === (reading.value ? BEHIND_VOICE : 1) && decks.every((deck) => deck.fade === deck.target)) {
        clearInterval(timer);
        timer = undefined;
      }
    }, STEP_MS);
  }

  function sounds(deck: Deck): void {
    deck.audio.play().then(
      () => {
        blocked.value = false;
        claimWindow();
        if (deck.track) void measure(homeOf(deck.track), deck.track);
      },
      (err: unknown) => {
        // Stopping or changing the source aborts the pending play.
        if ((err as { name?: string } | null)?.name === 'NotAllowedError') blocked.value = true;
      },
    );
  }

  function start(track: Track): void {
    build();
    const old = decks[front]!;
    front = 1 - front;
    const deck = decks[front]!;
    old.target = 0;
    old.fadeMs = FADE_MS;
    if (!volumeWorks.value) stopDeck(old);
    const home = homeOf(track);
    deck.track = track;
    deck.fade = volumeWorks.value && old.track ? 0 : 1;
    deck.target = 1;
    deck.fadeMs = FADE_MS;
    deck.audio.src = library.entityMediaBytesUrl(home.kind, home.id, track.id);
    current.value = track;
    heardAt.set(track.id, (heardCount += 1));
    setVolumes();
    fadeOn();
    sounds(deck);
    showOnLockScreen(track);
  }

  /** Go to a neighbor among the fitting tracks; one alone starts again. */
  function step(by: 1 | -1): void {
    const list = fitting.value;
    if (list.length === 0) return;
    const at = list.findIndex((track) => track.id === current.value?.id);
    start(list[at < 0 ? 0 : (at + by + list.length) % list.length]!);
  }

  /** Next and Back play here, also after a pause. */
  function go(by: 1 | -1): void {
    if (!sound.allowed(() => go(by))) return;
    playHere();
    if (by === 1) step(1);
    else back();
  }

  function back(): void {
    const audio = decks[front]?.audio;
    if (audio && (audio.currentTime > RESTART_SECONDS || fitting.value.length < 2)) audio.currentTime = 0;
    else step(-1);
  }

  // --- What should sound now ------------------------------------------------------

  /** Something is asked for, whether it may sound right now or not. */
  function wantsTrack(): boolean {
    return mode.value !== 'off' && fitting.value.length > 0;
  }

  const held = computed(
    () => sound.muted || paused.value || elsewhere.value || listening.value !== null || (reading.value && !volumeWorks.value),
  );

  /** Bring the decks to what the chat asks for. */
  function settle(): void {
    const deck = decks[front];
    if (!wantsTrack() || held.value) {
      if (deck?.track) {
        deck.target = 0;
        deck.fadeMs = held.value ? QUICK_FADE_MS : FADE_MS;
        fadeOn();
      }
      if (!wantsTrack()) {
        current.value = null;
        blocked.value = false;
        freeWindow();
      }
      return;
    }
    const list = fitting.value;
    if (!deck?.track || !list.some((track) => track.id === deck.track?.id)) {
      // The one not heard for longest.
      start([...list].sort((a, b) => (heardAt.get(a.id) ?? 0) - (heardAt.get(b.id) ?? 0))[0]!);
      return;
    }
    // The same mood again: the track goes on.
    if (deck.target === 1 && !deck.audio.paused) return;
    deck.target = 1;
    fadeOn();
    sounds(deck);
  }

  const status = computed<MusicStatus>(() => {
    if (!current.value) return 'silent';
    if (sound.muted) return 'muted';
    if (elsewhere.value) return 'elsewhere';
    if (paused.value) return 'paused';
    return blocked.value ? 'blocked' : 'playing';
  });

  function playHere(): void {
    paused.value = false;
    elsewhere.value = false;
  }

  /** The one button: pause, or play here. */
  function toggle(): void {
    if (!sound.allowed(toggle)) return;
    if (status.value === 'playing') paused.value = true;
    else {
      playHere();
      settle();
    }
  }

  // Any press lets the browser play.
  for (const event of ['pointerup', 'keydown'] as const) {
    useEventListener(document, event, () => {
      if (blocked.value) settle();
    });
  }

  // --- One window at a time -------------------------------------------------------

  const self = Math.random().toString(36).slice(2);
  let claimedAt = 0;
  const peers = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
  const tell = (message: PeerMessage): void => peers?.postMessage(message);

  function claimWindow(): void {
    if (claimedAt || held.value) return;
    claimedAt = Date.now();
    tell({ type: 'play', at: claimedAt, from: self });
  }

  function freeWindow(): void {
    if (!claimedAt) return;
    claimedAt = 0;
    tell({ type: 'free' });
  }

  peers?.addEventListener('message', ({ data }: MessageEvent<PeerMessage>) => {
    if (data.type === 'free') {
      elsewhere.value = false;
      return;
    }
    // The newest wins; two that begin at once compare names.
    if (claimedAt > data.at || (claimedAt === data.at && self > data.from)) return;
    claimedAt = 0;
    elsewhere.value = true;
  });
  useEventListener(window, 'pagehide', freeWindow);

  // --- Measuring --------------------------------------------------------------------

  let measuring: Promise<unknown> = Promise.resolve();

  /** Read level and end of a track once; the server keeps them for every browser. */
  function measure(home: { kind: TrackKind; id: string }, track: { id: string; sound?: Sound | null | undefined }): Promise<unknown> {
    if (track.sound || measured.has(track.id) || typeof OfflineAudioContext === 'undefined') return measuring;
    // One after the other: a decoded track is large.
    measuring = measuring.then(async () => {
      if (measured.has(track.id)) return;
      try {
        const bytes = await sync.media.trackBytes(home.kind, home.id, track.id);
        const decoded = await new OfflineAudioContext(1, 1, MEASURE_RATE).decodeAudioData(bytes);
        const channels = Array.from({ length: decoded.numberOfChannels }, (_, i) => decoded.getChannelData(i));
        const result = measureSound(channels, decoded.sampleRate);
        if (!result) return;
        measured.set(track.id, result);
        setVolumes();
        await sync.media.trackSound(track.id, result);
      } catch {
        // It plays at the usual level and to its very end.
      }
    });
    return measuring;
  }

  // --- Hearing one track of a list ----------------------------------------------------

  /** The track of a list being heard; the chat's music waits. */
  const listening = shallowRef<string | null>(null);
  const listenError = shallowRef<{ id: string; message: string } | null>(null);
  let listener: Speaker | null = null;

  function stopListening(): void {
    if (listener) sound.release(listener);
    listener = null;
    listening.value = null;
  }

  function listen(kind: TrackKind, ownerId: string, trackId: string): void {
    const same = listening.value === trackId;
    stopListening();
    listenError.value = null;
    if (same || !sound.allowed(() => listen(kind, ownerId, trackId))) return;
    const run: Speaker = {
      show: () => undefined,
      ended: stopListening,
      stop: stopListening,
      fail: (message) => {
        stopListening();
        listenError.value = { id: trackId, message };
      },
    };
    sound.claim(run);
    listener = run;
    listening.value = trackId;
    sound.play(run, library.entityMediaBytesUrl(kind, ownerId, trackId));
  }

  // --- Buttons of the lock screen and the keyboard ---------------------------------------

  function showOnLockScreen(track: Track): void {
    const session = navigator.mediaSession as MediaSession | undefined;
    if (!session || typeof MediaMetadata === 'undefined') return;
    session.metadata = new MediaMetadata({ title: track.name, artist: track.moods.join(', ') });
    session.setActionHandler('play', toggle);
    session.setActionHandler('pause', toggle);
    session.setActionHandler('nexttrack', () => go(1));
    session.setActionHandler('previoustrack', () => go(-1));
  }

  watch([fitting, mode, held], settle, { flush: 'post' });
  watch(reading, () => decks.length > 0 && fadeOn());
  watch(volume, setVolumes);

  onScopeDispose(() => {
    clearInterval(timer);
    stopListening();
    decks.forEach(stopDeck);
    freeWindow();
    peers?.close();
  });

  /** The player is open; the composer's menu can open it too. */
  const open = ref(false);

  return {
    state, mode, tracks, now, current, status, volume, volumeWorks, fitting, open,
    load, pick, make, keep, drop, makeError, setMode, setCategories, toggle, next: () => go(1), back: () => go(-1), pickError,
    measured, measure, listening, listenError, listen, stopListening,
  };
});
