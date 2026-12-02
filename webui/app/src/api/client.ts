// Typed REST client for the Go API.
import type {
  API,
  Account,
  ArchiveImportReport,
  AuthStatus,
  BackupManifest,
  BackupSummary,
  BudgetHard,
  BudgetReport,
  Character,
  CharacterTemplateReport,
  ChatInfo,
  ChatSyncCheck,
  ChatSyncSnapshot,
  DBCommandResult,
  FavoriteView,
  ChatSummary,
  ChatTurn,
  ClientAddressInfo,
  CacheGroup,
  Connection,
  ConnectionHealth,
  ConnectionTest,
  ContextPayload,
  Defaults,
  DefaultsCatalog,
  DefaultsImportReport,
  EffectiveConfig,
  GuidedCardResult,
  GuidedDraftKind,
  GuidedGreetingSource,
  GuidedPreview,
  GuidedRequest,
  GuidedScenarioSource,
  GuidedScopeGuide,
  GuidedView,
  ImageView,
  ImageWindow,
  ImageWindowQuery,
  ImageAsset,
  ImagineRequest,
  InviteInfo,
  JobView,
  LorebookBook,
  LorebookBookDetail,
  LorebookEntry,
  LorebookReturn,
  LorebookSpec,
  SeedReport,
  SeedStatus,
  SeedList,
  SeedUpdate,
  LorebookType,
  ModelInfo,
  PartyConfig,
  PayloadPreview,
  PartyMember,
  PendingRestore,
  PromptbookEntry,
  ProviderSpec,
  QuickReply,
  ScrollBudgetSettings,
  SearchQuery,
  SearchResponse,
  SecretInfo,
  SessionInfo,
  SharedFile,
  SystemInfo,
  TurnWindow,
  TurnWindowQuery,
  UniverseCard,
  UniverseCharacterCard,
  UniverseCharacterResponse,
  UniverseSummary,
  UpstreamProviderList,
} from "./types";
import { getClientIPHint } from "../state/client-address";
import { logLine } from "../state/log";
import { errorMessage } from "./errors";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    readonly code?: string,
  ) {
    super(message);
  }
}

export interface UnwrappedError {
  message: string;
  code?: string;
}

/**
 * Reads a `{error, code}` error body without throwing. The fallback is used
 * only when the body carries no message; `code` stays undefined for non-JSON
 * or empty bodies.
 */
export async function unwrapError(res: Response, fallback: string): Promise<UnwrappedError> {
  let message = fallback;
  let code: string | undefined;
  try {
    const data = (await res.json()) as { error?: string; code?: string };
    if (data.error) message = data.error;
    if (data.code) code = data.code;
  } catch {
    // non-JSON / empty error body
  }
  return { message, code };
}

let refreshInFlight: Promise<boolean> | null = null;

/**
 * One-single-flight refresh so parallel 401s cannot rotate the refresh token
 * more than once. The server also refreshes transparently, so this is the
 * fallback path for fetches that raced an expired access cookie.
 */
async function refreshSession(): Promise<boolean> {
  if (!refreshInFlight) {
    refreshInFlight = (async () => {
      try {
        const res = await fetch("/auth/refresh", {
          method: "POST",
          credentials: "same-origin",
        });
        return res.ok;
      } catch {
        return false;
      } finally {
        refreshInFlight = null;
      }
    })();
  }
  return refreshInFlight;
}

