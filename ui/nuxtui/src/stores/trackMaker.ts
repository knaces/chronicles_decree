import { defineStore } from 'pinia';
import { computed, onScopeDispose, reactive } from 'vue';
import type { Subscription } from 'rxjs';
import { sync } from '@/sync';
import type { ActionProgress, JobDoc, MusicPayload } from '@/sync';
import { isRecord } from '../shared/json';
import { useJobsStore } from './jobs';
import { toUiError } from './helpers';
import { useSettingsStore } from './settings';

// Tracks made for a universe or the user's own music: the prompts, written by
// the guided-add model or put together from the settings, then the tracks, one
// after the other, until each is kept or thrown away. A finished track is in its
// list from the start; what is kept here lasts as long as the window does.

/** `universe` id, or null for the user's own music. */
export type TrackOwner = string | null;

export interface TrackPrompt {
  key: number;
  name: string;
  moods: string[];
  prompt: string;
}

export type MadeState = 'waiting' | 'making' | 'done' | 'failed';

export interface MadeTrack {
  key: number;
  messageKey: string;
  name: string;
  state: MadeState;
  error: string;
  /** The finished track in the gallery. */
  assetId: string | null;
  job: JobDoc | null;
}

export interface TrackWish {
  words: string;
  moods: string[];
  count: number;
}

export interface TrackOptions {
  categories: string[];
  seconds: number | null;
  connectionId: string | null;
}

interface Workshop {
  prompts: TrackPrompt[];
  writing: boolean;
  error: string;
  made: MadeTrack[];
}

const emptyWorkshop = (): Workshop => ({ prompts: [], writing: false, error: '', made: [] });

const titled = (text: string): string => text.charAt(0).toUpperCase() + text.slice(1);

/** What the guided-add model is told. */
export function trackBrief({ words, moods, count }: TrackWish, style: string): string {
  return [
    words.trim() || 'Background music for a story.',
    `Number of tracks: ${count}`,
    ...(moods.length > 0 ? [`Moods: ${moods.join(', ')}`] : []),
    ...(style.trim() ? [`Style of all of them: ${style.trim()}`] : []),
  ].join('\n');
}

/** The tracks of a guided answer, without what cannot be used. */
export function promptsOf(artifact: unknown): Omit<TrackPrompt, 'key'>[] {
  const tracks = isRecord(artifact) && Array.isArray(artifact.tracks) ? artifact.tracks : [];
  return tracks.filter(isRecord).flatMap((track) => {
    const prompt = typeof track.prompt === 'string' ? track.prompt.trim() : '';
    if (!prompt) return [];
    return [{
      prompt,
      name: typeof track.name === 'string' ? track.name.trim() : '',
      moods: Array.isArray(track.moods) ? track.moods.filter((mood): mood is string => typeof mood === 'string') : [],
    }];
  });
}

