// Test-only fake for the chat HTTP surface: route handlers plus a chunked SSE
// body. Production code never imports this module (it lives under `src/test`
// and imports only wire types).

import type { ChatSyncSnapshot, ChatTurn, SyncSlot } from "../chat/data/wire";

export interface FakeRequest {
  method: string;
  path: string;
  /** Raw query string including the leading `?` ("" when absent). */
  search: string;
  body: unknown;
}

export interface FakeReply {
  status?: number;
  body?: unknown;
  headers?: Record<string, string>;
}

export type RouteHandler = (
  request: FakeRequest,
) => FakeReply | Response | Promise<FakeReply | Response>;

/** One open SSE response; `emit` writes a frame into it. */
export interface FakeSseStream {
  readonly response: Response;
  emit(name: string, id: number, data: unknown): void;
  write(raw: string): void;
  end(): void;
  fail(error: unknown): void;
}

export interface FakeChatServer {
  readonly fetch: typeof fetch;
  readonly requests: FakeRequest[];
  /** Registers a JSON route by pathname (query string excluded). */
  route(pathname: string, handler: RouteHandler): void;
  /** Marks a pathname as an SSE endpoint; each request gets a new stream. */
  sse(pathname: string): void;
  /** The newest SSE stream, or undefined before the first open. */
  stream(): FakeSseStream | undefined;
  emit(name: string, id: number, data: unknown): void;
  endStream(): void;
  failStream(error: unknown): void;
}

function makeSseStream(signal: AbortSignal | null | undefined): FakeSseStream {
  const encoder = new TextEncoder();
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  let open = true;
  const body = new ReadableStream<Uint8Array>({
    start(streamController) {
      controller = streamController;
      signal?.addEventListener(
        "abort",
        () => {
          if (!open) return;
          open = false;
          try {
            streamController.error(new DOMException("The operation was aborted.", "AbortError"));
          } catch {
            // Already errored/closed.
          }
        },
        { once: true },
      );
    },
  });

  const write = (raw: string): void => {
    if (!open || !controller) return;
    controller.enqueue(encoder.encode(raw));
  };

  return {
    response: new Response(body, {
      status: 200,
      headers: { "Content-Type": "text/event-stream" },
    }),
    emit(name, id, data) {
      write(`id: ${id}\nevent: ${name}\ndata: ${JSON.stringify(data)}\n\n`);
    },
    write,
    end() {
      if (!open || !controller) return;
      open = false;
      controller.close();
    },
    fail(error) {
      if (!open || !controller) return;
      open = false;
      controller.error(error);
    },
  };
}

export function createFakeChatServer(): FakeChatServer {
  const routes = new Map<string, RouteHandler>();
  const ssePaths = new Set<string>();
  const requests: FakeRequest[] = [];
  const streams: FakeSseStream[] = [];

  const latest = (): FakeSseStream | undefined => streams.at(-1);

  const fetchImpl = async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> => {
    const raw =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const url = new URL(raw, "http://chat.test");
    const method = init?.method ?? "GET";
    let body: unknown = null;
    if (typeof init?.body === "string" && init.body !== "") body = JSON.parse(init.body);
    const request: FakeRequest = { method, path: url.pathname, search: url.search, body };
    requests.push(request);

    if (ssePaths.has(url.pathname)) {
      const stream = makeSseStream(init?.signal);
      streams.push(stream);
      return stream.response;
    }

    const handler = routes.get(url.pathname);
    if (!handler) {
      return new Response(JSON.stringify({ error: "not found", code: "not_found" }), {
        status: 404,
        headers: { "Content-Type": "application/json" },
      });
    }
    const reply = await handler(request);
    if (reply instanceof Response) return reply;
    const status = reply.status ?? 200;
    const bodyText = status === 204 ? null : JSON.stringify(reply.body ?? null);
    return new Response(bodyText, {
      status,
      headers: { "Content-Type": "application/json", ...reply.headers },
    });
  };

  return {
    fetch: fetchImpl as typeof fetch,
    requests,
    route(pathname, handler) {
      routes.set(pathname, handler);
    },
    sse(pathname) {
      ssePaths.add(pathname);
    },
    stream: latest,
    emit(name, id, data) {
      latest()?.emit(name, id, data);
    },
    endStream() {
      latest()?.end();
    },
    failStream(error) {
      latest()?.fail(error);
    },
  };
}

/** One committed row with the fields the projection reads. */
export function fakeTurn(overrides: Partial<ChatTurn> & { id: number; position: number }): ChatTurn {
  return {
    ts: 1,
    role: "assistant",
    member: null,
    text: "",
    compressed: false,
    ...overrides,
  };
}

export function fakeSessionRow(id: number, position: number, text: string): ChatTurn {
  return fakeTurn({ id, position, role: "user", member: 0, text, meta: { owner_kind: "user" } });
}

/** One sync slot; candidates/index/committed/pending default to an idle slot. */
export function fakeSlot(overrides: Partial<SyncSlot> & { key: string }): SyncSlot {
  return { candidates: [], index: 0, committed: 0, pending: false, ...overrides };
}

export function fakeSnapshot(overrides: Partial<ChatSyncSnapshot> = {}): ChatSyncSnapshot {
  return {
    epoch: 1,
    seq: 0,
    history: [],
    current_turn: { anchor_id: 0, slots: [] },
    ...overrides,
  };
}
