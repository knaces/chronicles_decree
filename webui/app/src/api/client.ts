// Typed REST client for the Go API.
import type {
  API,
  Character,
  ChatInfo,
  ChatSummary,
  ChatTurn,
  Connection,
  ConnectionHealth,
  ConnectionTest,
  Defaults,
  ImageView,
  JobView,
  LorebookBook,
  LorebookBookDetail,
  LorebookEntry,
  LorebookReturn,
  LorebookSpec,
  LorebookType,
  ModelInfo,
  PartyConfig,
  PayloadPreview,
  PartyMember,
  PartySettings,
  PromptbookEntry,
  SecretInfo,
  SwipeState,
  UniverseCard,
  UniverseSummary,
} from "./types";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
): Promise<T> {  const res = await fetch(path, {
    method,
    headers: body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (!res.ok) {
    let msg = `${method} ${path}: ${res.status}`;
    try {
      const data = (await res.json()) as { error?: string };
      if (data.error) msg = data.error;
    } catch {
      // non-JSON error body
    }
    throw new ApiError(res.status, msg);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

function queryString(q: Record<string, string | number | boolean | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(q)) {
    if (value !== undefined && value !== "") params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

export const api = {
  chats: {
    list: () => request<{ chats: ChatSummary[] }>("GET", "/chats"),
    get: (id: number) => request<ChatInfo>("GET", `/chats/${id}`),
    create: (opts: {
      universe: string;
      scenario?: string;
      greeting_index?: number;
      connection_id?: number;
      promptbook?: string[];
    }) => request<ChatInfo>("POST", "/chats", opts),
    updateSettings: (id: number, patch: Record<string, unknown>) =>
      request<ChatInfo>("PATCH", `/chats/${id}`, patch),
    delete: (id: number) => request<void>("DELETE", `/chats/${id}`),
    context: (id: number) => request<{ blocks: unknown[]; total_tokens: number }>("GET", `/chats/${id}/context`),
    previewPayload: (id: number, text: string) =>
      request<PayloadPreview>("POST", `/chats/${id}/payload`, { text }),
    keepalive: (id: number) =>
      request<{ last_activity: number }>("POST", `/chats/${id}/keepalive`),
    turns: (id: number) => request<{ turns: ChatTurn[] }>("GET", `/chats/${id}/turns`),
    appendTurn: (id: number, role: string, member: number | null, text: string) =>
      request<{ turns: ChatTurn[] }>("POST", `/chats/${id}/turns`, { role, member, text }),
    editTurn: (id: number, turnId: number, text: string) =>
      request<void>("PATCH", `/chats/${id}/turns/${turnId}`, { text }),
    deleteTurn: (id: number, turnId: number) =>
      request<void>("DELETE", `/chats/${id}/turns/${turnId}`),
    moveTurn: (id: number, turnId: number, before: number) =>
      request<void>("POST", `/chats/${id}/turns/${turnId}/move`, { before }),
    putCompressed: (id: number, turnId: number, text: string) =>
      request<void>("PUT", `/chats/${id}/turns/${turnId}/compressed`, { text }),
    swipe: (id: number, member = 0) =>
      request<SwipeState>("GET", `/chats/${id}/swipe?member=${member}`),
    swipes: (id: number) =>
      request<{ swipes: SwipeState[] }>("GET", `/chats/${id}/swipes`),
    selectSwipe: (id: number, index: number, member = 0) =>
      request<SwipeState>("PUT", `/chats/${id}/swipe`, { index, member }),
    commitSwipe: (id: number, member = 0) =>
      request<void>("POST", `/chats/${id}/swipe/commit`, { member }),
    startReply: (id: number, text: string, requestId: string) =>
      request<{ job: JobView }>("POST", `/chats/${id}/reply`, { text, request_id: requestId }),
    startRegenerate: (id: number, member: number, requestId: string) =>
      request<{ job: JobView }>("POST", `/chats/${id}/regenerate`, { member, request_id: requestId }),
    jobs: (id: number, state: "active" | "all" = "all") =>
      request<{ jobs: JobView[] }>("GET", `/chats/${id}/jobs?state=${state}`),
    job: (id: number, jobId: string) =>
      request<{ job: JobView }>("GET", `/chats/${id}/jobs/${jobId}`),
    cancelJob: (id: number, jobId: string) =>
      request<void>("POST", `/chats/${id}/jobs/${jobId}/cancel`),
    clearJobs: (id: number) =>
      request<{ cancelled: number }>("POST", `/chats/${id}/jobs/clear`),
    cancelActiveJobs: (id: number) =>
      request<{ cancelled: number }>("POST", `/chats/${id}/jobs/cancel-active`),
    images: (id: number, turn?: number) =>
      request<{ images: ImageView[] }>(
        "GET",
        `/chats/${id}/images${turn ? `?turn=${turn}` : ""}`,
      ),
    startImage: (id: number, body: { focus?: string; focus_text?: string; prompt?: string; turn_id?: number }) =>
      request<{ image: ImageView; job: JobView }>("POST", `/chats/${id}/images`, body),
    deleteImage: (id: number, imageId: number) =>
      request<void>("DELETE", `/chats/${id}/images/${imageId}`),
    generationLimits: () =>
      request<{ pools: unknown[] }>("GET", "/generation/limits"),
    party: (id: number) => request<{ party: PartyMember[] }>("GET", `/chats/${id}/party`),
    addParty: (id: number, persona: number, config?: PartyConfig) =>
      request<PartyMember>("POST", `/chats/${id}/party`, { persona, config }),
    updateParty: (id: number, memberId: number, persona: number, config?: PartyConfig) =>
      request<void>("PUT", `/chats/${id}/party/${memberId}`, { persona, config }),
    removeParty: (id: number, memberId: number) =>
      request<void>("DELETE", `/chats/${id}/party/${memberId}`),
  },
  lorebooks: {
    list: (q: { type?: LorebookType; id?: string; return?: LorebookReturn; q?: string; chat?: number } = {}) =>
      request<{ books: LorebookBook[] }>("GET", "/lorebooks" + queryString(q)),
    book: (type: LorebookType, id: string) =>
      request<LorebookBookDetail>("GET", "/lorebook" + queryString({ type, id })),
    createBook: (type: LorebookType, id: string, entries: Record<string, LorebookSpec>) =>
      request<LorebookBookDetail>("POST", "/lorebook" + queryString({ type, id }), { entries }),
    putBook: (type: LorebookType, id: string, entries: Record<string, LorebookSpec>) =>
      request<LorebookBookDetail>("PUT", "/lorebook" + queryString({ type, id }), { entries }),
    deleteBook: (type: LorebookType, id: string) =>
      request<void>("DELETE", "/lorebook" + queryString({ type, id })),
    entry: (type: LorebookType, id: string, entry: string) =>
      request<LorebookEntry>("GET", "/lorebook/entry" + queryString({ type, id, entry })),
    createEntry: (type: LorebookType, id: string, entry: string, spec: LorebookSpec) =>
      request<LorebookEntry>("POST", "/lorebook/entry" + queryString({ type, id, entry }), spec),
    updateEntry: (type: LorebookType, id: string, entry: string, spec: LorebookSpec) =>
      request<LorebookEntry>("PUT", "/lorebook/entry" + queryString({ type, id, entry }), spec),
    removeEntry: (type: LorebookType, id: string, entry: string) =>
      request<void>("DELETE", "/lorebook/entry" + queryString({ type, id, entry })),
  },
  characters: {
    list: () => request<{ characters: Character[] }>("GET", "/characters"),
    get: (id: number) => request<Character>("GET", `/characters/${id}`),
    create: (c: Partial<Character> & { name: string }) =>
      request<Character>("POST", "/characters", c),
    update: (id: number, c: Partial<Character> & { name: string }) =>
      request<Character>("PATCH", `/characters/${id}`, c),
    remove: (id: number) => request<void>("DELETE", `/characters/${id}`),
    import: (universe: string, key: string) =>
      request<Character>("POST", "/characters/import", { universe, key }),
  },
  universes: {
    list: () => request<{ universes: UniverseSummary[] }>("GET", "/universes"),
    get: (name: string) => request<UniverseCard>("GET", `/universes/${encodeURIComponent(name)}`),
    save: (name: string, card: UniverseCard, overwrite = false) =>
      request<UniverseCard>(
        "PUT",
        `/universes/${encodeURIComponent(name)}${overwrite ? "?overwrite=true" : ""}`,
        card,
      ),
    copy: (name: string, newName: string) =>
      request<UniverseCard>("POST", `/universes/${encodeURIComponent(name)}/copy`, {
        name: newName,
      }),
    remove: (name: string) =>
      request<void>("DELETE", `/universes/${encodeURIComponent(name)}`),
    reload: () =>
      request<{ count: number; warnings: string[] }>("POST", "/universes/reload"),
  },
  apis: {
    list: () => request<{ apis: API[] }>("GET", "/apis"),
    create: (api: Omit<API, "id">) => request<API>("POST", "/apis", api),
    update: (id: number, api: Omit<API, "id">) => request<API>("PATCH", `/apis/${id}`, api),
    remove: (id: number) => request<void>("DELETE", `/apis/${id}`),
    connections: (id: number) =>
      request<{ connections: Connection[] }>("GET", `/apis/${id}/connections`),
    models: (id: number) =>
      request<{ models: ModelInfo[] }>("GET", `/apis/${id}/models`),
  },
  connections: {
    list: (type?: string) =>
      request<{ connections: Connection[] }>(
        "GET",
        type ? `/connections?type=${encodeURIComponent(type)}` : "/connections",
      ),
    get: (id: number) => request<Connection>("GET", `/connections/${id}`),
    create: (conn: Omit<Connection, "id">) => request<Connection>("POST", "/connections", conn),
    update: (id: number, conn: Omit<Connection, "id">) =>
      request<Connection>("PATCH", `/connections/${id}`, conn),
    remove: (id: number) => request<void>("DELETE", `/connections/${id}`),
    test: (id: number) => request<ConnectionTest>("POST", `/connections/${id}/test`),
    health: (id: number) => request<ConnectionHealth>("GET", `/connections/${id}/health`),
  },
  user: {
    get: () => request<{ name: string; note?: string; config?: unknown }>("GET", "/user"),
    put: (profile: { name: string; note?: string; config?: unknown }) =>
      request<unknown>("PUT", "/user", profile),
  },
  defaults: {
    get: () => request<Defaults>("GET", "/defaults"),
  },
  promptbook: {
    list: () => request<{ entries: PromptbookEntry[] }>("GET", "/promptbook"),
    get: (name: string) =>
      request<PromptbookEntry>("GET", `/promptbook/${encodeURIComponent(name)}`),
    put: (name: string, entry: { text: string; note?: string; owner?: string }) =>
      request<PromptbookEntry>("PUT", `/promptbook/${encodeURIComponent(name)}`, entry),
    remove: (name: string) =>
      request<void>("DELETE", `/promptbook/${encodeURIComponent(name)}`),
  },
  secrets: {
    list: () => request<{ secrets: SecretInfo[] }>("GET", "/secrets"),
    set: (name: string, value: string, account = "") =>
      request<void>("PUT", `/secrets/${encodeURIComponent(name)}`, { value, account }),
    remove: (name: string) => request<void>("DELETE", `/secrets/${encodeURIComponent(name)}`),
  },
};

/** Party settings override payload (PATCH shape). */
export type PartySettingsPatch = Partial<PartySettings>;
