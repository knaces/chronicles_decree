import { liveQuery } from 'dexie';
import { routePath } from '../contracts/endpoints';
import type { JsonObject } from '../contracts/common';
import { prefixedId } from '../shared/ids';
import { META_MIRROR_SESSION, db, getMeta } from './db';
import { enqueueIntentWithin, enqueueStopIntent } from './outbox';
import type { EnqueueIntentInput, OutboxRow } from './outbox';
import type { QueuedMethodId } from './rpc-contract';
import { ApiError, errorFromShape, isNetworkFailure } from './transport';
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
  /** The text of this send is the chat's draft. */
  fromDraft?: boolean;
  /** Wait until the server has this action. */
  afterMessageKey?: string;
  about?: JsonObject;
}

/**
 * One queue lane per owner. A cancel has a lane of its own: it never waits
 * behind the generation it cancels. So have reading aloud, drafting the user's
 * message, rewording a reply, making music and a chat's pictures: they never
 * hold up a reply.
 */
function actionGroup({ routeId, routeParams, type, chatId }: QueuedActionInput): string {
  const cancel = type === 'cancel';
  const id = String(routeParams?.id ?? '');
  switch (routeId) {
    case 'chats.actions.submit':
      if (type === 'image' || type === 'image.regenerate') return `chat:${chatId ?? id}:image`;
      if (type === 'speech' || type === 'draft' || type === 'reword' || type === 'music') return `chat:${chatId ?? id}:${type}`;
      return `chat:${chatId ?? id}:${cancel ? 'cancel' : 'turn'}`;
    case 'guided.actions.submit':
      if (type === 'speech.preview') return 'guided:speech';
      if (type === 'music.generate') return 'guided:music';
      return cancel ? 'guided:cancel' : 'guided:actions';
    case 'characters.actions.submit':
      return `character:${id}:${cancel ? 'cancel' : 'actions'}`;
    case 'universes.actions.submit':
      if (type === 'music.generate') return `universe:${id}:music`;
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
    fromDraft: input.fromDraft,
    afterMessageKey: input.afterMessageKey,
    about: input.about && (toCloneSafe(input.about, 'about') as JsonObject),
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

/** Typed text of a note; a field left out keeps its value. */
export interface NoteText {
  title?: string;
  text?: string;
}

/** What a note is saved with; a new one can be about a character. */
export type NoteWrite = NoteText & { create: boolean; character_id?: string };

/** A note's typed text on its way to the server, shown in place of the stored one. */
export interface NoteEdit extends NoteText {
  id: string;
  /** The note does not exist on the server yet. */
  create: boolean;
  /** The character a new note is about. */
  character_id?: string;
  failed: boolean;
  offline: boolean;
  message: string;
}

/** Pause in typing after which a note is sent. */
export const NOTE_PAUSE_MS = 800;

const noteKey = (chatId: string, noteId: string): string => `note:${chatId}:${noteId}`;

/**
 * Keep a note's typed text. One row per note holds the latest text, so any
 * number of keystrokes is one save, and a reload or a lost connection loses none.
 */
export async function queueNoteText(
  chatId: string,
  noteId: string,
  { create, ...typed }: NoteWrite,
): Promise<void> {
  const messageKey = noteKey(chatId, noteId);
  await enqueueInSession(async () => {
    const open = await db.outbox.where('messageKey').equals(messageKey).first();
    const kept = open && open.state !== 'done' ? open.payload : undefined;
    return enqueueIntentWithin({
      messageKey,
      group: `chat:${chatId}:saves`,
      chatId,
      intentKind: 'request',
      actionType: 'chats.starred.write',
      payload: { ...kept, chatId, noteId, create, ...typed },
      retryAt: Date.now() + NOTE_PAUSE_MS,
    });
  });
}

/** Forget typed text that was not sent, because its note goes away. */
export async function dropNoteText(chatId: string, noteId: string): Promise<void> {
  await db.outbox
    .where('messageKey')
    .equals(noteKey(chatId, noteId))
    .filter((row) => row.state !== 'inflight')
    .delete();
}

/** The chat's typed note texts that the server does not have yet. */
export async function noteEdits(chatId: string): Promise<NoteEdit[]> {
  const rows = await db.outbox
    .where('group')
    .equals(`chat:${chatId}:saves`)
    .filter((row) => row.actionType === 'chats.starred.write' && row.state !== 'done')
    .toArray();
  return rows.map(({ payload, state, error }) => ({
    id: String(payload?.noteId),
    create: payload?.create === true,
    ...(typeof payload?.title === 'string' ? { title: payload.title } : {}),
    ...(typeof payload?.text === 'string' ? { text: payload.text } : {}),
    ...(typeof payload?.character_id === 'string' ? { character_id: payload.character_id } : {}),
    failed: state === 'failed',
    offline: state !== 'failed' && isNetworkFailure(error),
    message: error?.message ?? '',
  }));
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
  message: { payload: JsonObject; messageKey: string; group?: string; fromDraft?: boolean },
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
