import { defineStore } from 'pinia';
import { useEventListener } from '@vueuse/core';
import { onScopeDispose, shallowReactive, shallowRef } from 'vue';
import type { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { ActionProgress } from '@/sync';
import type { SpokenPart } from '../shared/spoken-text';
import { useBrowserVoicesStore } from './browserVoices';
import { toUiError } from './helpers';
import { useSettingsStore } from './settings';
import type { StoreResult } from './types';

// The one sound of a window: whoever speaks next ends the speaker before it.
// Reading aloud (`speech.ts`) and the voice previews kept here share it. A sound
// is audio from the server or a text said by a voice of the browser.

/** `blocked`: the browser refuses sound until the user presses play here. */
export type SoundStatus = 'loading' | 'playing' | 'blocked';

export interface Speaker {
  show(status: SoundStatus): void;
  /** The sound came to its end. */
  ended(): void;
  fail(message: string): void;
  /** Another speaker takes over. */
  stop(): void;
}

export interface VoicePreview {
  connectionId: string;
  /** Empty: the connection's own voice. */
  voice: string;
  /** Empty: the server's sample sentence. */
  text?: string;
}

interface Preview extends Speaker {
  key: string;
  messageKey?: string;
  watching?: Subscription;
  /** Answers the click: true once the voice was there, false when stopped. */
  settle(result: StoreResult<boolean>): void;
}

interface PreviewResult {
  kind?: string;
  error?: string | null;
  outcome?: { audio_id?: unknown } | null;
}

const PLAY_FAILED = 'The browser could not play this audio.';
const SAY_FAILED = "The browser's voice could not read this. Try another voice.";
const BROWSER_SAMPLE = 'Hello. This is how I sound when I read your story aloud.';

export const useSoundStore = defineStore('sound', () => {
  const settings = useSettingsStore();
  const browserVoices = useBrowserVoicesStore();

  // One element for the whole window: once a click let it play, it may go on.
  let audio: HTMLAudioElement | null = null;
  let speaker: Speaker | null = null;
  let sounding = false;
  /** What a browser voice says, while the sound is not audio. */
  let saying: SpokenPart | null = null;
  // Kept while it speaks: Chrome loses the events of one nobody refers to.
  let utterance: SpeechSynthesisUtterance | null = null;

  function element(): HTMLAudioElement {
    if (audio) return audio;
    audio = new Audio();
    audio.addEventListener('ended', () => {
      if (!sounding) return;
      sounding = false;
      speaker?.ended();
    });
    audio.addEventListener('error', () => {
      if (sounding) speaker?.fail(PLAY_FAILED);
    });
    return audio;
  }

  /** Become the speaker, before there is anything to play. */
  function claim(next: Speaker): void {
    if (speaker !== next) speaker?.stop();
    speaker = next;
  }

  function release(run: Speaker): void {
    if (speaker !== run) return;
    speaker = null;
    if (saying) hush();
    else if (sounding) audio?.pause();
    sounding = false;
  }

  function play(run: Speaker, url: string): void {
    if (speaker !== run) return;
    sounding = true;
    element().src = url;
    resume();
  }

  /** Play, or go on after the browser blocked it; then call it from a click. */
  function resume(): void {
    const run = speaker;
    if (!run || !sounding) return;
    if (saying) {
      speak(run, saying);
      return;
    }
    element()
      .play()
      .then(
        () => {
          if (speaker === run) run.show('playing');
        },
        (err: unknown) => {
          // Stopping or changing the source aborts the pending play.
          if (speaker !== run || !sounding) return;
          const name = (err as { name?: string } | null)?.name;
          if (name === 'NotAllowedError') run.show('blocked');
          else if (name !== 'AbortError') run.fail(PLAY_FAILED);
        },
      );
  }

  // --- Voices of the browser ----------------------------------------------------

  function say(run: Speaker, part: SpokenPart): void {
    if (speaker !== run) return;
    sounding = true;
    saying = part;
    speak(run, part);
  }

  function speak(run: Speaker, { text, voice: voiceId }: SpokenPart): void {
    const next = new SpeechSynthesisUtterance(text);
    const voice = browserVoices.voiceById(voiceId);
    if (voice) {
      next.voice = voice;
      // Android goes by the language alone.
      next.lang = voice.lang;
    }
    next.onstart = () => {
      if (utterance === next) run.show('playing');
    };
    next.onend = () => {
      if (utterance !== next) return;
      utterance = null;
      saying = null;
      sounding = false;
      run.ended();
    };
    next.onerror = ({ error }) => {
      if (utterance !== next) return;
      utterance = null;
      if (error === 'not-allowed') run.show('blocked');
      // Ended from outside this store, such as by the system.
      else if (error === 'canceled' || error === 'interrupted') run.stop();
      else run.fail(SAY_FAILED);
    };
    utterance = next;
    speechSynthesis.speak(next);
  }

  function hush(): void {
    saying = null;
    if (!utterance) return;
    utterance = null;
    speechSynthesis.cancel();
  }

  // The browser would go on speaking after the page is gone.
  useEventListener('pagehide', () => {
    if (saying) speaker?.stop();
  });

  // --- Voice previews ---------------------------------------------------------

  /** The preview being made or heard; `key` as in `previewKey`. */
  const previewing = shallowRef<{ key: string; status: SoundStatus } | null>(null);
  let preview: Preview | null = null;
  // Every preview is a paid call and the server soon forgets it: keep the sound.
  const heard = shallowReactive(new Map<string, string>());

  /** Names one sound. A saved change of the connection makes it another. */
  function previewKey({ connectionId, voice, text }: VoicePreview): string {
    const revision = settings.connectionById(connectionId)?.revision ?? 0;
    return JSON.stringify([connectionId, revision, voice.trim(), text?.trim() ?? '']);
  }

  function hasHeard(request: VoicePreview): boolean {
    return heard.has(previewKey(request));
  }

  function endPreview(run: Preview, result: StoreResult<boolean>): void {
    run.watching?.unsubscribe();
    if (preview === run) {
      preview = null;
      previewing.value = null;
    }
    release(run);
    run.settle(result);
  }

  function cancelPreview(run: Preview): void {
    // Best effort, and a no-op once the voice was made.
    if (run.messageKey) void sync.stopSpeaking(null, run.messageKey).catch(() => undefined);
  }

  async function loadPreview(run: Preview, id: string): Promise<void> {
    try {
      const url = URL.createObjectURL(await sync.previewSound(id));
      const previous = heard.get(run.key);
      if (previous) URL.revokeObjectURL(previous);
      heard.set(run.key, url);
      play(run, url);
    } catch (err) {
      if (preview === run) run.fail(toUiError(err).message);
    }
  }

  function followPreview(run: Preview, { row }: ActionProgress): void {
    if (preview !== run) return;
    if (row?.state === 'failed') {
      run.fail(toUiError(row.error).message);
      // Left in the queue it would hold up the next one.
      if (row.seq !== undefined) void sync.discardFailed(row.seq);
      return;
    }
    if (row && row.state !== 'done') return;
    run.watching?.unsubscribe();
    const result = row?.result as PreviewResult | null | undefined;
    const id = result?.outcome?.audio_id;
    if (result?.kind === 'done' && typeof id === 'string') void loadPreview(run, id);
    else if (result?.kind === 'error') run.fail(result.error || 'The voice service gave no sound.');
    else endPreview(run, { ok: true, value: false });
  }

  /**
   * Let a speech connection say a short text. What was heard before plays again
   * for free unless `fresh` asks for a new call. Settles once it sounds: false
   * when it was stopped before that.
   */
  function previewVoice(request: VoicePreview, options: { fresh?: boolean } = {}): Promise<StoreResult<boolean>> {
    return startPreview(previewKey(request), (run) => {
      const known = options.fresh ? undefined : heard.get(run.key);
      if (known) play(run, known);
      else submitPreview(run, request);
    });
  }

  /**
   * Let a voice of the browser say a sample; settles as `previewVoice` does.
   * `key` names the asker in `previewing`.
   */
  function previewBrowserVoice(key: string, voice: string): Promise<StoreResult<boolean>> {
    return startPreview(key, (run) => say(run, { text: BROWSER_SAMPLE, voice }));
  }

  function startPreview(key: string, begin: (run: Preview) => void): Promise<StoreResult<boolean>> {
    return new Promise((settle) => {
      const run: Preview = {
        key,
        settle,
        show: (status) => {
          previewing.value = { key: run.key, status };
          if (status !== 'loading') settle({ ok: true, value: true });
        },
        ended: () => endPreview(run, { ok: true, value: true }),
        fail: (message) => endPreview(run, { ok: false, error: { message, code: 'speech_preview' } }),
        stop: () => {
          endPreview(run, { ok: true, value: false });
          cancelPreview(run);
        },
      };
      claim(run);
      preview = run;
      run.show('loading');
      begin(run);
    });
  }

  function submitPreview(run: Preview, { connectionId, voice, text }: VoicePreview): void {
    sync
      .previewVoice({
        connection_id: connectionId,
        ...(voice.trim() ? { voice: voice.trim() } : {}),
        ...(text?.trim() ? { text: text.trim() } : {}),
      })
      .then(
        ({ messageKey }) => {
          run.messageKey = messageKey;
          if (preview !== run) {
            cancelPreview(run);
            return;
          }
          run.watching = sync.observeAction(messageKey).subscribe((progress) => followPreview(run, progress));
          if (preview !== run) run.watching.unsubscribe();
        },
        (err: unknown) => {
          if (preview === run) run.fail(toUiError(err).message);
        },
      );
  }

  function stopPreview(): void {
    preview?.stop();
  }

  onScopeDispose(() => {
    speaker?.stop();
    for (const url of heard.values()) URL.revokeObjectURL(url);
  });

  return {
    claim,
    release,
    play,
    say,
    resume,
    previewing,
    previewKey,
    hasHeard,
    previewVoice,
    previewBrowserVoice,
    stopPreview,
  };
});
