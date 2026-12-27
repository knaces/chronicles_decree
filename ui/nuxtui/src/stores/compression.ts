import { defineStore } from 'pinia';
import { computed, onScopeDispose, ref, watch } from 'vue';
import { sync } from '@/sync';
import type { CompressionClaimResult } from '@/sync';
import type {
  CompressionClaimRequestStrict,
  CompressionReleaseRequestStrict,
  CompressionWriteRequestStrict,
  CompressionWriteResponse,
} from '../contracts/wire.generated';
import { CompressionClient } from '@/compression/client';
import type { CompressionCallResult, CompressionState } from '@/compression/client';
import { canonicalModel, canonicalQuantize } from '@/compression/manifest';
import type { ModelRequest, QuantizeRequest } from '@/compression/manifest';
import { randomToken } from '@/shared/ids';
import { INACTIVE_AFTER_MS, pageVisible } from '@/shared/page-visibility';
import { unrefTimer } from '@/shared/timers';
import { getByPath } from './helpers';
import { browserEngineEnabled } from './profile-config-core';
import { useSessionStore } from './session';
import { useSettingsStore } from './settings';

// Browser compression engine store: the SINGLE designated importer of
// `@/compression/*` (boundary-lint carve-out for this file only). Owns the
// per-tab claim session id, the ~20s claim poll loop, lazy worker init on
// the first claim batch, serial claim -> compress -> CAS-write processing,
// and worker-state surfacing for the admin status surface. Components read
// this store only; the claim loop is background-only (no per-turn controls).
// `compressText` serves manual compression (stores/compressPreview.ts).

export const COMPRESSION_POLL_MS = 20_000;
export const COMPRESSION_LEASE_MARGIN_MS = 60_000;
/** Consecutive claim failures that pause claiming. */
export const COMPRESSION_FAILURE_LIMIT = 3;
/** First pause; must exceed the server's 2 minute browser-readiness window so
 * the server engine takes over. Each further pause doubles up to the maximum. */
export const COMPRESSION_COOLDOWN_MS = 10 * 60_000;
export const COMPRESSION_COOLDOWN_MAX_MS = 60 * 60_000;

export interface CompressionSyncLike {
  claim(body: CompressionClaimRequestStrict): Promise<CompressionClaimResult>;
  write(body: CompressionWriteRequestStrict): Promise<CompressionWriteResponse>;
  release(body: CompressionReleaseRequestStrict): Promise<void>;
}

export interface CompressionClientLike {
  init(quantize?: QuantizeRequest, model?: ModelRequest): Promise<CompressionState>;
  compress(
    text: string,
    options?: { rate?: number; force_tokens?: string[]; drop_consecutive?: boolean },
  ): Promise<CompressionCallResult>;
  onState(listener: (state: CompressionState) => void): () => void;
  getState(): CompressionState;
  dispose(): void;
}

export interface CompressionEngineDeps {
  syncLike: CompressionSyncLike;
  createClient: () => CompressionClientLike;
  sessionId?: string;
  now?: () => number;
  pollMs?: number;
  leaseMarginMs?: number;
}

export interface CompressionCounters {
  claimed: number;
  compressed: number;
  written: number;
  released: number;
  abandoned: number;
  errors: number;
}

interface BrowserSettings {
  rate: number;
  quantize: QuantizeRequest;
  model: ModelRequest;
  forceTokens: string[];
  dropConsecutive: boolean;
}

const EMPTY_COUNTERS: CompressionCounters = {
  claimed: 0,
  compressed: 0,
  written: 0,
  released: 0,
  abandoned: 0,
  errors: 0,
};

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function canonicalSettings(result: CompressionClaimResult): BrowserSettings {
  return {
    rate: result.settings.rate,
    quantize: canonicalQuantize(result.settings.quantize),
    model: canonicalModel(result.settings.model),
    forceTokens: [...result.settings.force_tokens],
    dropConsecutive: result.settings.drop_consecutive,
  };
}

/**
 * Engine core with injected sync/client seams (unit-tested with fakes; never
 * loads ORT). The Pinia store below wires the real sync facade + worker
 * client and gates the loop on session + profile engines config.
 */
