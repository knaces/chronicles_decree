// Pictures a chat makes without being asked: their settings and what those come
// to in one sentence. The rule itself is the server's (internal/images/limit.go).
export const AUTO_PICTURE_GROUP = 'Automatic pictures';

export const AUTO_PICTURE_KEYS = [
  'image.auto_every',
  'image.auto_max',
  'image.auto_turns',
  'image.auto_rest',
  'image.auto_per_speaker',
  'image.scenes_per_place',
] as const;

const count = (n: number, one: string): string => (n === 1 ? `1 ${one}` : `${n} ${one}s`);

/** The settings in words; `value` gives what applies for a key. */
export function autoPictureSummary(value: (key: string) => unknown): string {
  const number = (key: string): number => {
    const raw = value(key);
    return typeof raw === 'number' && Number.isFinite(raw) ? raw : 0;
  };
  const every = number('image.auto_every');
  const max = number('image.auto_max');
  const rest = number('image.auto_rest');
  const start =
    every > 0
      ? `A picture after every ${every === 1 ? 'reply' : `${every} replies`}, and when a reply asks for one.`
      : 'A picture only when a reply asks for one.';
  const limits = [
    ...(max > 0 ? [`at most ${max} every ${count(Math.max(number('image.auto_turns'), 1), 'turn')}`] : []),
    ...(rest > 0 ? [`${count(rest, 'turn')} of rest after each`] : []),
  ].join(', ');
  if (!limits) return `${start} No limit.`;
  const lane = value('image.auto_per_speaker') === true ? ', for each speaker' : '';
  return `${start} ${limits.charAt(0).toUpperCase()}${limits.slice(1)}${lane}. One without room waits until there is some, unless a newer one replaces it.`;
}
