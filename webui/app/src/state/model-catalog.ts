import { api } from "../api/client";
import type { ModelInfo } from "../api/types";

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
      this.apply([], apiId, 0, modelsType, errorText(err), "", true, all);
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
      this.apply([], 0, connId, modelsType, errorText(err), "", true, all);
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

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}
