// Cross-window intents (ui-remaining-surfaces.md 13 P5.3b row 14, D-19; R-16;
// P5.4b rows 5-6). One transport-bound producer and one master-only consumer
// over P1's per-UI channel (`host/sync.ts` `APP_INTENT`).
//
// Roles: every document installs (`installIntentHandler`), so every document can
// call `openTurn`/`insertComposer` -> `sendIntent`; only the master subscribes,
// so exactly one handler applies an intent. The master validates the target
// against its own state and drops anything it does not own, silently: the popout
// keeps its affordances, and no error is announced for traffic the operator did
// not ask for.
//
// Ids or text: a jump names a chat and a turn; an insert names a chat and carries
// the note body (D-4b-2). A jump is idempotent (the same target twice); an insert
// is append-only, so the same message applied twice appends twice -- that is the
// visible result the operator asked for, and the draft store owns the separator.

import type { AppIntent, HostMessage } from "../host/sync";
import { isIntentText } from "../host/sync";
import { workspaceReturnPath } from "../host/return-path";
import { chatIdFromPath, chatIdFromRoute, isChatId, windowKindFromPath } from "../host/url";
import { isValidUiId, resolveUiId } from "../host/uiid";
import { insertComposerText } from "../chat/composer/draft-store";
import { parseTurnKey } from "../chat/data/paging";
import { requestTurnJump } from "../chat/state/turn-jump";
import { numericChatId } from "./chat-scope";

/** The two HostSync members an intent needs; a fake transport satisfies it. */
export interface IntentTransport {
  subscribe(handler: (message: HostMessage) => void): () => void;
  publishIntent(intent: AppIntent): void;
}

let transport: IntentTransport | null = null;

/**
 * The document's UI segment: the build base owns it, and a document served
 * without that base (vitest's `/`, a dev sink) names the same segment in its own
 * path. `null` means this document has no UI segment at all.
 */
function documentUiId(pathname: string): string | null {
  const base = import.meta.env?.BASE_URL ?? "/";
  const segment = base.split(/[?#]/, 1)[0]?.split("/").find((part) => part.length > 0) ?? "";
  if (isValidUiId(segment)) return resolveUiId(base);
  const live = pathname.split("/").find((part) => part.length > 0) ?? "";
  return isValidUiId(live) ? live : null;
}

function documentPathname(): string | null {
  if (typeof window === "undefined") return null;
  return window.location.pathname;
}

/**
 * True in the shell document, false in a popout (`/<ui>/window/<kind>`). A
 * document with no resolvable UI segment is not a master: it can neither
 * identify its channel nor its chat.
 */
export function isMasterDocument(): boolean {
  const pathname = documentPathname();
  if (pathname === null) return false;
  const uiId = documentUiId(pathname);
  if (uiId === null) return false;
  return windowKindFromPath(pathname, uiId) === null;
}

/**
 * The chat the master is showing: its URL when that names a chat, else the
 * remembered workspace route (`host/return-path.ts` owns it), so a settings or
 * library overlay still has the chat beneath it.
 */
function activeChatId(pathname: string, uiId: string): number | null {
  const routeChat = chatIdFromPath(pathname, uiId) ?? chatIdFromRoute(workspaceReturnPath());
  return routeChat === null ? null : numericChatId(routeChat);
}

/** The one positive-int gate for the intent's `chatId` (`isChatId` + safe int). */
function intentChatId(chatId: number | undefined): number | null {
  if (chatId === undefined) return null;
  if (!isChatId(String(chatId))) return null;
  return numericChatId(chatId);
}

/**
 * Applies one intent in the master. `jump` names a turn; `insert` (D-4b-2)
 * appends its bounded text through the composer's one insert seam and focuses
 * the document. `focus` still has no consumer in this phase, so it is dropped
 * exactly like a foreign chat instead of inventing behavior here. Validation
 * drops, it never throws.
 */
function receiveIntent(message: HostMessage): void {
  if (message.type !== "APP_INTENT") return;
  if (message.intent !== "jump" && message.intent !== "insert") return;
  const chatId = intentChatId(message.chatId);
  if (chatId === null) return;
  const pathname = documentPathname();
  if (pathname === null) return;
  const uiId = documentUiId(pathname);
  if (uiId === null || activeChatId(pathname, uiId) !== chatId) return;
  if (message.intent === "insert") {
    if (!isIntentText(message.text)) return;
    insertComposerText(chatId, message.text);
    if (typeof window !== "undefined") window.focus();
    return;
  }
  const turnKey = message.turnKey;
  if (turnKey === undefined || parseTurnKey(turnKey) === null) return;
  requestTurnJump(chatId, turnKey);
  if (typeof window !== "undefined") window.focus();
}

/**
 * Binds the transport for producers in every document and subscribes only in
 * the master. The disposer unsubscribes and clears the binding; a stale disposer
 * of an older transport never clears a newer bind.
 */
export function installIntentHandler(sync: IntentTransport): () => void {
  transport = sync;
  const unsubscribe = isMasterDocument() ? sync.subscribe(receiveIntent) : null;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    unsubscribe?.();
    if (transport !== sync) return;
    transport = null;
  };
}

/** Publishes one intent; a document that never installed a transport drops it. */
export function sendIntent(intent: AppIntent): void {
  transport?.publishIntent(intent);
}

/**
 * "Open turn": a local jump target in the master, one `APP_INTENT` from a
 * popout. Never scrolls and never navigates; the stream owns the scroll.
 */
export function openTurn(chatId: number, turnId: number): void {
  const turnKey = `turn:${turnId}`;
  if (isMasterDocument()) {
    requestTurnJump(chatId, turnKey);
    return;
  }
  sendIntent({ intent: "jump", chatId, turnKey });
}

/**
 * "Insert into the composer": `insertComposerText` in the master, one
 * `APP_INTENT` carrying the text from a popout (D-4b-2). The surface never
 * touches `setText` or the textarea; the draft store is the only writer.
 */
export function insertComposer(chatId: number, text: string): void {
  if (isMasterDocument()) {
    insertComposerText(chatId, text);
    return;
  }
  sendIntent({ intent: "insert", chatId, text });
}
