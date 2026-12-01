// Concurrent guided generation requests. Each request is independent: the
// wizard can start a scenario or greeting while the universe draft is still
// streaming, and an accepted result never blocks another request.
import { api } from "../api/client";
import { errorMessage } from "../api/errors";
import type {
  GuidedCardResult,
  GuidedDraftKind,
  GuidedGreetingSource,
  GuidedScenarioSource,
} from "../api/types";

export type GuidedRequestStatus = "pending" | "running" | "done" | "error";

export interface GuidedRequest {
  id: string;
  kind: GuidedDraftKind;
  label: string;
  brief: string;
  connectionId: number;
  status: GuidedRequestStatus;
  result?: GuidedCardResult;
  error?: string;
  accepted: boolean;
  createdAt: number;
}

export interface GuidedRequestInput {
  kind: GuidedDraftKind;
  label?: string;
  brief: string;
  connectionId: number;
  scenario?: GuidedScenarioSource;
  greeting?: GuidedGreetingSource;
  template?: string;
  schema?: string;
}

type Listener = () => void;

/** Checks that a result carries the payload for the requested kind. */
export function guidedResultDraft(
  kind: GuidedDraftKind,
  result: GuidedCardResult | undefined,
): GuidedCardResult["universe"] | GuidedCardResult["scenario"] | GuidedCardResult["greetings"] | GuidedCardResult["character"] {
  if (!result) return undefined;
  switch (kind) {
    case "universe":
      return result.universe;
    case "scenario":
      return result.scenario;
    case "greeting":
      return result.greetings;
    case "character":
      return result.character;
  }
}

export class GuidedDraftStore {
  private requests = new Map<string, GuidedRequest>();
  private order: string[] = [];
  private listeners = new Set<Listener>();
  private seq = 0;

  list(): GuidedRequest[] {
    return this.order
      .map((id) => this.requests.get(id))
      .filter((request): request is GuidedRequest => request !== undefined);
  }

  get(id: string): GuidedRequest | undefined {
    return this.requests.get(id);
  }

  byKind(kind: GuidedDraftKind): GuidedRequest[] {
    return this.list().filter((request) => request.kind === kind);
  }

  subscribe(cb: Listener): () => void {
    this.listeners.add(cb);
    return () => this.listeners.delete(cb);
  }

  /** Starts immediately; the request id is stable until dismissed. */
  start(input: GuidedRequestInput): string {
    const id = `guided-${++this.seq}`;
    const request: GuidedRequest = {
      id,
      kind: input.kind,
      label: input.label ?? input.kind,
      brief: input.brief,
      connectionId: input.connectionId,
      status: "pending",
      accepted: false,
      createdAt: Date.now(),
    };
    this.requests.set(id, request);
    this.order.push(id);
    this.emit();
    void this.run(id, input);
    return id;
  }

  /** Marks one completed result as used; other requests keep running. */
  accept(id: string): void {
    const request = this.requests.get(id);
    if (!request || request.status !== "done") return;
    request.accepted = true;
    this.emit();
  }

  dismiss(id: string): void {
    if (!this.requests.delete(id)) return;
    this.order = this.order.filter((key) => key !== id);
    this.emit();
  }

  clear(): void {
    if (this.requests.size === 0) return;
    this.requests.clear();
    this.order = [];
    this.emit();
  }

  private async run(id: string, input: GuidedRequestInput): Promise<void> {
    const request = this.requests.get(id);
    if (!request) return;
    request.status = "running";
    this.emit();
    try {
      const body: {
        scenario?: GuidedScenarioSource;
        greeting?: GuidedGreetingSource;
        template?: string;
        schema?: string;
      } = {};
      if (input.scenario) body.scenario = input.scenario;
      if (input.greeting) body.greeting = input.greeting;
      if (input.template) body.template = input.template;
      if (input.schema) body.schema = input.schema;
      const result = await api.guided.card(
        input.kind,
        input.brief,
        input.connectionId,
        Object.keys(body).length ? body : undefined,
      );
      if (!this.requests.has(id)) return;
      const draft = guidedResultDraft(input.kind, result);
      if (draft === undefined || (Array.isArray(draft) && draft.length === 0)) {
        request.status = "error";
        request.error = "The model returned nothing usable.";
      } else {
        request.status = "done";
        request.result = result;
      }
    } catch (err) {
      if (!this.requests.has(id)) return;
      request.status = "error";
      request.error = errorMessage(err);
    }
    this.emit();
  }

  private emit(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

export const guidedDrafts = new GuidedDraftStore();
