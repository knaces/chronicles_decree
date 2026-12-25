import { liveQuery } from 'dexie';
import { routePath } from '../contracts/endpoints';
import type { JsonObject } from '../contracts/common';
import { prefixedId } from '../shared/ids';
import { META_MIRROR_SESSION, db, getMeta } from './db';
import { enqueueIntentWithin, enqueueStopIntent } from './outbox';
import type { EnqueueIntentInput, OutboxRow } from './outbox';
import type { QueuedMethodId } from './rpc-contract';
import { ApiError, errorFromShape } from './transport';
import type { ActionRouteId } from './transport';
import { pageSessionId } from './worker-client';
import { toCloneSafe } from './worker-core';

// Actions (send, stop, regenerate, image, guided card, cancels) and saves enter
// the queue here, in the window that asked for them. The worker only drains it,
// so a click is stored even while no worker runs.

export interface ActionSubmitResult {
  outboxSeq?: number;
  messageKey: string;
  group: string;
  idempotencyKey: string;
}

export interface QueuedActionInput {
  routeId: ActionRouteId;
  routeParams?: Record<string, string | number>;
  type: string;
  payload: JsonObject;
  messageKey: string;
  group?: string;
  chatId?: string;
}

/**
 * One queue lane per owner. A cancel has a lane of its own: it never waits
 * behind the generation it cancels. So have reading aloud and drafting the
 * user's message: they neither wait for a reply nor hold one up.
 */
function actionGroup({ routeId, routeParams, type, chatId }: QueuedActionInput): string {
  const cancel = type === 'cancel';
  const id = String(routeParams?.id ?? '');
  switch (routeId) {
    case 'chats.actions.submit':
      if (type === 'speech' || type === 'draft') return `chat:${chatId ?? id}:${type}`;
      return `chat:${chatId ?? id}:${cancel ? 'cancel' : 'turn'}`;
    case 'guided.actions.submit':
      if (type === 'speech.preview') return 'guided:speech';
      return cancel ? 'guided:cancel' : 'guided:actions';
    case 'characters.actions.submit':
      return `character:${id}:${cancel ? 'cancel' : 'actions'}`;
    case 'universes.actions.submit':
      return `universe:${id}:${cancel ? 'cancel' : 'actions'}`;
  }
}

function actionIntent(input: QueuedActionInput): EnqueueIntentInput {
  const chatId =
    input.chatId ??
    (input.routeId === 'chats.actions.submit' ? String(input.routeParams?.id) : undefined);
  return {
    messageKey: input.messageKey,
    group: input.group ?? actionGroup(input),
    intentKind: 'action-stream',
    method: 'POST',
    path: routePath(input.routeId, input.routeParams),
    actionType: input.type,
    // Stores pass reactive objects; IndexedDB takes plain ones only.
    payload: toCloneSafe(input.payload, 'payload') as JsonObject,
    chatId,
  };
}

function submitResult(intent: EnqueueIntentInput, row: OutboxRow | null): ActionSubmitResult {
  return {
    outboxSeq: row?.seq,
    messageKey: intent.messageKey,
    group: intent.group,
    idempotencyKey: intent.messageKey,
  };
}

/**
 * Write to the queue only while it still belongs to this window's session. A
 * window that has not reloaded yet must not queue into the next session: the
 * account, or after a restore the data, may be another one.
 */
export function enqueueInSession<T>(enqueue: () => Promise<T>): Promise<T> {
  const session = pageSessionId();
  return db.transaction('rw', db.outbox, db.jobs, db.uiState, db.meta, async () => {
    if (session !== null && (await getMeta<string>(META_MIRROR_SESSION)) !== session) {
      throw notSent('session_ended', 'Not sent: this window is signing in again. Try again in a moment.');
    }
    return enqueue();
  });
}

function notSent(code: string, message: string): ApiError {
  return new ApiError({ status: 0, code, message, retryable: true, network: false });
}

// --- Saves ------------------------------------------------------------------

/** How long a window waits for the answer to its save. */
export const SAVE_WAIT_MS = 30_000;

