// What a track of music is made of: its moods and categories are tags, its
// level and end are measured once from the decoded sound (server/docs/music.md).

import type { Sound } from '@/contracts/wire.generated';

export const MOOD_PREFIX = 'mood:';
export const CATEGORY_PREFIX = 'category:';

/** Offered where no track has a mood yet; any other name works too. */
export const COMMON_MOODS: readonly string[] = [
  'calm', 'cheerful', 'romantic', 'sad', 'mysterious', 'tense', 'dark', 'battle', 'triumphant',
];

export const MUSIC_MODE_OPTIONS = [
  { label: 'No music', value: 'off' },
  { label: 'I do', value: 'me' },
  { label: 'The story', value: 'choose' },
  { label: 'The story, with new tracks', value: 'create' },
];

/** The story names moods, whether it may have tracks made or not. */
export function storyChooses(mode: unknown): boolean {
  return mode === 'choose' || mode === 'create';
}

/** A mood of the settings and how music for it sounds. */
export interface MoodSound {
  name: string;
  sound: string;
}

export const MUSIC_LIMIT_KEYS = ['music.auto_max', 'music.auto_turns', 'music.auto_rest', 'music.per_mood'] as const;

export const TRACK_ACCEPT = 'audio/mpeg,audio/ogg,audio/flac,audio/wav,audio/aac,audio/mp4,.mp3,.ogg,.opus,.flac,.wav,.aac,.m4a';
export const TRACK_MAX_BYTES = 20 * 1024 * 1024;

export interface TrackTags {
  moods: string[];
  categories: string[];
  others: string[];
}

function after(tag: string, prefix: string): string | null {
  return tag.toLowerCase().startsWith(prefix) ? tag.slice(prefix.length).trim() : null;
}

export function splitTrackTags(tags: readonly string[]): TrackTags {
  const out: TrackTags = { moods: [], categories: [], others: [] };
  for (const tag of tags) {
    const mood = after(tag, MOOD_PREFIX);
    const category = after(tag, CATEGORY_PREFIX);
    if (mood) out.moods.push(mood);
    else if (category) out.categories.push(category);
    else out.others.push(tag);
  }
  return out;
}

export function joinTrackTags({ moods, categories, others }: TrackTags): string[] {
  return [...moods.map((mood) => MOOD_PREFIX + mood), ...categories.map((name) => CATEGORY_PREFIX + name), ...others];
}

/** Every different word once, in the order of the alphabet. */
export function distinctWords(lists: readonly (readonly string[])[]): string[] {
  const seen = new Map<string, string>();
  for (const word of lists.flat()) if (!seen.has(word.toLowerCase())) seen.set(word.toLowerCase(), word);
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export function trackLength(seconds: number): string {
  const whole = Math.round(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

/** Why a file cannot be a track, or null. */
export function trackFileError(file: { name: string; size: number }): string | null {
  if (file.size <= 0) return `${file.name}: the file is empty.`;
  if (file.size > TRACK_MAX_BYTES) return `${file.name}: larger than ${TRACK_MAX_BYTES / (1024 * 1024)} MiB.`;
  return null;
}

/** Tracks are turned down to this level; most recordings are above it. */
const EVEN_LEVEL_DB = -20;

/** The volume, 0 to 1, that makes this track as loud as the others. */
export function evenVolume(sound: Sound | null | undefined): number {
  return Math.min(1, 10 ** ((EVEN_LEVEL_DB - (sound?.loudness ?? -14)) / 20));
}

const WINDOW_SECONDS = 0.25;
/** This far under the average a passage counts as silent, or as faded out. */
const SILENT_DB = 30;
const FADED_DB = 18;

/** Length, average level and the second from which only the fade-out is left. */
export function measureSound(channels: readonly Float32Array[], rate: number): Sound | null {
  const length = channels[0]?.length ?? 0;
  if (length === 0 || rate <= 0) return null;
  const size = Math.max(1, Math.round(rate * WINDOW_SECONDS));
  const powers: number[] = [];
  for (let start = 0; start < length; start += size) {
    const end = Math.min(length, start + size);
    let sum = 0;
    for (const channel of channels) for (let i = start; i < end; i += 1) sum += channel[i]! ** 2;
    powers.push(sum / ((end - start) * channels.length));
  }
  const mean = (list: readonly number[]): number => list.reduce((sum, power) => sum + power, 0) / list.length;
  const overall = mean(powers);
  if (!(overall > 0)) return null;
  const heard = mean(powers.filter((power) => power >= overall / 10 ** (SILENT_DB / 10)));
  let last = powers.length - 1;
  while (last > 0 && powers[last]! < heard / 10 ** (FADED_DB / 10)) last -= 1;
  const seconds = length / rate;
  const db = 10 * Math.log10(heard);
  return {
    seconds,
    loudness: Math.max(-120, Math.min(0, db)),
    ends: Math.min(seconds, (last + 1) * WINDOW_SECONDS),
  };
}
