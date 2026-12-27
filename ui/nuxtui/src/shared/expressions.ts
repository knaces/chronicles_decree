// Which feeling each reply shows. The server stores a name on the reply that
// chose one; a reply without keeps its speaker's last (server/docs/expressions.md).

export interface ExpressionSpeaker {
  member_id: string;
  entity_kind: string;
  entity_id: string;
  pictures: readonly { name: string; media_id: string }[];
}

export interface ExpressionRow {
  id: string;
  role: string;
  origin: string;
  member_id: string;
  position: number;
  meta?: object;
}

/** A picture that a reply shows by its id. */
export interface ChosenPicture {
  name: string;
  entity_kind: string;
  entity_id: string;
  media_id: string;
}

export interface RowFeeling {
  speaker: ExpressionSpeaker;
  /** Empty until the speaker has shown a feeling. */
  name: string;
}

export interface Feelings {
  byRow: Map<string, RowFeeling>;
  /** Latest name per speaker (`member_id`, empty for the card). */
  latest: Map<string, string>;
  /** A reply names a picture the list does not have: the list is out of date. */
  unknown: string[];
}

/** The `member_id` of the speaker who wrote a reply; null when none can show a picture. */
export function speakerIdOf(row: Pick<ExpressionRow, 'role' | 'origin' | 'member_id'>): string | null {
  if (row.role !== 'assistant') return null;
  if (row.origin !== 'party') return '';
  return row.member_id || null;
}

export function feelingsOf(
  rows: readonly ExpressionRow[],
  speakers: readonly ExpressionSpeaker[],
  chosen: readonly ChosenPicture[] = [],
): Feelings {
  const byMember = new Map(speakers.map((speaker) => [speaker.member_id, speaker]));
  const out: Feelings = { byRow: new Map(), latest: new Map(), unknown: [] };
  for (const row of [...rows].sort((a, b) => a.position - b.position)) {
    const memberId = speakerIdOf(row);
    const speaker = memberId === null ? undefined : byMember.get(memberId);
    if (!speaker) continue;
    const stored = (row.meta as { expression?: unknown } | undefined)?.expression;
    if (typeof stored === 'string' && stored) {
      if ([...speaker.pictures, ...chosen].some((picture) => picture.name === stored)) {
        out.latest.set(speaker.member_id, stored);
      } else {
        out.unknown.push(`${speaker.member_id}:${stored}`);
      }
    }
    const name = out.latest.get(speaker.member_id) ?? '';
    if (name || speaker.pictures.length > 0) out.byRow.set(row.id, { speaker, name });
  }
  return out;
}

const TAG_PREFIX = 'expression:';

/** The feeling a gallery picture is tagged with, if any. */
export function expressionTag(tags: readonly string[]): string {
  const tag = tags.find((entry) => entry.toLowerCase().startsWith(TAG_PREFIX));
  return tag ? tag.slice(TAG_PREFIX.length) : '';
}

/** `tags` with the picture's feeling replaced; a blank name removes it. */
export function withExpressionTag(tags: readonly string[], name: string): string[] {
  const rest = tags.filter((entry) => !entry.toLowerCase().startsWith(TAG_PREFIX));
  const clean = name.trim().toLowerCase().replace(/\s+/g, '_');
  return clean ? [...rest, `${TAG_PREFIX}${clean}`] : rest;
}

const MOOD_LINE = 'Facial expression: ';

/** A picture prompt that asks for `mood` in place of the one asked for before. */
export function withMoodLine(prompt: string, before: string, mood: string): string {
  const lines = prompt.split('\n').filter((line) => !before || line.trim() !== `${MOOD_LINE}${before}`);
  return (mood ? [...lines, `${MOOD_LINE}${mood}`] : lines).join('\n').trim();
}
