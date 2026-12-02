import { api } from "../api/client";
import type { ModelInfo, UpstreamProvider } from "../api/types";
import { errorMessage } from "../api/errors";

/** One cached model catalog shared by the API and connection forms.
 *
 * The catalog remembers which api/connection, connection type, and filter mode
 * produced the current list, so a repeated selection of the same row does not
 * re-fetch. It also keeps the resolved catalog path for the picker's status
 * line, and the "show all" escape hatch is part of the cache key.
 */
export class ModelCatalog {
  models: ModelInfo[] = [];
  loading = false;
  error = "";
  apiId = 0;
  connectionId = 0;
  /** Resolved provider catalog path (for the picker status line). */
  modelsPath = "";
  /** False when the "show all" escape hatch returned an unfiltered list. */
  filtered = true;
  private type = "";
  private all = false;

  constructor(private readonly changed: () => void = () => {}) {}

  /** Clears the last pull error without dropping the cached list. */
  clearError(): void {
    if (this.error === "") return;
    this.error = "";
    this.changed();
  }

  /** Clears the cached target (selection reset). */
  reset(): void {
    this.models = [];
    this.error = "";
    this.apiId = 0;
    this.connectionId = 0;
    this.type = "";
    this.all = false;
    this.modelsPath = "";
    this.filtered = true;
    this.changed();
  }

  /** Pulls an API-level model list; `type` scopes it to a connection type. */
  async loadAPI(apiId: number, force = false, type?: string, all = false): Promise<void> {
    if (!apiId) return;
    const modelsType = type ?? "";
    if (!force && apiId === this.apiId && modelsType === this.type && all === this.all) return;
    this.loading = true;
    this.error = "";
    try {
      const res = await api.apis.models(apiId, modelsType || undefined, all);
      this.apply(res.models, apiId, 0, modelsType, "", res.models_path ?? "", res.filtered ?? true, all);
    } catch (err) {
      this.apply([], apiId, 0, modelsType, errorMessage(err), "", true, all);
    } finally {
      this.loading = false;
      this.changed();
    }
  }

  /** Pulls a saved connection's own model list (it may override the API). */
  async loadConnection(connId: number, force = false, type?: string, all = false): Promise<void> {
    if (!connId) return;
    const modelsType = type ?? "";
    if (!force && connId === this.connectionId && modelsType === this.type && all === this.all) return;
    this.loading = true;
    this.error = "";
    try {
      const res = await api.connections.models(connId, modelsType || undefined, all);
      this.apply(res.models, 0, connId, modelsType, "", res.models_path ?? "", res.filtered ?? true, all);
    } catch (err) {
      this.apply([], 0, connId, modelsType, errorMessage(err), "", true, all);
    } finally {
      this.loading = false;
      this.changed();
    }
  }

  private apply(
    models: ModelInfo[],
    apiId: number,
    connId: number,
    type: string,
    error: string,
    modelsPath: string,
    filtered: boolean,
    all: boolean,
  ): void {
    this.models = models;
    this.apiId = apiId;
    this.connectionId = connId;
    this.type = type;
    this.error = error;
    this.modelsPath = modelsPath;
    this.filtered = filtered;
    this.all = all;
  }
}

/** Aggregate routers that understand provider selection. */
export function isAggregateProviderProtocol(protocol?: string): boolean {
  const key = (protocol ?? "").trim().toLowerCase();
  return key === "openrouter" || key === "nanogpt";
}

/** Cached upstream-provider catalog for the aggregate-router selector.
 *
 * The list is scoped by API, protocol, and model (NanoGPT enumerates providers
 * per model). A failed or empty pull keeps the selector editable; the error is
 * surfaced as a hint, never as a blocked form.
 */
export class ProviderCatalog {
  providers: UpstreamProvider[] = [];
  loading = false;
  error = "";
  apiId = 0;
  protocol = "";
  model = "";
  cached = false;
  stale = false;
  private changed: () => void;

  constructor(changed: () => void = () => {}) {
    this.changed = changed;
  }

  /** Clears the last pull error without dropping the cached list. */
  clearError(): void {
    if (this.error === "") return;
    this.error = "";
    this.changed();
  }

  /** Clears the cached target and list (selection reset). */
  reset(): void {
    this.providers = [];
    this.loading = false;
    this.error = "";
    this.apiId = 0;
    this.protocol = "";
    this.model = "";
    this.cached = false;
    this.stale = false;
    this.changed();
  }

  async load(apiId: number, protocol: string, model: string, force = false): Promise<void> {
    const keyProtocol = (protocol ?? "").trim().toLowerCase();
    const modelId = (model ?? "").trim();
    // OpenRouter's catalog is account-wide; NanoGPT enumerates per model.
    const cacheModel = keyProtocol === "nanogpt" ? modelId : "";
    if (!apiId || !isAggregateProviderProtocol(keyProtocol)) {
      this.apply([], apiId, keyProtocol, cacheModel, "", false, false);
      this.changed();
      return;
    }
    if (
      !force &&
      apiId === this.apiId &&
      keyProtocol === this.protocol &&
      cacheModel === this.model
    ) {
      return;
    }
    this.loading = true;
    this.error = "";
    try {
      const res = await api.apis.providers(apiId, modelId || undefined);
      this.apply(
        res.providers ?? [],
        apiId,
        keyProtocol,
        cacheModel,
        res.error ?? "",
        res.cached === true,
        res.stale === true,
      );
    } catch (err) {
      this.apply([], apiId, keyProtocol, cacheModel, errorMessage(err), false, false);
    } finally {
      this.loading = false;
      this.changed();
    }
  }

  private apply(
    providers: UpstreamProvider[],
    apiId: number,
    protocol: string,
    model: string,
    error: string,
    cached: boolean,
    stale: boolean,
  ): void {
    this.providers = providers;
    this.apiId = apiId;
    this.protocol = protocol;
    this.model = model;
    this.error = error;
    this.cached = cached;
    this.stale = stale;
  }
}
