// Debug settings: payload preview + continuous connection checks.
import { api } from "../api/client";
import { saveUserConfig } from "./config";

export interface DebugConfig {
  showPayloadBeforeSend: boolean;
  connectionChecks: boolean;
}

const LS_KEY = "chronicles.debug";
const DEFAULTS: DebugConfig = {
  showPayloadBeforeSend: false,
  connectionChecks: true,
};

const listeners = new Set<(cfg: DebugConfig) => void>();
let current: DebugConfig = readMirror();

export function normalizeDebugConfig(raw: unknown): DebugConfig {
  const value = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  return {
    showPayloadBeforeSend:
      value.show_payload_before_send === true || value.showPayloadBeforeSend === true,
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
    const user = await api.user.get();
    const raw = (user.config as Record<string, unknown> | undefined)?.["debug"];
    current = normalizeDebugConfig(raw);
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
