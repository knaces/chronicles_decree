import { expect, it } from 'vitest';
import { lostReplyRetry, sendWasWritten } from '../lost-reply';

const row = (id: string, change: Record<string, unknown> = {}) => ({ id, role: 'assistant', member_id: '', meta: { job_id: 'j1' }, ...change });
const user = row('u1', { role: 'user', meta: {} });
const send = { actionType: 'send', payload: { text: 'Hi' } };

it('asks for the reply to a message that is already in the chat', () => {
  expect(lostReplyRetry(send, 'j1', [user], [])).toEqual({
    type: 'regenerate',
    payload: { keepThrough: 'u1', stages: [{ stage: 'main' }] },
  });
});

it('sends any other action again when nothing of it was written', () => {
  const payload = { member_ids: ['a'], after_row_id: 'u1' };
  expect(lostReplyRetry({ actionType: 'party', payload }, 'j1', [user], [])).toEqual({ type: 'party', payload });
  expect(lostReplyRetry({ actionType: 'continue' }, 'j1', [user, row('r1', { meta: { job_id: 'old' } })], [])).toEqual({
    type: 'continue',
    payload: {},
  });
});

it('keeps what was written and asks for the rest', () => {
  const main = row('r1');
  const a = row('r2', { member_id: 'a' });
  expect(lostReplyRetry(send, 'j1', [user, main], [])).toEqual({ type: 'party', payload: {} });
  expect(lostReplyRetry(send, 'j1', [user, main, a], ['a', 'b'])).toEqual({
    type: 'party',
    payload: { member_ids: ['b'] },
  });
  // Who was left is not known: the whole party again would replace what a wrote.
  expect(lostReplyRetry(send, 'j1', [user, main, a], [])).toBeNull();
});

it('knows whether a lost send got into the chat', () => {
  expect(sendWasWritten([{ role: 'user', text: 'Hi' }], 'Hi ')).toBe(true);
  expect(sendWasWritten([{ role: 'user', text: 'Hi' }, { role: 'assistant', text: 'Yes' }], 'Hi')).toBe(false);
  expect(sendWasWritten([], 'Hi')).toBe(false);
});
