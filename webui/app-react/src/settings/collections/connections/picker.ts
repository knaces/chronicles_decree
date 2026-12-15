// Model and upstream-provider catalogs (ui-collections-guided.md 6.2, Lit
// parity from `state/model-catalog.ts` and the provider helpers in
// `components/settings/connection-form-views.ts`).
//
// The catalog key is `(target, type, all)`: the target is a saved connection or
// an API row, the connection type scopes the provider's own filter, and the
// "show all" escape hatch is part of the key. `refresh` re-requests the SAME key
// (`force` bypasses only the key, never inventing a second cache entry), and
// TanStack Query scopes every response to its key, which is the request
// generation guard: a late answer for a previous target lands under that
// target's key and is never rendered.
//
// Provider requests send the API id and the model only. The protocol never
// travels on the wire; it selects the key (and NanoGPT's per-model scope, which
// the server authorizes through the API row). `filtered` is server-authored and
// is never inferred client-side.

import { useQuery } from "@tanstack/react-query";
import type { API, ConnectionType } from "../../../api/entities";
import { apiJSON } from "../../../api/http";
import { CONNECTION_TYPE_OPTIONS } from "../../options";
import type { ProviderSpec } from "./queries";

/** One catalog model row; mirrors the Lit `ModelInfo` wire shape. */
export interface ModelInfo {
  id: string;
  owned_by?: string;
  context_window?: number;
  max_output_tokens?: number;
  input_cost_per_million?: number;
  output_cost_per_million?: number;
  mode?: string;
  supports_vision?: boolean;
  supports_reasoning?: boolean;
  metadata_source?: string;
}

/** One upstream provider of an aggregate router. */
export interface UpstreamProvider {
  id: string;
  name?: string;
  available?: boolean;
}

interface ModelsPayload {
  models?: ModelInfo[];
  models_path?: string;
  filtered?: boolean;
}

interface ProvidersPayload {
  providers?: UpstreamProvider[];
  protocol?: string;
  model?: string;
  fetched_at?: number;
  cached?: boolean;
  stale?: boolean;
  error?: string;
}

