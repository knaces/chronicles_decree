// Canonical action/operation -> server job kind vocabulary shared by sync,
// stores, and activity helpers. Pure and transport-free.

/** Text-generation job kinds (Activity chat filter / ownership / toasts). */
export const TEXT_JOB_KINDS = ['reply', 'continue', 'regenerate'] as const;
export type TextJobKind = (typeof TEXT_JOB_KINDS)[number];

// Action/operation type -> job kind table. `party` is intentionally a
// `regenerate` job (party regeneration shares the regenerate job lifecycle);
// activity titles distinguish it by the action type label.
// `cancel` is a job-less action: it is filtered out before job projection and
// falls back to `reply` only as the non-job default alongside `send` and any
// unknown type (there is no distinct cancel job kind).
const ACTION_JOB_KIND_TABLE: Readonly<Record<string, string>> = {
  send: 'reply',
  regenerate: 'regenerate',
  continue: 'continue',
  party: 'regenerate',
  image: 'image',
  'image.regenerate': 'image',
  'image.generate': 'entity_image',
  speech: 'tts',
  draft: 'draft',
  reword: 'reword',
  'speech.preview': 'tts',
  music: 'music',
  'music.generate': 'music',
  card: 'guided',
};

const TEXT_ACTIONS: ReadonlySet<string> = new Set(['send', 'regenerate', 'continue', 'party']);

/** An action that writes a reply. */
export function isTextAction(type: string | null | undefined): boolean {
  return type != null && TEXT_ACTIONS.has(type);
}

/** Work with a queue lane of its own: it never counts as the chat being busy. */
const SIDE_JOB_KINDS: ReadonlySet<string> = new Set(['tts', 'draft', 'reword', 'music', 'image']);

export function isSideJobKind(kind: string | null | undefined): boolean {
  return kind != null && SIDE_JOB_KINDS.has(kind);
}

/**
 * Server job kind for an action/operation type. Unknown types (including the
 * job-less `cancel`) fall back to the non-job default `reply`. A party action
 * that names members or the world adds their replies, so it is a `reply` too.
 */
export function jobKindFor(type: string, payload?: unknown): string {
  if (type === 'party' && payload && typeof payload === 'object' && ('member_ids' in payload || 'world' in payload)) return 'reply';
  return ACTION_JOB_KIND_TABLE[type] ?? 'reply';
}

/** `JobResponse.work` of a party action that has no job yet. */
export function partyWork(payload: Record<string, unknown> | null): string {
  if (payload?.world === true) return 'world';
  return payload && 'member_ids' in payload ? 'party_reply' : 'party';
}

/**
 * True for work of the guided dialog. Voice previews and tracks for the user's
 * own music share its profile-wide queue but are none of its business.
 */
export function isGuidedWork(kind: string | null | undefined, ownerKind: string | null | undefined): boolean {
  return kind === 'guided' || (ownerKind === 'guided' && kind !== 'tts' && kind !== 'music');
}

/** True for text-generation job kinds (`reply`, `continue`, `regenerate`). */
export function isTextJobKind(kind: string): boolean {
  return (TEXT_JOB_KINDS as readonly string[]).includes(kind);
}

/**
 * The party member a stage writes for; empty for every other stage. One seen
 * first after a reconnect has only its name.
 */
export function stageMemberId(stage: { id: string; kind?: string; member_id?: string }): string {
  if (stage.member_id && (stage.kind || stage.id).startsWith('party')) return stage.member_id;
  return /^party:(?!group$)(.+)$/.exec(stage.id)?.[1] ?? '';
}
