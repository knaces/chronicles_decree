// The single writer of the `theme/active` row (ui-foundation.md 6.6, P4A).
// Keep the active item's custom CSS under the policy cap before the write, and
// retry exactly once with a smaller stylesheet on the server's oversize signal
// (`stale && pending === false`). No transport, no mirror, no store creation:
// persistence and conflict handling stay in the row store.

import type { RowStore } from "../host/ui-state-row";
import { CUSTOM_CSS_POLICY_CAP } from "./custom-css";
import { normalizeUiConfig } from "./ui-config";
import type { ThemeEnvelope, UiConfig } from "./ui-config";

const encoder = new TextEncoder();

/** UTF-8 byte size of the stored envelope, as the server measures it. */
export function themeEnvelopeBytes(envelope: ThemeEnvelope): number {
  return encoder.encode(JSON.stringify(envelope)).length;
}

/**
 * Largest prefix of `css` within `maxBytes`: cut at the last `}` that fits so a
 * rule is never split, otherwise sliced at a code-unit boundary. The result is
 * measured with `TextEncoder`, so multibyte input never exceeds the budget.
 */
export function trimCssToBytes(css: string, maxBytes: number): string {
  if (maxBytes <= 0) return "";
  if (encoder.encode(css).length <= maxBytes) return css;

  let cut = -1;
  let close = css.indexOf("}");
  while (close !== -1) {
    if (encoder.encode(css.slice(0, close + 1)).length > maxBytes) break;
    cut = close + 1;
    close = css.indexOf("}", close + 1);
  }
  if (cut >= 0) return css.slice(0, cut);

  // No whole rule fits: binary-search the largest prefix (byte growth is
  // monotone, so the predicate is true then false).
  let low = 0;
  let high = css.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (encoder.encode(css.slice(0, mid)).length <= maxBytes) low = mid;
    else high = mid - 1;
  }
  return css.slice(0, low);
}

export interface SaveThemeEnvelopeOptions {
  store: RowStore;
  envelope: ThemeEnvelope;
  /** Overrides `CUSTOM_CSS_POLICY_CAP` for tests and future tuning. */
  policyCap?: number;
}

export type SaveThemeEnvelopeResult =
  | { ok: true }
  | { ok: false; reason: "too-large"; envelope: ThemeEnvelope };

/** The item `resolveThemeEnvelope` would render: active if present, else first. */
function renderedItemId(envelope: ThemeEnvelope): string | undefined {
  const active = envelope.themes.find((item) => item.id === envelope.activeId);
  return (active ?? envelope.themes[0])?.id;
}

function customCssOf(envelope: ThemeEnvelope, id: string | undefined): string {
  if (id === undefined) return "";
  return envelope.themes.find((item) => item.id === id)?.config.customCss ?? "";
}

/** Fresh clone (normalize reattaches the derived `colors` getter) with new CSS. */
function withCustomCss(config: UiConfig, css: string): UiConfig {
  const next = normalizeUiConfig(config);
  next.customCss = css;
  return next;
}

function withActiveCss(
  envelope: ThemeEnvelope,
  id: string | undefined,
  css: string,
): ThemeEnvelope {
  if (id === undefined) return envelope;
  return {
    activeId: envelope.activeId,
    themes: envelope.themes.map((item) =>
      item.id === id ? { ...item, config: withCustomCss(item.config, css) } : item,
    ),
  };
}

/** Oversize is reported as `stale` with the write already dropped (`pending` false). */
function isOversizeSignal(store: RowStore): boolean {
  const state = store.getState();
  return state.status === "stale" && state.pending === false;
}

/** A flushed write that is not the oversize signal: only `idle` counts as saved. */
function settled(
  store: RowStore,
  envelope: ThemeEnvelope,
): SaveThemeEnvelopeResult {
  return store.getState().status === "idle"
    ? { ok: true }
    : { ok: false, reason: "too-large", envelope };
}

/**
 * Writes the envelope and awaits the row store's flush. The active item's CSS is
 * trimmed to `policyCap` first; on the oversize signal the CSS is halved and one
 * more write is attempted. Two writes at most, then `{ok:false}`.
 */
export async function saveThemeEnvelope(
  options: SaveThemeEnvelopeOptions,
): Promise<SaveThemeEnvelopeResult> {
  const cap = options.policyCap ?? CUSTOM_CSS_POLICY_CAP;
  const id = renderedItemId(options.envelope);

  let envelope = options.envelope;
  const css = customCssOf(envelope, id);
  if (encoder.encode(css).length > cap) {
    envelope = withActiveCss(envelope, id, trimCssToBytes(css, cap));
  }

  options.store.set(envelope);
  await options.store.flush();

  if (!isOversizeSignal(options.store)) return settled(options.store, envelope);

  const firstCss = customCssOf(envelope, id);
  const firstBytes = encoder.encode(firstCss).length;
  const retried = withActiveCss(
    envelope,
    id,
    trimCssToBytes(firstCss, Math.floor(firstBytes / 2)),
  );

  options.store.set(retried);
  await options.store.flush();

  if (isOversizeSignal(options.store)) {
    return { ok: false, reason: "too-large", envelope: retried };
  }
  return settled(options.store, retried);
}
