import type { ChatRow } from '../contracts/wire.generated';
import type { RetryAction } from './db';
import type { OutboxRow } from './outbox';

// A server that stops loses the replies it was writing. Pure rules for what is
// left of one and how to ask for the rest as a new action.

export const LOST_REPLY = 'The reply was interrupted because the server stopped.';

/** The action for the rest of a lost job, from the chat as it is now (rows by position). */
export function lostReplyRetry(
  action: Pick<OutboxRow, 'actionType' | 'payload'>,
  jobId: string,
  rows: readonly Pick<ChatRow, 'id' | 'role' | 'member_id' | 'meta'>[],
  /** The party members it had announced. */
  announced: readonly string[],
): RetryAction | null {
  const { actionType: type, payload = {} } = action;
  const written = rows.filter((row) => row.role !== 'user' && row.meta.job_id === jobId);
  if (written.length === 0) {
    if (type === 'regenerate' || type === 'continue' || type === 'party') return { type, payload };
    // The message itself is in the chat: sending it again would double it.
    const newest = rows.at(-1);
    if (type !== 'send' || newest?.role !== 'user') return null;
    return { type: 'regenerate', payload: { keepThrough: newest.id, stages: [{ stage: 'main' }] } };
  }
  if (type === 'continue') return null;
  const members = new Set(written.map((row) => row.member_id).filter(Boolean));
  // Nobody of the party wrote yet: all of it starts again, triggers included.
  if (members.size === 0 && type !== 'party') return { type: 'party', payload: {} };
  const missing = [...new Set(announced)].filter((id) => !members.has(id));
  return missing.length > 0 ? { type: 'party', payload: { member_ids: missing } } : null;
}

/** Whether a send the server lost had written its message: then it waits for an answer. */
export function sendWasWritten(rows: readonly Pick<ChatRow, 'role' | 'text'>[], text: unknown): boolean {
  const newest = rows.at(-1);
  return newest?.role === 'user' && typeof text === 'string' && newest.text.trim() === text.trim();
}