function modelsQuery(type: string, all: boolean): string {
  const params = new URLSearchParams();
  if (type !== "") params.set("type", type);
  if (all) params.set("all", "1");
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

export interface ModelCatalogOptions {
  apiId: number;
  /** Non-zero targets the saved connection's own list (it may override the API). */
  connectionId: number;
  type: ConnectionType | "";
  all: boolean;
  enabled?: boolean;
}

export interface ModelCatalogResult {
  models: ModelInfo[];
  loading: boolean;
  error: string;
  /** The resolved catalog path, for the picker's status line. */
  modelsPath: string;
  /** Server-authored: false means the "show all" escape hatch returned everything. */
  filtered: boolean;
  target: "api" | "connection" | "";
  /** Re-requests the same key; `force` never changes the cache key. */
  refresh(): void;
}

/** The one model catalog, shared by the connection editor (Lit parity). */
export function useModelCatalog(options: ModelCatalogOptions): ModelCatalogResult {
  const { apiId, connectionId, type, all, enabled = true } = options;
  const onConnection = connectionId > 0;
  const target = onConnection ? `connection:${connectionId}` : apiId > 0 ? `api:${apiId}` : "";
  const ready = enabled && target !== "";
  const key = ["connections", "catalog", "models", target, type, all] as const;
  const query = useQuery<ModelsPayload>({
    queryKey: key,
    queryFn: () => {
      const suffix = modelsQuery(type, all);
      return onConnection
        ? apiJSON<ModelsPayload>(`/connections/${connectionId}/models${suffix}`)
        : apiJSON<ModelsPayload>(`/apis/${apiId}/models${suffix}`);
    },
    enabled: ready,
    // The catalog is fetched on demand (the picker's button), never polled;
    // `refresh` is the only re-request path.
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  return {
    models: query.data?.models ?? [],
    loading: query.isFetching,
    error: query.isError
      ? query.error instanceof Error && query.error.message !== ""
        ? query.error.message
        : "The model list could not be read."
      : "",
    modelsPath: query.data?.models_path ?? "",
    filtered: query.data?.filtered ?? true,
    target: onConnection ? "connection" : apiId > 0 ? "api" : "",
    refresh: () => {
      if (!ready) return;
      void query.refetch();
    },
  };
}

/** Routers that understand provider selection. */
export function isAggregateProviderProtocol(protocol?: string): boolean {
  const key = (protocol ?? "").trim().toLowerCase();
  return key === "openrouter" || key === "nanogpt";
}

/** Matches a preset by URL host (a generic openai row pointed at a router). */
export function detectProviderForURL(
  providers: readonly ProviderSpec[],
  rawBaseURL: string,
): ProviderSpec | undefined {
  const raw = rawBaseURL.trim();
  if (!raw) return undefined;
  let host = "";
  try {
    host = new URL(raw).hostname.toLowerCase();
  } catch {
    return undefined;
  }
  if (!host) return undefined;
  return providers.find((provider) => {
    if (!provider.default_base_url) return false;
    try {
      return new URL(provider.default_base_url).hostname.toLowerCase() === host;
    } catch {
      return false;
    }
  });
}

/** The concrete aggregate protocol for an API row, including a router URL. */
export function aggregateProviderKey(
  providers: readonly ProviderSpec[],
  api?: API,
): string {
  if (!api) return "";
  if (isAggregateProviderProtocol(api.protocol)) return api.protocol;
  if (api.protocol !== "openai") return "";
  const detected = detectProviderForURL(providers, api.connection);
  return detected && isAggregateProviderProtocol(detected.key) ? detected.key : "";
}

const CONNECTION_TYPE_VALUES: readonly string[] = CONNECTION_TYPE_OPTIONS.map(
  (option) => option.value,
);

/** The connection types one protocol offers, in display order. */
export function connectionTypesFor(provider?: ProviderSpec): ConnectionType[] {
  const types = (provider?.connection_types ?? []).filter((type): type is ConnectionType =>
    CONNECTION_TYPE_VALUES.includes(type),
  );
  return types.length > 0 ? types : ([...CONNECTION_TYPE_VALUES] as ConnectionType[]);
}

/** Prefers chat when the protocol supports it (Lit `defaultConnectionType`). */
export function defaultConnectionType(provider?: ProviderSpec): ConnectionType {
  const types = connectionTypesFor(provider);
  return types.includes("chat") ? "chat" : types[0];
}

export interface ProviderCatalogOptions {
  apiId: number;
  protocol: string;
  model: string;
  enabled?: boolean;
}

export interface ProviderCatalogResult {
  providers: UpstreamProvider[];
  loading: boolean;
  error: string;
  cached: boolean;
  stale: boolean;
  /** Re-requests the same key; the key never carries `protocol` twice. */
  refresh(): void;
}

/**
 * The cached upstream-provider catalog. A failed or empty pull keeps the field
 * editable and surfaces the error as a hint, never as a blocked form.
 */
export function useProviderCatalog(options: ProviderCatalogOptions): ProviderCatalogResult {
  const { apiId, model, enabled = true } = options;
  const protocol = (options.protocol ?? "").trim().toLowerCase();
  // OpenRouter's catalog is account-wide; NanoGPT enumerates per model.
  const cacheModel = protocol === "nanogpt" ? model.trim() : "";
  const ready = enabled && apiId > 0 && isAggregateProviderProtocol(protocol);
  const query = useQuery<ProvidersPayload>({
    queryKey: ["connections", "catalog", "providers", apiId, protocol, cacheModel],
    queryFn: () => {
      const suffix = model.trim() === "" ? "" : `?model=${encodeURIComponent(model.trim())}`;
      return apiJSON<ProvidersPayload>(`/apis/${apiId}/providers${suffix}`);
    },
    enabled: ready,
    staleTime: 5 * 60_000,
    retry: false,
  });
  return {
    providers: query.data?.providers ?? [],
    loading: query.isFetching,
    error: query.isError
      ? query.error instanceof Error && query.error.message !== ""
        ? query.error.message
        : "The provider list could not be read."
      : (query.data?.error ?? ""),
    cached: query.data?.cached === true,
    stale: query.data?.stale === true,
    refresh: () => {
      if (!ready) return;
      void query.refetch();
    },
  };
}
