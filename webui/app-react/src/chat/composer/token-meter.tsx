// Token meter (ui-composer-jobs.md C-5, P2-2, A-6).
// Count-only and non-blocking: one `POST /tokens` per 300 ms pause with the
// previous call aborted, a 50-entry `(connectionId, textHash)` memory cache,
// and `-` for a failure. No budget tier and no `charged / mcw` are rendered:
// no `BudgetReport` reaches the client, so a fabricated denominator is worse
// than an honest absence. The tooltip states the exclusion.

import { useEffect, useRef, useState } from "react";
import { Tooltip } from "@mantine/core";
import { IconHash } from "@tabler/icons-react";
import type { CSSProperties, ReactElement } from "react";
import { apiJSON } from "../../api/http";

export const TOKEN_DEBOUNCE_MS = 300;
export const TOKEN_CACHE_LIMIT = 50;
export const TOKEN_TIMEOUT_MS = 10_000;

/** FNV-1a 32-bit over the draft plus its length, as a cache key. */
export function textHash(text: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16)}:${text.length}`;
}

export function tokenCacheKey(connectionId: number, text: string): string {
  return `${connectionId}:${textHash(text)}`;
}

const cache = new Map<string, number>();

export function readTokenCache(key: string): number | undefined {
  return cache.get(key);
}

/** Oldest entry drops first; the map iterates in insertion order. */
export function writeTokenCache(key: string, value: number): void {
  cache.delete(key);
  cache.set(key, value);
  while (cache.size > TOKEN_CACHE_LIMIT) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export function clearTokenCache(): void {
  cache.clear();
}

export type TokenStatus = "idle" | "loading" | "ready" | "unavailable" | "disabled";

export interface TokenCountState {
  status: TokenStatus;
  tokens: number | null;
}

interface TokenResponse {
  tokens?: unknown;
}

/**
 * Debounced draft count. Never throws and never blocks send: an aborted,
 * failed, or timed-out call reports `unavailable`.
 */
export function useTokenCount(text: string, connectionId: number | null): TokenCountState {
  const [state, setState] = useState<TokenCountState>({ status: "idle", tokens: null });
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => {
    controllerRef.current?.abort();
    controllerRef.current = null;

    if (connectionId === null) {
      setState({ status: "disabled", tokens: null });
      return undefined;
    }
    const draft = text.trim();
    if (draft === "") {
      setState({ status: "ready", tokens: 0 });
      return undefined;
    }

    const key = tokenCacheKey(connectionId, draft);
    const cached = readTokenCache(key);
    if (cached !== undefined) {
      setState({ status: "ready", tokens: cached });
      return undefined;
    }

    let cancelled = false;
    const controller = new AbortController();
    controllerRef.current = controller;
    setState((previous) => ({ status: "loading", tokens: previous.tokens }));

    const timer = setTimeout(() => {
      const timeout = setTimeout(() => controller.abort(), TOKEN_TIMEOUT_MS);
      void apiJSON<TokenResponse>("/tokens", {
        method: "POST",
        body: { text: draft, connection_id: connectionId },
        signal: controller.signal,
      })
        .then((body) => {
          if (cancelled) return;
          if (typeof body.tokens === "number" && Number.isFinite(body.tokens)) {
            writeTokenCache(key, body.tokens);
            setState({ status: "ready", tokens: body.tokens });
            return;
          }
          setState({ status: "unavailable", tokens: null });
        })
        .catch(() => {
          if (cancelled) return;
          setState({ status: "unavailable", tokens: null });
        })
        .finally(() => clearTimeout(timeout));
    }, TOKEN_DEBOUNCE_MS);

    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [text, connectionId]);

  return state;
}

const METER_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: 4,
  minWidth: 0,
  color: "var(--ui-muted)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  whiteSpace: "nowrap",
};

const VALUE_STYLE: CSSProperties = {
  fontVariantNumeric: "tabular-nums",
};

export interface TokenMeterProps {
  text: string;
  connectionId: number | null;
  /** Icon plus count; below 640 px container width (5.13.3). */
  compact?: boolean;
  /** Count moves into the tooltip only; below 400 px container width. */
  iconOnly?: boolean;
}

function meterLabel(state: TokenCountState): string {
  if (state.status === "disabled") return "Choose a connection";
  if (state.status === "unavailable") return "Token count unavailable";
  const count = state.tokens ?? 0;
  return `~${count} draft tokens`;
}

export function TokenMeter({
  text,
  connectionId,
  compact = false,
  iconOnly = false,
}: TokenMeterProps): ReactElement {
  const state = useTokenCount(text, connectionId);
  const value =
    state.status === "disabled" || state.status === "unavailable"
      ? "-"
      : `~${state.tokens ?? 0}`;
  const tooltip =
    state.status === "disabled"
      ? "Choose a connection to count draft tokens"
      : state.status === "unavailable"
        ? "Token count unavailable"
        : `Draft text only; prompt and history are excluded. ${value}`;

  return (
    <Tooltip label={tooltip} withArrow>
      <span
        style={METER_STYLE}
        aria-label={meterLabel(state)}
        data-composer-control="token-meter"
        data-token-status={state.status}
      >
        {compact || iconOnly ? <IconHash size={14} stroke={1.5} aria-hidden /> : null}
        {iconOnly ? null : (
          <span style={VALUE_STYLE} data-token-count>
            {value}
          </span>
        )}
      </span>
    </Tooltip>
  );
}
