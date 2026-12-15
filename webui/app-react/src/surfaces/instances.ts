// The client identity of one surface instance (ui-remaining-surfaces.md 5.2 and
// section 6, "Instance rules"): `party@chat:12`, `turn-detail@chat:12#turn:7`,
// `settings@global`, `guided@chat:12#universe#greeting`, `dev`.
//
// THIS STRING IS CLIENT IDENTITY ONLY. It names a tab, a window key, and a popout
// name; it is never a UI-state row key. Durable surface state is addressed by
// `(ui_id, namespace='surfaces', key=<surfaceKey>, scope='chat:<id>')`, where the
// chat is the row's scope column, never a parsed key suffix (D-16, ui-state-store.md 6).
//
// `surfaceInstanceKey` is the one serializer and refuses a shape its def does not
// allow (a chat surface with no chat id, a turn on a non-turn surface). The parser
// is total: user and URL input produce a discriminated result, never a throw.
// `tab` is deliberately absent from the key -- one chat-settings window serves
// every tab -- and travels as a search param instead (P5.1b, R-1): the body owns
// it in `instance-tab.ts`, and `popoutTargetFor` projects it when the store has
// one.
//
// The chat scope keeps the router's own chat-id alphabet (`host/url.ts`
// `isChatId`): a numeric id stays a number, an alphanumeric id stays the raw
// string, so `chat:abc` parses here exactly when `/chat/abc` routes. Anything the
// router rejects is `bad-scope`. `popoutTargetFor` is the one key -> P1 target
// projection, so the popout URL and the instance key never diverge (R-1).

import type { PopoutTarget } from "../host/popouts";
import { isChatId } from "../host/url";
import { peekTab } from "./instance-tab";
import { surfaceFor } from "./registry";
import type { SurfaceInstance, SurfaceKind } from "./types";

const CHAT_SCOPE = "chat:";
const GLOBAL_SCOPE = "global";
const TURN_FRAGMENT = "turn:";
const DIGITS = /^\d+$/;