/** Store a save (an RPC method and its params) behind others of its `group`. */
export async function queueSave(
  method: QueuedMethodId,
  params: Record<string, unknown>,
  group: string,
): Promise<number> {
  const row = await enqueueInSession(() =>
    enqueueIntentWithin({
      messageKey: prefixedId(method),
      group,
      intentKind: 'request',
      actionType: method,
      payload: toCloneSafe(params, 'params') as JsonObject,
    }),
  );
  return row.seq!;
}

/**
 * Wait for a queued save and take its row out of the queue. The first failure
 * settles it, a network one too: the user is still here to decide. A window that
 * goes away takes nothing out, so the queue keeps trying.
 */
export async function saveResult<T>(seq: number): Promise<T> {
  let stop = (): void => undefined;
  const row = await new Promise<OutboxRow>((resolve, reject) => {
    const take = (giveUp: boolean): Promise<void> =>
      takeSettled(seq, giveUp).then((settled) => {
        if (settled) resolve(settled);
        else if (giveUp) {
          reject(notSent('timeout', 'The server has not answered yet. It may still save this.'));
        }
      }, reject);
    const watch = liveQuery(() => db.outbox.get(seq)).subscribe({
      next: () => void take(false),
      error: reject,
    });
    const timer = setTimeout(() => void take(true), SAVE_WAIT_MS);
    stop = () => {
      watch.unsubscribe();
      clearTimeout(timer);
    };
  }).finally(() => stop());
  if (row.state === 'done') return row.result as T;
  throw row.error
    ? errorFromShape(row.error)
    : notSent('timeout', 'Not saved: no connection to the server. Try again in a moment.');
}

/** Remove and return a row that has an outcome; null while it is still open. */
function takeSettled(seq: number, giveUp: boolean): Promise<OutboxRow | null> {
  return db.transaction('rw', db.outbox, async () => {
    const row = await db.outbox.get(seq);
    if (!row) throw notSent('not_saved', 'Not saved: the queue was emptied. Try again.');
    const untried = row.state === 'pending' && !row.error;
    if (row.state === 'inflight' || (untried && !giveUp)) return null;
    await db.outbox.delete(seq);
    return row;
  });
}

export async function queueAction(input: QueuedActionInput): Promise<ActionSubmitResult> {
  const intent = actionIntent(input);
  return submitResult(intent, await enqueueInSession(() => enqueueIntentWithin(intent)));
}

export interface StopActionInput {
  chatId: string;
  messageKey: string;
  group?: string;
  /** The action to cancel; without it the server takes the oldest live one. */
  actionId?: string;
}

function cancelIntent({ chatId, messageKey, group, actionId }: StopActionInput): EnqueueIntentInput {
  return actionIntent({
    routeId: 'chats.actions.submit',
    routeParams: { id: chatId },
    type: 'cancel',
    payload: cancelPayload(actionId),
    messageKey,
    group,
  });
}

export function cancelPayload(actionId: string | undefined): JsonObject {
  return actionId ? { action_id: actionId } : {};
}

export async function queueStop(input: StopActionInput): Promise<ActionSubmitResult> {
  const cancel = cancelIntent(input);
  const row = await enqueueInSession(() => enqueueStopIntent({ chatId: input.chatId, cancel }));
  return submitResult(cancel, row);
}

/** Both or neither: the cancel preempts the running turn, the send waits behind it. */
export async function queueStopAndSend(
  stop: StopActionInput,
  message: { payload: JsonObject; messageKey: string; group?: string },
): Promise<{ cancel: ActionSubmitResult; send: ActionSubmitResult }> {
  const cancel = cancelIntent(stop);
  const send = actionIntent({
    routeId: 'chats.actions.submit',
    routeParams: { id: stop.chatId },
    type: 'send',
    ...message,
  });
  const rows = await enqueueInSession(async () => ({
    cancel: await enqueueIntentWithin(cancel),
    send: await enqueueIntentWithin(send),
  }));
  return { cancel: submitResult(cancel, rows.cancel), send: submitResult(send, rows.send) };
}
