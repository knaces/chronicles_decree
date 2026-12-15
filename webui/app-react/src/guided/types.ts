// Guided generation vocabulary (ui-collections-guided.md 5.4). Generation only:
// inputs, requests, and statuses. It never holds a second draft of the
// generated universe/character/scenario/greetings; the host draft is the only
// target for an accepted result.
//
// One session is `guidedSessionKey(hostSurfaceId, hostEntityKey, kind)`. A
// different host entity starts a fresh session, and the key (not a component
// closure) is what the floating window, the request log, and the host save
// share.

import type {
  GuidedCardResult,
  GuidedDraftKind,
  GuidedWireBody,
  UniverseScenario,
} from "../api/entities";

/** The wire kind set is the single owner; the store only names it `GuidedKind`. */
export type GuidedKind = GuidedDraftKind;

/** Opaque host-supplied context; the store only carries it. */
export type GuidedContext = Record<string, unknown>;

/** The reference toggles and sampled examples sent with a draft. */
export interface GuidedRefs {
  includeLore?: boolean;
  includeCharacters?: boolean;
  examples?: UniverseScenario[];
  scenario?: UniverseScenario;
  existing?: string[];
}

/** The editable input panel of one session. */
export interface GuidedInputs {
  connectionId: string;
  brief: string;
  refs: GuidedRefs;
  count: number;
  context?: GuidedContext;
}

/** One generated artifact; the same shape the guided card route returns. */
export type GuidedResult = GuidedCardResult;

export type GuidedRequestStatus = "pending" | "running" | "done" | "error";

/** One request. `body` is frozen at start so Retry re-POSTs it unchanged. */
export interface GuidedRequest {
  id: string;
  kind: GuidedKind;
  label: string;
  body: GuidedRequestBody;
  status: GuidedRequestStatus;
  attempts: number;
  result?: GuidedResult;
  error?: string;
  accepted: boolean;
  createdAt: number;
}

/** The exact preview/generation body, frozen per request; the wire owns it. */
export type GuidedRequestBody = GuidedWireBody;

export interface GuidedKindState {
  inputs: GuidedInputs;
  requests: GuidedRequest[];
}

/** One host+kind session; `byKind` stays the plan's shape. */
export interface GuidedState {
  byKind: Record<GuidedKind, GuidedKindState>;
}

/** Session key -> session. The key is the only index; there is no selection. */
export type GuidedStoreState = Record<string, GuidedState>;

export const GUIDED_KINDS: readonly GuidedKind[] = [
  "universe",
  "character",
  "scenario",
  "greeting",
];

export function isGuidedKind(value: string): value is GuidedKind {
  return (GUIDED_KINDS as readonly string[]).includes(value);
}

export function guidedSessionKey(
  hostSurfaceId: string,
  hostEntityKey: string,
  kind: GuidedKind,
): string {
  return `${hostSurfaceId}#${hostEntityKey}#${kind}`;
}

export interface GuidedSessionParts {
  hostSurfaceId: string;
  hostEntityKey: string;
  kind: GuidedKind;
}

/** Splits a session key; null for a malformed key or an unknown kind. */
export function parseGuidedSessionKey(key: string): GuidedSessionParts | null {
  const last = key.lastIndexOf("#");
  if (last < 0) return null;
  const kind = key.slice(last + 1);
  if (!isGuidedKind(kind)) return null;
  const rest = key.slice(0, last);
  const first = rest.indexOf("#");
  if (first < 0) return null;
  const hostSurfaceId = rest.slice(0, first);
  const hostEntityKey = rest.slice(first + 1);
  if (hostSurfaceId === "" || hostEntityKey === "") return null;
  return { hostSurfaceId, hostEntityKey, kind };
}

export function defaultGuidedInputs(): GuidedInputs {
  return { connectionId: "", brief: "", refs: {}, count: 1 };
}

function emptyKindState(): GuidedKindState {
  return { inputs: defaultGuidedInputs(), requests: [] };
}

/** A pristine session; every kind slot exists so indexing never guesses. */
export function emptyGuidedState(): GuidedState {
  return {
    byKind: {
      universe: emptyKindState(),
      character: emptyKindState(),
      scenario: emptyKindState(),
      greeting: emptyKindState(),
    },
  };
}

/** Non-reactive session read for hosts and tests. */
export function getGuidedSession(
  state: GuidedStoreState,
  sessionKey: string,
): GuidedState | undefined {
  return state[sessionKey];
}
