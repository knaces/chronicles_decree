import { routePath } from '../contracts/endpoints';
import type { JsonObject } from '../contracts/common';
import { META_MIRROR_SESSION, db, getMeta } from './db';
import { enqueueIntentWithin, enqueueStopIntent } from './outbox';
import type { EnqueueIntentInput, OutboxRow } from './outbox';
import { ApiError } from './transport';
import type { ActionRouteId } from './transport';
import { pageSessionId } from './worker-client';
import { toCloneSafe } from './worker-core';

// Actions (send, stop, regenerate, image, guided card, cancels) enter the queue
// here, in the window that asked for them. The worker only drains it, so a click
// is stored even while no worker runs.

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
 * behind the generation it cancels.
 */
function actionGroup({ routeId, routeParams, type, chatId }: QueuedActionInput): string {
  const cancel = type === 'cancel';
  const id = String(routeParams?.id ?? '');
  switch (routeId) {
    case 'chats.actions.submit':
      return `chat:${chatId ?? id}:${cancel ? 'cancel' : 'turn'}`;
    case 'guided.actions.submit':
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
function enqueueInSession<T>(enqueue: () => Promise<T>): Promise<T> {
  const session = pageSessionId();
  return db.transaction('rw', db.outbox, db.jobs, db.meta, async () => {
    if (session !== null && (await getMeta<string>(META_MIRROR_SESSION)) !== session) {
      throw new ApiError({
        status: 0,
        code: 'session_ended',
        message: 'Not sent: this window is signing in again. Try again in a moment.',
        retryable: true,
        network: false,
      });
    }
    return enqueue();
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
