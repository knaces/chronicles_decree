// Debug settings: payload preview + continuous connection checks.
import { createPreferenceStore } from "./preference-store";

export interface DebugConfig {
  showPayloadBeforeSend: boolean;
  storePayload: boolean;
  connectionChecks: boolean;
}

const LS_KEY = "chronicles.debug";
const DEFAULTS: DebugConfig = {
  showPayloadBeforeSend: false,
  storePayload: false,
  connectionChecks: true,
};

export function normalizeDebugConfig(raw: unknown): DebugConfig {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    showPayloadBeforeSend:
      value.show_payload_before_send === true || value.showPayloadBeforeSend === true,
    storePayload: value.store_payload === true || value.storePayload === true,
    connectionChecks:
      value.connection_checks !== false && value.connectionChecks !== false,
  };
}

const store = createPreferenceStore<DebugConfig>({
  key: LS_KEY,
  domain: "debug",
  defaults: DEFAULTS,
  normalize: normalizeDebugConfig,
  applyWhenEmpty: true,
});

export function debugConfig(): DebugConfig {
  return store.get();
}

export function subscribeDebugConfig(fn: (cfg: DebugConfig) => void): () => void {
  return store.subscribe(fn);
}

export async function loadDebugConfig(): Promise<DebugConfig> {
  return store.load();
}

export async function updateDebugConfig(patch: Partial<DebugConfig>): Promise<DebugConfig> {
  await store.save(patch);
  return store.get();
}
