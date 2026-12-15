// In-memory guided generation sessions (ui-collections-guided.md 5.4). The
// store is keyed by `guidedSessionKey`; nothing clears on mount or unmount, and
// no request is cancelled when the window closes. A host save removes accepted
// (inserted) results only, so a still-running request stays pending. Reset is
// the one explicit clear and it touches only that session's inputs/requests.
//
// `applyGuided` and every host draft setter live in the host: the store never
// imports a host draft and never stores a component closure. A completed but
// unaccepted result stays in the log until Finish inserts it or reset clears it.

import { createStore } from "zustand/vanilla";
import type { StoreApi } from "zustand/vanilla";
import { guidedCard } from "../api/entities";
import type { GuidedGreetingSource, GuidedScenarioSource } from "../api/entities";
import {
  emptyGuidedState,
  parseGuidedSessionKey,
} from "./types";
import type {
  GuidedContext,
  GuidedInputs,
  GuidedKind,
  GuidedRefs,
  GuidedRequestBody,
  GuidedRequest,
  GuidedResult,
  GuidedStoreState,
} from "./types";

/** What one Generate click hands the store; the body is frozen from this. */
export interface GuidedStartInput {
  connectionId: number;
  brief: string;
  label?: string;
  count?: number;
  context?: GuidedContext;
  refs?: GuidedRefs;
  scenario?: GuidedScenarioSource;
  greeting?: GuidedGreetingSource;
  template?: string;
  schema?: string;
}

export interface GuidedStoreOptions {
  /** Test seam; defaults to `POST /guided/card`. */
  submit?(body: GuidedRequestBody): Promise<GuidedResult>;
}

export interface GuidedStore {
  getState(): GuidedStoreState;
  subscribe(listener: () => void): () => void;
  /** Starts immediately and returns the stable request id. */
  start(sessionKey: string, input: GuidedStartInput): string;
  /** Re-POSTs the frozen body after a failure; an accepted request cannot retry. */
  retry(sessionKey: string, id: string): void;
  /** Marks a completed result for insertion; it stays in the log. */
  accept(sessionKey: string, id: string): void;
  /** Removes one request from the log; an in-flight result is then ignored. */
  dismiss(sessionKey: string, id: string): void;
  /** Host-save hook: drops inserted results, never cancels running requests. */
  clearAccepted(sessionKey: string): void;
  /** Clears only this session's inputs and requests (reverting is the host's job). */
  reset(sessionKey: string): void;
  setInputs(sessionKey: string, patch: Partial<GuidedInputs>): void;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return "The generation failed.";
}

function kindOf(sessionKey: string): GuidedKind {
  const parsed = parseGuidedSessionKey(sessionKey);
  if (!parsed) throw new Error(`guided: invalid session key "${sessionKey}"`);
  return parsed.kind;
}

function requestOf(
  state: GuidedStoreState,
  sessionKey: string,
  kind: GuidedKind,
  id: string,
): GuidedRequest | undefined {
  return state[sessionKey]?.byKind[kind].requests.find((request) => request.id === id);
}

/** The requested kind's payload; a missing payload is not a usable result. */
function resultUsable(kind: GuidedKind, result: GuidedResult): boolean {
  const payload =
    kind === "universe"
      ? result.universe
      : kind === "character"
        ? result.character
        : kind === "scenario"
          ? result.scenario
          : result.greetings;
  if (Array.isArray(payload)) return payload.length > 0;
  return payload !== undefined && payload !== null;
}

function requestFrom(
  id: string,
  kind: GuidedKind,
  label: string,
  body: GuidedRequestBody,
): GuidedRequest {
  return {
    id,
    kind,
    label,
    body,
    status: "running",
    attempts: 1,
    accepted: false,
    createdAt: Date.now(),
  };
}