export function createCompressionEngine(deps: CompressionEngineDeps) {
  const sessionId = deps.sessionId ?? randomToken();
  const now = deps.now ?? (() => Date.now());
  const pollMs = deps.pollMs ?? COMPRESSION_POLL_MS;
  const leaseMarginMs = deps.leaseMarginMs ?? COMPRESSION_LEASE_MARGIN_MS;

  const enabled = ref<boolean | null>(null);
  const running = ref(false);
  const workerState = ref<CompressionState>({ phase: 'idle' });
  const counters = ref<CompressionCounters>({ ...EMPTY_COUNTERS });
  const lastError = ref<string | null>(null);

  let client: CompressionClientLike | null = null;
  let unsubscribeState: (() => void) | null = null;
  let clientInit: Promise<CompressionState> | null = null;
  let clientInitKey: string | null = null;
  let timer: ReturnType<typeof setInterval> | null = null;
  let polling = false;
  let generation = 0;
  let failureStreak = 0;
  let cooldownMs = 0;
  let cooldownUntil = 0;
  /** Browser engine policy and request of the latest claim. */
  let claimSettings: BrowserSettings | null = null;
  let claimRequest: Promise<CompressionClaimResult> | null = null;

  function resetCooldown(): void {
    failureStreak = 0;
    cooldownMs = 0;
    cooldownUntil = 0;
  }

  /** Pause claiming: a claim marks this session ready on the server, which
   * would keep the server engine deferring to a browser that cannot deliver. */
  function enterCooldown(): void {
    failureStreak = 0;
    cooldownMs =
      cooldownMs === 0
        ? COMPRESSION_COOLDOWN_MS
        : Math.min(cooldownMs * 2, COMPRESSION_COOLDOWN_MAX_MS);
    cooldownUntil = now() + cooldownMs;
  }

  function bump(key: keyof CompressionCounters, by = 1): void {
    counters.value = { ...counters.value, [key]: counters.value[key] + by };
  }

  function noteError(err: unknown): void {
    lastError.value = errorText(err);
    bump('errors');
  }

  function ensureClient(settings: BrowserSettings | null): Promise<CompressionState> {
    if (!client) {
      client = deps.createClient();
      unsubscribeState = client.onState((state) => {
        workerState.value = { ...state };
        // A dead runtime (load failure, worker crash) must be loaded again.
        if (state.phase === 'unavailable') clientInit = null;
      });
      workerState.value = { ...client.getState() };
    }
    const quantize = settings?.quantize ?? 'auto';
    const model = settings?.model ?? 'auto';
    const key = `${quantize}:${model}`;
    if (clientInit && clientInitKey === key) return clientInit;
    clientInitKey = key;
    const active = client;
    clientInit = active.init(quantize, model).catch((err: unknown) => {
      if (clientInitKey === key) {
        clientInit = null;
        clientInitKey = null;
      }
      throw err;
    });
    return clientInit;
  }

  async function releaseBestEffort(claim: {
    chat_id: string;
    turn_id: string;
    lease_token: string;
  }): Promise<void> {
    try {
      await deps.syncLike.release({
        chat_id: claim.chat_id,
        turn_id: claim.turn_id,
        lease_token: claim.lease_token,
      });
      bump('released');
    } catch (err) {
      noteError(err);
    }
  }

  function leaseExpiring(expiresAt: number): boolean {
    return now() + leaseMarginMs >= expiresAt;
  }

  async function processClaim(
    claim: CompressionClaimResult['claims'][number],
    settings: BrowserSettings,
    run: number,
  ): Promise<void> {
    if (leaseExpiring(claim.expires_at)) {
      bump('abandoned');
      await releaseBestEffort(claim);
      return;
    }
    try {
      const active = client;
      if (!active) throw new Error('compression client is not initialized');
      const result = await active.compress(claim.text, {
        rate: settings.rate,
        force_tokens: [...settings.forceTokens, ...claim.keep_words],
        drop_consecutive: settings.dropConsecutive,
      });
      if (run !== generation) {
        bump('abandoned');
        await releaseBestEffort(claim);
        return;
      }
      bump('compressed');
      if (leaseExpiring(claim.expires_at)) {
        bump('abandoned');
        await releaseBestEffort(claim);
        return;
      }
      const written = await deps.syncLike.write({
        chat_id: claim.chat_id,
        turn_id: claim.turn_id,
        source: claim.text,
        text: result.text,
        lease_token: claim.lease_token,
        model: result.model,
      });
      if (written.written) {
        bump('written');
        if (run === generation) resetCooldown();
      }
    } catch (err) {
      noteError(err);
      if (run === generation) {
        failureStreak += 1;
        if (failureStreak >= COMPRESSION_FAILURE_LIMIT) enterCooldown();
      }
      await releaseBestEffort(claim);
    }
  }

  async function pollOnce(): Promise<void> {
    if (polling || now() < cooldownUntil) return;
    polling = true;
    const run = generation;
    try {
      claimRequest = deps.syncLike.claim({ session_id: sessionId });
      const result = await claimRequest;
      if (run !== generation) {
        for (const claim of result.claims ?? []) await releaseBestEffort(claim);
        return;
      }
      enabled.value = result.enabled;
      if (!result.enabled) {
        // Authoritative off: stop polling until a compression setting
        // changes (store watcher).
        stop();
        return;
      }
      const settings = canonicalSettings(result);
      claimSettings = settings;
      const claims = result.claims ?? [];
      if (claims.length === 0) return;
      bump('claimed', claims.length);
      try {
        await ensureClient(settings);
      } catch (err) {
        noteError(err);
        if (run === generation) enterCooldown();
        for (const claim of claims) await releaseBestEffort(claim);
        return;
      }
      if (run !== generation) {
        for (const claim of claims) await releaseBestEffort(claim);
        return;
      }
      for (const claim of claims) {
        if (run !== generation || now() < cooldownUntil) {
          await releaseBestEffort(claim);
          continue;
        }
        await processClaim(claim, settings, run);
      }
    } catch (err) {
      // Transient claim failure (offline/worker restart): record and keep
      // polling on the next tick instead of stopping the loop.
      noteError(err);
    } finally {
      polling = false;
    }
  }

  /**
   * Compress one text for the user to review, on the same worker and model as
   * the claim loop; nothing is written. The administrator's browser policy only
   * arrives with a claim, so this waits for the first one and falls back to the
   * runtime defaults when the server cannot be reached.
   */
  async function compressText(text: string): Promise<{ text: string; model: string }> {
    if (!claimSettings) {
      void pollOnce();
      await claimRequest?.catch(() => undefined);
    }
    const settings = claimSettings;
    await ensureClient(settings);
    const active = client;
    if (!active) throw new Error('compression client is not initialized');
    const result = await active.compress(
      text,
      settings
        ? {
            rate: settings.rate,
            force_tokens: settings.forceTokens,
            drop_consecutive: settings.dropConsecutive,
          }
        : {},
    );
    return { text: result.text, model: result.model };
  }

  function start(): void {
    if (timer !== null) return;
    resetCooldown();
    running.value = true;
    void pollOnce();
    // A page nobody has looked at for long stops asking, like the sync worker.
    let visibleAt = now();
    timer = setInterval(() => {
      if (pageVisible()) visibleAt = now();
      if (now() - visibleAt < INACTIVE_AFTER_MS) void pollOnce();
    }, pollMs);
    unrefTimer(timer);
  }

  function stop(): void {
    generation++;
    running.value = false;
    if (timer !== null) {
      clearInterval(timer);
      timer = null;
    }
    // Stop is the auth/profile boundary: cancel pending worker requests and
    // release its model/runtime allocation. In-flight claims are released by
    // their generation check when the awaited operation settles.
    unsubscribeState?.();
    unsubscribeState = null;
    clientInit = null;
    clientInitKey = null;
    try {
      client?.dispose();
    } catch {
      // Worker already stopped; dispose stays idempotent.
    }
    client = null;
    claimSettings = null;
    claimRequest = null;
    workerState.value = { phase: 'idle' };
  }

  function dispose(): void {
    stop();
  }

  return {
    sessionId,
    enabled,
    running,
    workerState,
    counters,
    lastError,
    start,
    stop,
    pollOnce,
    compressText,
    dispose,
  };
}