async function request<T>(
  method: string,
  path: string,
  body?: unknown,
  retried = false,
): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers["Content-Type"] = "application/json";
  const hint = getClientIPHint();
  if (hint) headers["X-Chronicles-Client-IP"] = hint;
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(path, {
      method,
      credentials: "same-origin",
      headers: Object.keys(headers).length ? headers : undefined,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    const message = errorMessage(err);
    logLine("error", "http", `${method} ${path} failed: ${message}`);
    throw err;
  }
  const ms = Date.now() - started;
  const size = body === undefined ? "" : ` (${JSON.stringify(body).length}b)`;
  logLine(
    res.ok ? "info" : "error",
    "http",
    `${method} ${path} → ${res.status} ${ms}ms${size}`,
  );
  if (res.status === 401 && !path.startsWith("/auth/") && !retried) {
    if (await refreshSession()) return request<T>(method, path, body, true);
  }
  if (res.status === 401 && !path.startsWith("/auth/") && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("auth-expired"));
  }
  if (!res.ok) {
    const { message, code } = await unwrapError(res, `${method} ${path}: ${res.status}`);
    if (code === "step_up_required" && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("auth-step-up"));
    }
    throw new ApiError(res.status, message, code);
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

/** Uploads one gallery image as multipart; returns the updated entity. */
async function uploadImageAsset<T>(
  path: string,
  file: Blob,
  tags: ImageAsset["tags"],
  note: string,
): Promise<T> {
  const form = new FormData();
  form.append("file", file, "upload");
  if (tags?.length) form.append("tags", tags.join(","));
  if (note.trim()) form.append("note", note.trim());
  const started = Date.now();
  let res: Response;
  try {
    res = await fetch(path, { method: "POST", credentials: "same-origin", body: form });
  } catch (err) {
    const message = errorMessage(err);
    logLine("error", "http", `POST ${path} failed: ${message}`);
    throw err;
  }
  logLine(
    res.ok ? "info" : "error",
    "http",
    `POST ${path} → ${res.status} ${Date.now() - started}ms (${file.size}b upload)`,
  );
  if (res.status === 401 && typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent("auth-expired"));
  }
  if (!res.ok) {
    const { message, code } = await unwrapError(res, `POST ${path}: ${res.status}`);
    throw new ApiError(res.status, message, code);
  }
  return (await res.json()) as T;
}