export function createGuidedStore(options: GuidedStoreOptions = {}): GuidedStore {
  const submit = options.submit ?? ((body: GuidedRequestBody) => guidedCard(body));
  const store: StoreApi<GuidedStoreState> = createStore<GuidedStoreState>()(() => ({}));
  let seq = 0;

  const commit = (update: (state: GuidedStoreState) => GuidedStoreState): void => {
    const current = store.getState();
    const next = update(current);
    if (next !== current) store.setState(next);
  };

  const patchRequest = (
    sessionKey: string,
    kind: GuidedKind,
    id: string,
    update: (request: GuidedRequest) => GuidedRequest,
  ): void => {
    commit((state) => {
      const session = state[sessionKey];
      if (!session) return state;
      const kindState = session.byKind[kind];
      let changed = false;
      const requests = kindState.requests.map((request) => {
        if (request.id !== id) return request;
        changed = true;
        return update(request);
      });
      if (!changed) return state;
      return {
        ...state,
        [sessionKey]: {
          byKind: { ...session.byKind, [kind]: { ...kindState, requests } },
        },
      };
    });
  };

  const run = async (sessionKey: string, kind: GuidedKind, id: string): Promise<void> => {
    const request = requestOf(store.getState(), sessionKey, kind, id);
    if (!request) return;
    try {
      const result = await submit(request.body);
      if (!requestOf(store.getState(), sessionKey, kind, id)) return;
      if (!resultUsable(kind, result)) {
        patchRequest(sessionKey, kind, id, (current) => ({
          ...current,
          status: "error",
          error: "The model returned nothing usable.",
        }));
        return;
      }
      patchRequest(sessionKey, kind, id, (current) => {
        const next: GuidedRequest = { ...current, status: "done", result };
        delete next.error;
        return next;
      });
    } catch (error) {
      if (!requestOf(store.getState(), sessionKey, kind, id)) return;
      patchRequest(sessionKey, kind, id, (current) => ({
        ...current,
        status: "error",
        error: messageOf(error),
      }));
    }
  };

  return {
    getState: () => store.getState(),
    subscribe(listener) {
      return store.subscribe(() => listener());
    },

    start(sessionKey, input) {
      const kind = kindOf(sessionKey);
      const id = `guided-${++seq}`;
      const body: GuidedRequestBody = {
        kind,
        input: input.brief,
        connection_id: input.connectionId,
        ...(input.scenario === undefined ? {} : { scenario: input.scenario }),
        ...(input.greeting === undefined ? {} : { greeting: input.greeting }),
        ...(input.template === undefined ? {} : { template: input.template }),
        ...(input.schema === undefined ? {} : { schema: input.schema }),
      };
      const request = requestFrom(id, kind, input.label ?? kind, body);
      const inputs: GuidedInputs = {
        connectionId: String(input.connectionId),
        brief: input.brief,
        refs: input.refs ?? {},
        count: input.count ?? 1,
        ...(input.context === undefined ? {} : { context: input.context }),
      };
      commit((state) => {
        const session = state[sessionKey] ?? emptyGuidedState();
        const kindState = session.byKind[kind];
        return {
          ...state,
          [sessionKey]: {
            byKind: {
              ...session.byKind,
              [kind]: {
                inputs,
                requests: [...kindState.requests, request],
              },
            },
          },
        };
      });
      void run(sessionKey, kind, id);
      return id;
    },

    retry(sessionKey, id) {
      const kind = kindOf(sessionKey);
      const request = requestOf(store.getState(), sessionKey, kind, id);
      if (!request || request.accepted || request.status !== "error") return;
      patchRequest(sessionKey, kind, id, (current) => {
        const next: GuidedRequest = {
          ...current,
          status: "running",
          attempts: current.attempts + 1,
        };
        delete next.error;
        return next;
      });
      void run(sessionKey, kind, id);
    },

    accept(sessionKey, id) {
      const kind = kindOf(sessionKey);
      const request = requestOf(store.getState(), sessionKey, kind, id);
      if (!request || request.status !== "done" || request.accepted) return;
      patchRequest(sessionKey, kind, id, (current) => ({ ...current, accepted: true }));
    },

    dismiss(sessionKey, id) {
      const kind = kindOf(sessionKey);
      commit((state) => {
        const session = state[sessionKey];
        if (!session) return state;
        const kindState = session.byKind[kind];
        if (!kindState.requests.some((request) => request.id === id)) return state;
        return {
          ...state,
          [sessionKey]: {
            byKind: {
              ...session.byKind,
              [kind]: {
                ...kindState,
                requests: kindState.requests.filter((request) => request.id !== id),
              },
            },
          },
        };
      });
    },

    clearAccepted(sessionKey) {
      const kind = kindOf(sessionKey);
      commit((state) => {
        const session = state[sessionKey];
        if (!session) return state;
        const kindState = session.byKind[kind];
        const requests = kindState.requests.filter((request) => !request.accepted);
        if (requests.length === kindState.requests.length) return state;
        return {
          ...state,
          [sessionKey]: {
            byKind: { ...session.byKind, [kind]: { ...kindState, requests } },
          },
        };
      });
    },

    reset(sessionKey) {
      kindOf(sessionKey);
      commit((state) => ({ ...state, [sessionKey]: emptyGuidedState() }));
    },

    setInputs(sessionKey, patch) {
      const kind = kindOf(sessionKey);
      commit((state) => {
        const session = state[sessionKey] ?? emptyGuidedState();
        const kindState = session.byKind[kind];
        return {
          ...state,
          [sessionKey]: {
            byKind: {
              ...session.byKind,
              [kind]: {
                ...kindState,
                inputs: { ...kindState.inputs, ...patch },
              },
            },
          },
        };
      });
    },
  };
}

/** The app's one guided session store; there is no persist and no server row. */
export const guidedStore = createGuidedStore();
