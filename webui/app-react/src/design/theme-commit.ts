// The single writer of the `theme/active` row (ui-foundation.md 6.6,
// ui-editor-shell.md A-17): the Appearance channel's direct conditional PUT. It
// keeps the active item's custom CSS under the policy cap before the write and
// retries exactly once with a smaller stylesheet on the server's oversize signal.
// No mirror and no store creation: persistence and conflict handling stay in the
// draft controller.

import { UiStateTooLargeError } from "../host/ui-state-client";
import type { Row, UIStateClient } from "../host/ui-state-client";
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

export interface PutThemeEnvelopeOptions {
  client: UIStateClient;
  envelope: ThemeEnvelope;
  /** Row revision the draft was loaded at; `overwrite` drops it deliberately. */
  revision: number;
  /** Overrides `CUSTOM_CSS_POLICY_CAP` for tests and future tuning. */
  policyCap?: number;
  /** The explicit Overwrite path only (plan 4.10); never a default. */
  overwrite?: boolean;
}

export interface PutThemeEnvelopeResult {
  value: ThemeEnvelope;
  revision: number;
  /** The server row, so the owner can `store.applyRemote(row)` (A-17). */
  row: Row;
}

/** Trims the rendered item's CSS to `cap`; returns `envelope` untouched when it fits. */
function cappedEnvelope(envelope: ThemeEnvelope, cap: number): ThemeEnvelope {
  const id = renderedItemId(envelope);
  const css = customCssOf(envelope, id);
  if (encoder.encode(css).length <= cap) return envelope;
  return withActiveCss(envelope, id, trimCssToBytes(css, cap));
}

function putRow(
  client: UIStateClient,
  envelope: ThemeEnvelope,
  revision: number,
  overwrite: boolean,
): Promise<Row> {
  return client.put("theme", "active", { revision, value: envelope, overwrite });
}

/**
 * The Appearance channel's writer (A-17): one conditional `PUT` of the whole
 * envelope against the row's integer `revision`. The oversize policy trims to
 * `CUSTOM_CSS_POLICY_CAP` first, then halves the custom CSS and retries exactly
 * once on `UiStateTooLargeError`. A `409` is not caught here:
 * `UiStateConflictError` propagates to the draft controller.
 */
export async function putThemeEnvelope(
  options: PutThemeEnvelopeOptions,
): Promise<PutThemeEnvelopeResult> {
  const cap = options.policyCap ?? CUSTOM_CSS_POLICY_CAP;
  const overwrite = options.overwrite === true;
  let envelope = cappedEnvelope(options.envelope, cap);

  try {
    const row = await putRow(options.client, envelope, options.revision, overwrite);
    return { value: envelope, revision: row.revision, row };
  } catch (error) {
    if (!(error instanceof UiStateTooLargeError)) throw error;

    const id = renderedItemId(envelope);
    const css = customCssOf(envelope, id);
    const bytes = encoder.encode(css).length;
    if (bytes === 0) throw error;

    envelope = withActiveCss(envelope, id, trimCssToBytes(css, Math.floor(bytes / 2)));
    const row = await putRow(options.client, envelope, options.revision, overwrite);
    return { value: envelope, revision: row.revision, row };
  }
}