function positiveInt(segment: string): number | null {
  if (!DIGITS.test(segment)) return null;
  const value = Number(segment);
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/**
 * A `chat:<id>` scope segment: a positive integer reads back as a number (the
 * documented examples), anything else keeps the raw string when the router's chat
 * id grammar accepts it, and junk is `null`.
 */
function chatSegment(segment: string): number | string | null {
  if (segment.length === 0) return null;
  const value = positiveInt(segment);
  if (value !== null) return value;
  return isChatId(segment) ? segment : null;
}

function chatScope(chatId: number | string, name: string): string {
  if (typeof chatId === "number") {
    if (!Number.isSafeInteger(chatId) || chatId <= 0) {
      throw new Error(`surfaces: ${name} has a chatId that is not a positive integer`);
    }
    return `${CHAT_SCOPE}${chatId}`;
  }
  if (!isChatId(chatId)) {
    throw new Error(`surfaces: ${name} has a chatId outside the chat id grammar`);
  }
  return `${CHAT_SCOPE}${chatId}`;
}

/**
 * The tab id / window key of one instance. Throws on a kind the registry does not
 * know and on a shape its instance rule forbids: both are programmer errors, not
 * user input, and a silently lossy key would collide two instances.
 */
export function surfaceInstanceKey(instance: SurfaceInstance): string {
  const def = surfaceFor(instance.kind);
  if (def === undefined) {
    throw new Error(`surfaces: cannot key unregistered kind "${instance.kind}"`);
  }
  const name = `"${instance.kind}"`;
  let key = instance.kind;

  if (def.instance === "global") {
    key += `@${GLOBAL_SCOPE}`;
  } else if (instance.chatId !== undefined) {
    key += `@${chatScope(instance.chatId, name)}`;
  } else if (def.instance === "chat" || def.instance === "chat+turn") {
    throw new Error(`surfaces: ${name} is chat-scoped and needs a chatId`);
  }

  if (instance.turnId !== undefined) {
    if (def.instance !== "chat+turn") {
      throw new Error(`surfaces: ${name} has no turn in its instance key`);
    }
    if (!Number.isSafeInteger(instance.turnId) || instance.turnId <= 0) {
      throw new Error(`surfaces: ${name} has a turnId that is not a positive integer`);
    }
    key += `#${TURN_FRAGMENT}${instance.turnId}`;
  }

  if (instance.key !== undefined && instance.key.length > 0) {
    if (def.instance !== "transient") {
      throw new Error(`surfaces: ${name} is not transient and carries no opaque key`);
    }
    key += `#${instance.key}`;
  }

  return key;
}

/** Why a key did not parse; every branch is user input, never a bug. */
export type SurfaceInstanceError = "empty" | "unknown-kind" | "bad-scope" | "bad-fragment";

export type ParsedSurfaceInstance =
  | { ok: true; instance: SurfaceInstance }
  | { ok: false; reason: SurfaceInstanceError; key: string };

/**
 * Total parse of `<kind>[@<scope>][#<fragment>...]`. `scope` is `global` for a
 * global kind and `chat:<n>` for a chat-scoped one; a transient kind takes either
 * or none. Fragments are `turn:<n>` for `chat+turn` and joined back into the
 * opaque `key` for a transient kind.
 */
export function parseSurfaceInstance(key: string): ParsedSurfaceInstance {
  if (key.length === 0) return { ok: false, reason: "empty", key };

  const hash = key.indexOf("#");
  const head = hash < 0 ? key : key.slice(0, hash);
  const fragments = hash < 0 ? [] : key.slice(hash + 1).split("#");
  const at = head.indexOf("@");
  const kindName = at < 0 ? head : head.slice(0, at);
  const scope = at < 0 ? undefined : head.slice(at + 1);

  const def = kindName.length === 0 ? undefined : surfaceFor(kindName as SurfaceKind);
  if (def === undefined) return { ok: false, reason: "unknown-kind", key };

  const instance: SurfaceInstance = { kind: def.kind };

  if (def.instance === "global") {
    if (scope !== GLOBAL_SCOPE) return { ok: false, reason: "bad-scope", key };
  } else if (scope !== undefined) {
    if (!scope.startsWith(CHAT_SCOPE)) return { ok: false, reason: "bad-scope", key };
    const chatId = chatSegment(scope.slice(CHAT_SCOPE.length));
    if (chatId === null) return { ok: false, reason: "bad-scope", key };
    instance.chatId = chatId;
  } else if (def.instance === "chat" || def.instance === "chat+turn") {
    return { ok: false, reason: "bad-scope", key };
  }

  if (def.instance === "chat+turn") {
    if (fragments.length === 0) return { ok: true, instance };
    if (fragments.length > 1 || !fragments[0].startsWith(TURN_FRAGMENT)) {
      return { ok: false, reason: "bad-fragment", key };
    }
    const turnId = positiveInt(fragments[0].slice(TURN_FRAGMENT.length));
    if (turnId === null) return { ok: false, reason: "bad-fragment", key };
    instance.turnId = turnId;
    return { ok: true, instance };
  }

  if (fragments.length === 0) return { ok: true, instance };
  if (def.instance !== "transient") return { ok: false, reason: "bad-fragment", key };
  const extra = fragments.join("#");
  if (extra.length === 0) return { ok: false, reason: "bad-fragment", key };
  instance.key = extra;
  return { ok: true, instance };
}

/**
 * The P1 popout target one instance key addresses (R-1): the key parser is the
 * only reader, so the popout URL and the key derive from one identity, and the
 * `turn` segment travels with `turn-detail`. `undefined` means the key has no
 * popout projection -- junk, an unregistered kind, or a def that is `route: false`
 * or not poppable, which must never produce a popout at all.
 *
 * `tab` is a search param, not part of the identity, so it is projected from the
 * instance tab store (`instance-tab.ts`) when the document has one; the tab id
 * itself is unchanged either way.
 */
export function popoutTargetFor(key: string): PopoutTarget | undefined {
  const parsed = parseSurfaceInstance(key);
  if (!parsed.ok) return undefined;
  const def = surfaceFor(parsed.instance.kind);
  if (def === undefined || !def.route || !def.popout) return undefined;
  const target: PopoutTarget = { kind: def.kind };
  if (parsed.instance.chatId !== undefined) target.chatId = parsed.instance.chatId;
  const tab = peekTab(key);
  if (tab !== undefined) target.tab = tab;
  if (parsed.instance.turnId !== undefined) target.turn = parsed.instance.turnId;
  return target;
}

/** Route search fields the `/window/<kind>` popout reads for its instance identity. */
export interface SurfaceRouteParams {
  chat?: string | null;
  turn?: string | null;
}

/**
 * The one route -> instance projection for `/window/<kind>?chat=&turn=`.
 * `undefined` means the route cannot name a live instance: an unregistered or
 * `route: false` kind, a chat-scoped kind without a valid chat id, or a
 * transient kind (never routed). A turn is optional on a `chat+turn` kind (the
 * body renders "No turn selected"); a non-positive/non-numeric turn is omitted
 * the same way. `tab` is never identity; the route seeds the instance tab store.
 */
export function surfaceInstanceFromRoute(
  kind: SurfaceKind,
  params: SurfaceRouteParams,
): SurfaceInstance | undefined {
  const def = surfaceFor(kind);
  if (def === undefined || !def.route) return undefined;
  if (def.instance === "global") return { kind: def.kind };
  if (def.instance === "transient") return undefined;
  const chat = params.chat ?? "";
  if (!isChatId(chat)) return undefined;
  const instance: SurfaceInstance = { kind: def.kind, chatId: chat };
  if (def.instance === "chat+turn") {
    const turnId = positiveInt(params.turn ?? "");
    if (turnId !== null) instance.turnId = turnId;
  }
  return instance;
}

/** The instance key a direct `/window/<kind>` route renders, or `undefined`. */
export function surfaceInstanceKeyFromRoute(
  kind: SurfaceKind,
  params: SurfaceRouteParams,
): string | undefined {
  const instance = surfaceInstanceFromRoute(kind, params);
  return instance === undefined ? undefined : surfaceInstanceKey(instance);
}