export const useTrackMakerStore = defineStore('trackMaker', () => {
  const settings = useSettingsStore();
  const jobs = useJobsStore();

  const workshops = reactive(new Map<TrackOwner, Workshop>());
  const watching = new Set<Subscription>();
  let keys = 0;

  function workshop(owner: TrackOwner): Workshop {
    if (!workshops.has(owner)) workshops.set(owner, emptyWorkshop());
    return workshops.get(owner)!;
  }

  const connections = computed(() => settings.connections.filter((entry) => entry.type === 'music'));
  const defaultConnection = computed(() => settings.defaultConnectionForRole('music.connection_id') || null);

  /** Follow an action to its end; `see` returns true when it needs no more. */
  function follow(messageKey: string, see: (progress: ActionProgress) => boolean): void {
    let done = false;
    const watch = sync.observeAction(messageKey).subscribe((progress) => {
      if (done || !see(progress)) return;
      done = true;
      // Left in the queue a failed one would hold up the next.
      if (progress.row?.state === 'failed' && progress.row.seq !== undefined) void sync.discardFailed(progress.row.seq);
      queueMicrotask(() => {
        watch.unsubscribe();
        watching.delete(watch);
      });
    });
    watching.add(watch);
  }

  function addPrompts(owner: TrackOwner, prompts: readonly Omit<TrackPrompt, 'key'>[]): void {
    workshop(owner).prompts.push(...prompts.map((prompt) => ({ ...prompt, key: (keys += 1) })));
  }

  // --- Prompts --------------------------------------------------------------------

  /** Prompts from the mood, its sound in Settings and the user's words. No model is asked. */
  async function plainPrompts(owner: TrackOwner, wish: TrackWish): Promise<void> {
    const shop = workshop(owner);
    shop.error = '';
    try {
      const moods = wish.moods.length > 0 ? wish.moods : [''];
      const made = await Promise.all(
        Array.from({ length: wish.count }, async (_, at) => {
          const mood = moods[at % moods.length]!;
          const round = Math.floor(at / moods.length) + 1;
          const { prompt } = await sync.media.musicPrompt({ mood, words: wish.words.trim() });
          const name = titled(mood || 'track');
          const twice = at + moods.length < wish.count || round > 1;
          return { prompt, moods: mood ? [mood] : [], name: twice ? `${name} ${round}` : name };
        }),
      );
      addPrompts(owner, made);
    } catch (err) {
      shop.error = toUiError(err).message;
    }
  }

  /** Let the guided-add model write the prompts: one text call for all of them. */
  function writePrompts(owner: TrackOwner, wish: TrackWish): void {
    const shop = workshop(owner);
    if (shop.writing) return;
    shop.writing = true;
    shop.error = '';
    const end = (error = ''): true => {
      shop.writing = false;
      shop.error = error;
      return true;
    };
    const style = settings.effectiveValues.prompting as { music?: { style?: string } } | undefined;
    sync.guided.card({ kind: 'music', brief: trackBrief(wish, style?.music?.style ?? '') }, undefined, { tracks: true }).then(
      ({ messageKey }) =>
        follow(messageKey, ({ row, job }) => {
          if (row?.state === 'failed') return end(toUiError(row.error).message);
          if (row && row.state !== 'done') return false;
          const result = row?.result as { kind?: string; error?: string | null } | null | undefined;
          const answer = job?.artifacts?.find((artifact) => artifact.kind === 'guided');
          const prompts = answer?.kind === 'guided' ? promptsOf(answer.row.artifact) : [];
          if (prompts.length === 0) return end(result?.kind === 'cancelled' ? '' : result?.error || 'The model wrote no prompts. Try again.');
          addPrompts(owner, prompts);
          return end();
        }),
      (err: unknown) => end(toUiError(err).message),
    );
  }

  // --- Tracks ---------------------------------------------------------------------

  /** Queue a track for every prompt; they are made one after the other. */
  async function make(owner: TrackOwner, options: TrackOptions): Promise<void> {
    const shop = workshop(owner);
    shop.error = '';
    for (const prompt of [...shop.prompts]) {
      const payload: MusicPayload = {
        prompt: prompt.prompt.trim(),
        moods: prompt.moods,
        ...(prompt.name.trim() ? { name: prompt.name.trim() } : {}),
        ...(options.categories.length > 0 ? { categories: options.categories } : {}),
        ...(options.seconds ? { seconds: options.seconds } : {}),
        ...(options.connectionId ? { connection_id: options.connectionId } : {}),
      };
      try {
        const { messageKey } = await sync.makeTrack(owner, payload);
        shop.prompts = shop.prompts.filter((one) => one.key !== prompt.key);
        shop.made.push({ key: prompt.key, messageKey, name: prompt.name.trim() || 'Track', state: 'waiting', error: '', assetId: null, job: null });
        const track = shop.made.at(-1)!;
        follow(messageKey, (progress) => see(track, progress));
      } catch (err) {
        // The prompts not sent stay to be sent again.
        shop.error = toUiError(err).message;
        return;
      }
    }
  }

  function see(track: MadeTrack, { row, job }: ActionProgress): boolean {
    if (job) track.job = job;
    if (row?.state === 'failed') return fail(track, toUiError(row.error).message);
    if (row && row.state !== 'done') {
      track.state = job?.state === 'running' ? 'making' : 'waiting';
      return false;
    }
    const result = row?.result as { kind?: string; error?: string | null; outcome?: { asset_id?: unknown } } | null | undefined;
    const id = result?.outcome?.asset_id;
    if (typeof id !== 'string') return fail(track, result?.kind === 'cancelled' ? 'Stopped.' : result?.error || 'No track came back.');
    track.state = 'done';
    track.assetId = id;
    return true;
  }

  function fail(track: MadeTrack, error: string): true {
    track.state = 'failed';
    track.error = error;
    return true;
  }

  async function stop(owner: TrackOwner, track: MadeTrack): Promise<void> {
    if (!track.job) {
      // Still in this browser: taken back before it was sent.
      settle(owner, track);
      await sync.stopAction(null, track.messageKey).catch(() => undefined);
      return;
    }
    const result = await jobs.cancelJob(track.job);
    track.error = result.ok ? '' : (result.reason ?? result.error?.message ?? 'It could not be stopped.');
  }

  /** Nothing is left to decide about it here. */
  function settle(owner: TrackOwner, track: MadeTrack): void {
    const shop = workshop(owner);
    shop.made = shop.made.filter((one) => one.key !== track.key);
  }

  function removePrompt(owner: TrackOwner, key: number): void {
    const shop = workshop(owner);
    shop.prompts = shop.prompts.filter((one) => one.key !== key);
  }

  onScopeDispose(() => watching.forEach((watch) => watch.unsubscribe()));

  return {
    workshop, connections, defaultConnection, plainPrompts, writePrompts, addPrompts, removePrompt, make, stop, settle,
  };
});