export const useCompressionStore = defineStore('compression', () => {
  const session = useSessionStore();
  const settings = useSettingsStore();
  const engine = createCompressionEngine({
    syncLike: sync.compression,
    createClient: () => new CompressionClient(),
  });

  // Cheap client-side gate: authenticated session + browser engine on in the
  // effective profile config. The claim response stays authoritative: an
  // `enabled:false` claim stops the loop until the engine list changes.
  const browserEnabled = computed(() => browserEngineEnabled(settings.effectiveValues));
  const engineSettings = computed(() =>
    JSON.stringify(getByPath(settings.effectiveValues ?? {}, 'compression.engines')),
  );
  watch(
    [() => session.authenticated, browserEnabled, engineSettings],
    ([authed, gate]) => {
      // Restart rather than start: the running or already stopped loop may
      // still hold an answer for the previous settings.
      engine.stop();
      if (authed && gate) engine.start();
    },
    { immediate: true },
  );

  onScopeDispose(() => engine.dispose());

  /** App-ready entry (boot initAuthedStores): ensure effective profile is
   * loaded so the gate can evaluate, then start when the gate passes. */
  function init(): void {
    void settings.ensureLoaded().catch(() => undefined);
    if (session.authenticated && browserEnabled.value) engine.start();
  }

  return {
    sessionId: engine.sessionId,
    enabled: engine.enabled,
    running: engine.running,
    workerState: engine.workerState,
    counters: engine.counters,
    lastError: engine.lastError,
    init,
    start: engine.start,
    stop: engine.stop,
    pollOnce: engine.pollOnce,
    compressText: engine.compressText,
    dispose: engine.dispose,
  };
});