export const api = {
  auth: {
    status: () => request<AuthStatus>("GET", "/auth/status"),
    setup: (username: string, password: string, mode: "single" | "multi") =>
      request<{ user: Account; mode: string }>("POST", "/auth/setup", { username, password, mode }),
    login: (username: string, password: string) =>
      request<{ user: Account }>("POST", "/auth/login", { username, password }),
    logout: () => request<void>("POST", "/auth/logout"),
    refresh: () => request<void>("POST", "/auth/refresh"),
    stepUp: (password: string) =>
      request<void>("POST", "/auth/step-up", { password }),
    validateInvite: (token: string) =>
      request<InviteInfo>("GET", `/auth/invite?token=${encodeURIComponent(token)}`),
    acceptInvite: (token: string, password: string) =>
      request<{ user: Account }>("POST", "/auth/accept-invite", { token, password }),
  },
  account: {
    changePassword: (body: { current_password?: string; new_password: string; revoke_others?: boolean }) =>
      request<void>("POST", "/account/password", body),
    sessions: () => request<{ sessions: SessionInfo[] }>("GET", "/account/sessions"),
    revokeSession: (id: string) =>
      request<void>("DELETE", `/account/sessions/${encodeURIComponent(id)}`),
    revokeOtherSessions: () =>
      request<{ revoked: number }>("POST", "/account/sessions/revoke-others"),
  },
  users: {
    list: () => request<{ users: Account[] }>("GET", "/users"),
    create: (username: string, password: string, role: "admin" | "user" = "user") =>
      request<Account>("POST", "/users", { username, password, role }),
    invite: (username: string, role: "admin" | "user" = "user") =>
      request<{ user: Account; invite: { token: string; url: string; expires_at: number } }>(
        "POST",
        "/users/invite",
        { username, role },
      ),
    reissueInvite: (id: number) =>
      request<{ user: Account; invite: { token: string; url: string; expires_at: number } }>(
        "POST",
        `/users/${id}/invite`,
      ),
    cancelInvite: (id: number) => request<void>("DELETE", `/users/${id}/invite`),
    remove: (id: number) => request<void>("DELETE", `/users/${id}`),
    setRole: (id: number, role: "admin" | "user") =>
      request<Account>("PATCH", `/users/${id}`, { role }),
    resetPassword: (id: number, password: string) =>
      request<void>("POST", `/users/${id}/password`, { password }),
  },
  capabilities: () => request<Record<string, number>>("GET", "/capabilities"),
  system: {
    get: () => request<SystemInfo>("GET", "/system"),
    put: (patch: { auth_mode?: string; listen?: string; port?: number }) =>
      request<{ restart_required: boolean }>("PUT", "/system", patch),
    backups: {
      list: () => request<{ backups: BackupSummary[] }>("GET", "/system/backups"),
      create: () => request<BackupSummary>("POST", "/system/backups"),
      get: (name: string) =>
        request<{ backup: BackupSummary; manifest: BackupManifest }>(
          "GET",
          `/system/backups/${encodeURIComponent(name)}`,
        ),
      remove: (name: string) =>
        request<void>("DELETE", `/system/backups/${encodeURIComponent(name)}`),
      restore: (name: string) =>
        request<{ restart_required: boolean; pending: PendingRestore }>(
          "POST",
          `/system/backups/${encodeURIComponent(name)}/restore`,
        ),
      pending: () =>
        request<{ pending: PendingRestore; staged: boolean }>(
          "GET",
          "/system/backups/pending",
        ),
      downloadUrl: (name: string) =>
        `/system/backups/${encodeURIComponent(name)}/download`,
    },
  },
  shared: {
    list: () => request<{ files: SharedFile[] }>("GET", "/shared"),
    remove: (name: string) => request<void>("DELETE", `/shared/${encodeURIComponent(name)}`),
    url: (name: string) => `/shared/${encodeURIComponent(name)}`,
    upload: async (name: string, body: Blob | string): Promise<{ name: string }> => {
      const res = await fetch(`/shared?name=${encodeURIComponent(name)}`, {
        method: "POST",
        credentials: "same-origin",
        body,
      });
      if (!res.ok) {
        const { message } = await unwrapError(res, `upload: ${res.status}`);
        throw new ApiError(res.status, message);
      }
      return (await res.json()) as { name: string };
    },
    profileList: () => request<{ files: SharedFile[] }>("GET", "/shared/private"),
    profileRemove: (name: string) =>
      request<void>("DELETE", `/shared/private/${encodeURIComponent(name)}`),
    profileUrl: (name: string) => `/shared/private/${encodeURIComponent(name)}`,
    profileUpload: async (name: string, body: Blob | string): Promise<{ name: string }> => {
      const res = await fetch(`/shared/private?name=${encodeURIComponent(name)}`, {
        method: "POST",
        credentials: "same-origin",
        body,
      });
      if (!res.ok) {
        const { message } = await unwrapError(res, `upload: ${res.status}`);
        throw new ApiError(res.status, message);
      }
      return (await res.json()) as { name: string };
    },
  },
  exportBundle: (kind: string, name?: string) =>
    request<unknown>("GET", `/export?kind=${encodeURIComponent(kind)}${name ? `&name=${encodeURIComponent(name)}` : ""}`),
  importBundle: (bundle: unknown, mode: "skip" | "overwrite" | "copy" = "skip") =>
    request<{
      imported: number;
      skipped: number;
      renamed?: number;
      duplicates?: number;
      updated?: number;
    }>("POST", `/import?mode=${mode}`, bundle),
  // Optional tar.zst sharing layer (external sharing with assets).
  exportArchive: async (kind: string, name?: string): Promise<Blob> => {
    const res = await fetch(`/export/bundle${queryString({ kind, name })}`, {
      credentials: "same-origin",
    });
    if (!res.ok) {
      const { message } = await unwrapError(res, `export: ${res.status}`);
      throw new ApiError(res.status, message);
    }
    return res.blob();
  },
  importArchive: async (
    data: ArrayBuffer,
    mode: "skip" | "overwrite" | "copy" = "skip",
  ): Promise<ArchiveImportReport> => {
    const res = await fetch(`/import/bundle?mode=${mode}`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/zstd" },
      body: data,
    });
    if (!res.ok) {
      const { message } = await unwrapError(res, `import: ${res.status}`);
      throw new ApiError(res.status, message);
    }
    return (await res.json()) as ArchiveImportReport;
  },
  search: (query: SearchQuery) =>
    request<SearchResponse>("GET", `/search${queryString({ ...query })}`),
  jobs: {
    get: (jobId: string) =>
      request<{ job: JobView }>("GET", `/jobs/${encodeURIComponent(jobId)}`),
  },
  chats: {
    list: () => request<{ chats: ChatSummary[] }>("GET", "/chats"),
    get: (id: number) => request<ChatInfo>("GET", `/chats/${id}`),
    create: (opts: {
      universe: string;
      name?: string;
      scenario?: string;
      greeting_index?: number;
      connection_id?: number;
      promptbook?: string[];
    }) => request<ChatInfo>("POST", "/chats", opts),
    branch: (id: number, turnId: number, name?: string) =>
      request<ChatInfo>("POST", `/chats/${id}/branch`, { turn_id: turnId, name }),
    updateSettings: (id: number, patch: Record<string, unknown>) =>
      request<ChatInfo>("PATCH", `/chats/${id}`, patch),
    delete: (id: number) => request<void>("DELETE", `/chats/${id}`),
    sync: (id: number) => request<ChatSyncSnapshot>("GET", `/chats/${id}/sync`),
    syncCheck: (id: number, epoch: number, seq: number) =>
      request<ChatSyncCheck>(
        "GET",
        `/chats/${id}/sync/check${queryString({ epoch, seq })}`,
      ),
    selectSyncCandidate: (id: number, slotKey: string, candidateId: string) =>
      request<{ turn: ChatTurn }>(
        "POST",
        `/chats/${id}/sync/slots/${encodeURIComponent(slotKey)}/select`,
        { candidate_id: candidateId },
      ),
    context: (id: number) => request<ContextPayload>("GET", `/chats/${id}/context`),
    previewPayload: (id: number, text: string) =>
      request<PayloadPreview>("POST", `/chats/${id}/payload`, { text }),
    keepalive: (id: number) =>
      request<{ last_activity: number }>("POST", `/chats/${id}/keepalive`),
    close: (id: number) => request<{ closed: number }>("POST", `/chats/${id}/close`),
    clearPayloads: (id: number) => request<{ cleared: number }>("DELETE", `/chats/${id}/payloads`),
    turns: (id: number, query: TurnWindowQuery = {}) =>
      request<TurnWindow>("GET", `/chats/${id}/turns${queryString({ ...query })}`),
    turn: (id: number, turnId: number) =>
      request<ChatTurn>("GET", `/chats/${id}/turns/${turnId}`),
    editTurn: (id: number, turnId: number, text: string) =>
      request<void>("PATCH", `/chats/${id}/turns/${turnId}`, { text }),
    setTurnEditing: (id: number, turnId: number, editing: boolean) =>
      request<void>("POST", `/chats/${id}/turns/${turnId}/editing`, { editing }),
    deleteTurn: (id: number, turnId: number) =>
      request<void>("DELETE", `/chats/${id}/turns/${turnId}`),
    deleteTurnsFrom: (id: number, fromTurnId: number, images = true) =>
      request<{ deleted: number; images: number }>("POST", `/chats/${id}/turns/delete`, {
        from_turn_id: fromTurnId,
        images,
      }),
    moveTurn: (id: number, turnId: number, before: number) =>
      request<void>("POST", `/chats/${id}/turns/${turnId}/move`, { before }),
    putCompressed: (id: number, turnId: number, source: string, text: string) =>
      request<void>("PUT", `/chats/${id}/turns/${turnId}/compressed`, { source, text }),
    dbCommand: (id: number, command: string) =>
      request<DBCommandResult>("POST", `/chats/${id}/db`, { command }),
    favorites: (id: number) =>
      request<{ favorites: FavoriteView[] }>("GET", `/chats/${id}/favorites`),
    addFavorite: (id: number, body: { scope: string; book: string; entry: string }) =>
      request<FavoriteView>("POST", `/chats/${id}/favorites`, body),
    removeFavorite: (id: number, favoriteID: number) =>
      request<void>("DELETE", `/chats/${id}/favorites/${favoriteID}`),
    reorderFavorites: (id: number, ids: number[]) =>
      request<void>("POST", `/chats/${id}/favorites/reorder`, { ids }),
    startReply: (id: number, text: string, requestId: string) =>
      request<{ job: JobView }>("POST", `/chats/${id}/reply`, { text, request_id: requestId }),
    startRegenerate: (id: number, turnId: number, requestId: string) =>
      request<{ job: JobView }>("POST", `/chats/${id}/regenerate`, { turn_id: turnId, request_id: requestId }),
    jobs: (id: number, state: "active" | "all" = "all") =>
      request<{ jobs: JobView[] }>("GET", `/chats/${id}/jobs?state=${state}`),
    cancelJob: (id: number, jobId: string) =>
      request<void>("POST", `/chats/${id}/jobs/${jobId}/cancel`),
    clearJobs: (id: number) =>
      request<{ cancelled: number }>("POST", `/chats/${id}/jobs/clear`),
    cancelActiveJobs: (id: number) =>
      request<{ cancelled: number }>("POST", `/chats/${id}/jobs/cancel-active`),
    images: (id: number, query: ImageWindowQuery = {}) =>
      request<ImageWindow>(
        "GET",
        `/chats/${id}/images${queryString({ ...query })}`,
      ),
    startImage: (id: number, body: { focus?: string; focus_text?: string; prompt?: string; mode?: "raw"; turn_id?: number }) =>
      request<{ image: ImageView; job: JobView }>("POST", `/chats/${id}/images`, body),
    regenerateImage: (
      id: number,
      imageId: number,
      body: {
        prompt?: string;
        negative?: string;
        focus?: string;
        focus_text?: string;
        width?: number;
        height?: number;
        steps?: number;
        cfg?: number;
        seed?: number;
      },
    ) => request<{ image: ImageView; job: JobView }>("POST", `/chats/${id}/images/${imageId}/regenerate`, body),
    deleteImage: (id: number, imageId: number) =>
      request<void>("DELETE", `/chats/${id}/images/${imageId}`),
    party: (id: number) => request<{ party: PartyMember[] }>("GET", `/chats/${id}/party`),
    addParty: (id: number, persona: number, config?: PartyConfig) =>
      request<PartyMember>("POST", `/chats/${id}/party`, { persona, config }),
    updateParty: (id: number, memberId: number, persona: number, config?: PartyConfig) =>
      request<void>("PUT", `/chats/${id}/party/${memberId}`, { persona, config }),
    removeParty: (id: number, memberId: number) =>
      request<void>("DELETE", `/chats/${id}/party/${memberId}`),
  },
  lorebooks: {
    list: (q: { scope?: LorebookType; lorebook?: string; return?: LorebookReturn; q?: string; chat?: number } = {}) =>
      request<{ books: LorebookBook[] }>("GET", "/lorebooks" + queryString(q)),
    book: (type: LorebookType, id: string) =>
      request<LorebookBookDetail>(
        "GET",
        "/lorebook" + queryString({ scope: type, lorebook: id }),
      ),
    createBook: (type: LorebookType, id: string, entries: Record<string, LorebookSpec>) =>
      request<LorebookBookDetail>(
        "POST",
        "/lorebook" + queryString({ scope: type, lorebook: id }),
        { entries },
      ),
    deleteBook: (type: LorebookType, id: string) =>
      request<void>("DELETE", "/lorebook" + queryString({ scope: type, lorebook: id })),
    createEntry: (type: LorebookType, id: string, entry: string, spec: LorebookSpec) =>
      request<LorebookEntry>(
        "POST",
        "/lorebook/entry" + queryString({ scope: type, lorebook: id, entry }),
        spec,
      ),
    updateEntry: (type: LorebookType, id: string, entry: string, spec: LorebookSpec) =>
      request<LorebookEntry>(
        "PUT",
        "/lorebook/entry" + queryString({ scope: type, lorebook: id, entry }),
        spec,
      ),
    removeEntry: (type: LorebookType, id: string, entry: string) =>
      request<void>(
        "DELETE",
        "/lorebook/entry" + queryString({ scope: type, lorebook: id, entry }),
      ),
    previewCompress: (text: string, rate?: number) =>
      request<{ compressed: string; rate: number }>(
        "POST",
        "/lorebook/entry/compress/preview",
        { text, rate },
      ),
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
    reload: () => request<CharacterTemplateReport>("POST", "/characters/reload"),
    uploadImage: (id: number, file: Blob, tags: string[], note = "") =>
      uploadImageAsset<Character>(`/characters/${id}/images`, file, tags, note),
    generateImage: (id: number, req: ImagineRequest) =>
      request<{ job: JobView }>("POST", `/characters/${id}/images/generate`, req),
    updateImage: (id: number, file: string, tags: string[], note = "") =>
      request<Character>("PATCH", `/characters/${id}/images/${encodeURIComponent(file)}`, {
        tags,
        note,
      }),
    removeImage: (id: number, file: string) =>
      request<Character>("DELETE", `/characters/${id}/images/${encodeURIComponent(file)}`),
    primaryImage: (id: number, file: string) =>
      request<Character>("PUT", `/characters/${id}/images/primary`, { file }),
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
    copy: (name: string, newName = "") =>
      request<UniverseCard>("POST", `/universes/${encodeURIComponent(name)}/copy`, {
        name: newName,
      }),
    rename: (name: string, display: string) =>
      request<{
        universe: UniverseCard;
        renamed: { chats: number; overrides: number; characters: number };
      }>("POST", `/universes/${encodeURIComponent(name)}/rename`, { name: display }),
    createCharacter: (name: string, card: UniverseCharacterCard) =>
      request<UniverseCharacterResponse>(
        "POST",
        `/universes/${encodeURIComponent(name)}/characters`,
        card,
      ),
    updateCharacter: (name: string, key: string, card: UniverseCharacterCard) =>
      request<UniverseCharacterResponse>(
        "PUT",
        `/universes/${encodeURIComponent(name)}/characters/${encodeURIComponent(key)}`,
        card,
      ),
    copyCharacter: (name: string, key: string, newName = "") =>
      request<UniverseCharacterResponse>(
        "POST",
        `/universes/${encodeURIComponent(name)}/characters/${encodeURIComponent(key)}/copy`,
        { name: newName },
      ),
    removeCharacter: (name: string, key: string) =>
      request<void>(
        "DELETE",
        `/universes/${encodeURIComponent(name)}/characters/${encodeURIComponent(key)}`,
      ),
    remove: (name: string) =>
      request<void>("DELETE", `/universes/${encodeURIComponent(name)}`),
    reload: () =>
      request<{ count: number; warnings: string[] }>("POST", "/universes/reload"),
    uploadImage: (name: string, file: Blob, tags: string[], note = "") =>
      uploadImageAsset<UniverseCard>(
        `/universes/${encodeURIComponent(name)}/images`,
        file,
        tags,
        note,
      ),
    generateImage: (name: string, req: ImagineRequest) =>
      request<{ job: JobView }>(
        "POST",
        `/universes/${encodeURIComponent(name)}/images/generate`,
        req,
      ),
    updateImage: (name: string, file: string, tags: string[], note = "") =>
      request<UniverseCard>(
        "PATCH",
        `/universes/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`,
        { tags, note },
      ),
    removeImage: (name: string, file: string) =>
      request<UniverseCard>(
        "DELETE",
        `/universes/${encodeURIComponent(name)}/images/${encodeURIComponent(file)}`,
      ),
    primaryImage: (name: string, file: string) =>
      request<UniverseCard>("PUT", `/universes/${encodeURIComponent(name)}/images/primary`, {
        file,
      }),
  },
  providers: {
    list: () => request<{ providers: ProviderSpec[] }>("GET", "/providers"),
  },
  clientInfo: (query: { apiId?: number; connectionId?: number } = {}) =>
    request<ClientAddressInfo>(
      "GET",
      `/client-info${queryString({
        api_id: query.apiId,
        connection_id: query.connectionId,
      })}`,
    ),
  apis: {
    list: () => request<{ apis: API[] }>("GET", "/apis"),
    create: (api: Omit<API, "id">) => request<API>("POST", "/apis", api),
    update: (id: number, api: Omit<API, "id">) => request<API>("PATCH", `/apis/${id}`, api),
    remove: (id: number) => request<void>("DELETE", `/apis/${id}`),
    models: (id: number, type?: string, all = false) =>
      request<{ models: ModelInfo[]; models_path?: string; filtered?: boolean }>(
        "GET",
        `/apis/${id}/models${queryString({ type, all: all ? "1" : undefined })}`,
      ),
    providers: (id: number, model?: string) =>
      request<UpstreamProviderList>(
        "GET",
        `/apis/${id}/providers${queryString({ model })}`,
      ),
  },
  connections: {
    list: (type?: string) =>
      request<{ connections: Connection[] }>(
        "GET",
        type ? `/connections?type=${encodeURIComponent(type)}` : "/connections",
      ),
    create: (conn: Omit<Connection, "id">) => request<Connection>("POST", "/connections", conn),
    update: (id: number, conn: Omit<Connection, "id">) =>
      request<Connection>("PATCH", `/connections/${id}`, conn),
    remove: (id: number) => request<void>("DELETE", `/connections/${id}`),
    models: (id: number, type?: string, all = false) =>
      request<{ models: ModelInfo[]; base_url?: string; endpoint_source?: string; models_path?: string; filtered?: boolean }>(
        "GET",
        `/connections/${id}/models${queryString({ type, all: all ? "1" : undefined })}`,
      ),
    test: (id: number) => request<ConnectionTest>("POST", `/connections/${id}/test`),
    health: (id: number) => request<ConnectionHealth>("GET", `/connections/${id}/health`),
    cacheGroups: () => request<{ groups: CacheGroup[] }>("GET", "/connections/cache-groups"),
  },
  user: {
    get: () => request<{ name: string; note?: string; config?: unknown }>("GET", "/user"),
    put: (profile: { name: string; note?: string; config?: unknown }) =>
      request<unknown>("PUT", "/user", profile),
    patch: (patch: { name?: string; note?: string; config?: unknown; clear?: string[] }) =>
      request<{ name: string; note?: string; config?: unknown }>("PATCH", "/user", patch),
  },
  profile: {
    /** Inherited (pre-chat) settings the server owns; one read per screen mount. */
    effective: () => request<EffectiveConfig>("GET", "/profile/effective"),
    reset: (clearConnections = false) =>
      request<{ chats: number; connections_cleared: boolean }>("POST", "/profile/reset", {
        clear_connections: clearConnections,
      }),
    /** Seed provenance and the update prompt for the materialized profile defaults. */
    seeds: () => request<SeedList>("GET", "/profile/seeds"),
    /**
     * Scoped reimport: applies the shipped origin to exactly these units.
     * Fields narrows one unit to selected nested leaves; an empty list means
     * every leaf. mode "skip" previews without writing.
     */
    reimportSeeds: (
      ids: string[],
      mode: "accept" | "skip" = "accept",
      fields?: Record<string, string[]>,
    ) =>
      request<{ report: SeedReport; seeds: SeedStatus[]; update: SeedUpdate }>(
        "POST",
        "/profile/seeds/reimport",
        {
          ids,
          mode,
          ...(fields ? { fields } : {}),
        },
      ),
    /** Records the profile's skip decision for the current catalog version. */
    skipSeeds: () => request<SeedList>("POST", "/profile/seeds/skip"),
  },
  tokens: {
    /** Editor token counts with an optional connection tokenizer. */
    count: (opts: { text?: string; texts?: string[]; connectionId?: number }) =>
      request<{ tokens: number; counts?: number[]; encoding: string }>("POST", "/tokens", {
        text: opts.text ?? "",
        texts: opts.texts,
        connection_id: opts.connectionId ?? 0,
      }),
  },
  scroll: {
    /** Profile-level budget preview; the server runs the real planner. */
    preview: (body: {
      mcw: number;
      budget: ScrollBudgetSettings;
      hard?: BudgetHard;
      lore_budget?: number;
      lore_overage?: number;
    }) => request<BudgetReport>("POST", "/scroll/preview", body),
  },
  defaults: {
    get: () => request<Defaults>("GET", "/defaults"),
    catalog: () => request<DefaultsCatalog>("GET", "/profile/defaults/catalog"),
    import: (body: {
      universes?: string[];
      characters?: string[];
      mode?: string;
    }) => request<DefaultsImportReport>("POST", "/profile/defaults/import", body),
  },
  guided: {
    /** Drafts one scope with one chat connection; nothing is saved. */
    card: (
      kind: GuidedDraftKind,
      input: string,
      connectionId: number,
      body: {
        scenario?: GuidedScenarioSource;
        greeting?: GuidedGreetingSource;
        template?: string;
        schema?: string;
      } = {},
    ) =>
      request<GuidedCardResult>("POST", "/guided/card", {
        kind,
        input,
        connection_id: connectionId,
        ...body,
      }),
    /** Counts the exact guided payload without calling the provider. */
    preview: (body: GuidedRequest) =>
      request<GuidedPreview>("POST", "/guided/preview", body),
    /** The effective guides plus the editor's variable/flag/macro reference. */
    get: () => request<GuidedView>("GET", "/guided"),
    /** Saves one profile-owned guide (template + schema). */
    save: (kind: GuidedDraftKind, body: { template: string; schema: string }) =>
      request<GuidedScopeGuide>("PUT", `/guided/${kind}`, body),
    /** Clears one profile override, restoring the seeded guide. */
    reset: (kind: GuidedDraftKind) =>
      request<GuidedScopeGuide>("DELETE", `/guided/${kind}`),
  },
  promptbook: {
    list: () => request<{ entries: PromptbookEntry[] }>("GET", "/promptbook"),
    put: (
      name: string,
      entry: {
        text: string;
        note?: string;
        placement?: "instruction" | "post";
        scope?: string[];
        created_by?: string;
        version?: string;
      },
    ) => request<PromptbookEntry>("PUT", `/promptbook/${encodeURIComponent(name)}`, entry),
    remove: (name: string) =>
      request<void>("DELETE", `/promptbook/${encodeURIComponent(name)}`),
    /** Restores a shipped preset in place; a deleted preset stays deleted. */
    reset: (name: string) =>
      request<PromptbookEntry>("POST", `/promptbook/${encodeURIComponent(name)}/reset`),
  },
  quickReplies: {
    list: () => request<{ quick_replies: QuickReply[] }>("GET", "/quickreplies"),
    put: (
      name: string,
      entry: { text: string; shortcut?: string; category?: string },
    ) =>
      request<QuickReply>("PUT", `/quickreplies/${encodeURIComponent(name)}`, entry),
    remove: (name: string) =>
      request<void>("DELETE", `/quickreplies/${encodeURIComponent(name)}`),
    reorder: (names: string[]) =>
      request<{ quick_replies: QuickReply[] }>("POST", "/quickreplies/reorder", { names }),
  },
  secrets: {
    list: () => request<{ secrets: SecretInfo[] }>("GET", "/secrets"),
    set: (name: string, value: string, account = "") =>
      request<void>("PUT", `/secrets/${encodeURIComponent(name)}`, { value, account }),
    remove: (name: string) => request<void>("DELETE", `/secrets/${encodeURIComponent(name)}`),
  },
};
