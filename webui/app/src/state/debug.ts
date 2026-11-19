// Debug settings: payload preview + continuous connection checks.
import { loadProfile, saveUserConfig } from "./profile";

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

const listeners = new Set<(cfg: DebugConfig) => void>();
let current: DebugConfig = readMirror();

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

function readMirror(): DebugConfig {
  try {
    const raw = localStorage.getItem(LS_KEY);
    return normalizeDebugConfig(raw ? JSON.parse(raw) : DEFAULTS);
  } catch {
    return { ...DEFAULTS };
  }
}

function emit(): void {
  for (const listener of listeners) listener(current);
}

export function debugConfig(): DebugConfig {
  return current;
}

export function subscribeDebugConfig(fn: (cfg: DebugConfig) => void): () => void {
  listeners.add(fn);
  fn(current);
  return () => listeners.delete(fn);
}

export async function loadDebugConfig(): Promise<DebugConfig> {
  try {
    const profile = await loadProfile();
    current = normalizeDebugConfig(profile.config["debug"]);
    localStorage.setItem(LS_KEY, JSON.stringify(current));
    emit();
  } catch {
    current = readMirror();
    emit();
  }
  return current;
}

export async function updateDebugConfig(patch: Partial<DebugConfig>): Promise<DebugConfig> {
  current = { ...current, ...patch };
  localStorage.setItem(LS_KEY, JSON.stringify(current));
  emit();
  try {
    await saveUserConfig({ debug: current });
  } catch {
    // localStorage mirror is the fallback when the server is unreachable
  }
  return current;
}

/** Applies a change made in another tab (localStorage event). */
export function refreshDebugMirror(): void {
  current = readMirror();
  emit();
}
