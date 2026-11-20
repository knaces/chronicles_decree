// Context-window helpers: section grouping, budget metrics, and compact
// token formatting for the status meter and the inspector.
import type { ContextBlock, ContextPayload, ContextSection } from "../api/types";

/** Prompt order. Cache-critical: keep in sync with scroll.Section. */
export const CONTEXT_SECTIONS: ContextSection[] = ["static", "scroll", "transient", "volatile"];

export interface ContextSectionGroup {
  section: ContextSection;
  tokens: number;
  blocks: ContextBlock[];
}

/** Groups blocks by section in prompt order, keeping block order. */
export function groupContext(payload: ContextPayload | null): ContextSectionGroup[] {
  if (!payload) return [];
  const groups = new Map<ContextSection, ContextSectionGroup>(
    CONTEXT_SECTIONS.map((section) => [section, { section, tokens: 0, blocks: [] }]),
  );
  for (const block of payload.blocks) {
    const group = groups.get(block.section);
    if (!group) continue; // ignore unknown sections rather than misplacing them
    group.blocks.push(block);
    group.tokens += block.tokens ?? 0;
  }
  return CONTEXT_SECTIONS.map((section) => groups.get(section)!).filter(
    (group) => group.blocks.length > 0,
  );
}

/** Inspector tabs: the cached prefix/history vs the dynamic tail. */
export type ContextTab = "settings" | "static" | "volatile";

const TAB_SECTIONS: Record<Exclude<ContextTab, "settings">, ContextSection[]> = {
  static: ["static", "scroll"],
  volatile: ["transient", "volatile"],
};

/** Block groups for one inspector tab (empty for the settings tab). */
export function groupsForTab(
  payload: ContextPayload | null,
  tab: ContextTab,
): ContextSectionGroup[] {
  if (tab === "settings") return [];
  const sections = TAB_SECTIONS[tab];
  return groupContext(payload).filter((group) => sections.includes(group.section));
}

export interface ContextMetrics {
  used: number;
  max: number;
  /** 0-100, clamped. */
  percent: number;
  /** Logical turns until the next rebuild checkpoint (0 = due). */
  rebuildIn: number;
  compressedTurns: number;
  summaryTokens: number;
}

export function contextMetrics(payload: ContextPayload | null): ContextMetrics {
  if (!payload) {
    return { used: 0, max: 0, percent: 0, rebuildIn: 0, compressedTurns: 0, summaryTokens: 0 };
  }
  const used = payload.total_tokens ?? 0;
  const max = payload.max_window ?? 0;
  const percent = max > 0 ? Math.min(100, Math.round((used / max) * 100)) : 0;
  const compressedTurns = payload.blocks.filter((block) => block.compressed).length;
  const summaryTokens = payload.blocks
    .filter((block) => block.source === "summary-head")
    .reduce((sum, block) => sum + (block.tokens ?? 0), 0);
  return {
    used,
    max,
    percent,
    rebuildIn: Math.max(0, (payload.rebuild_turns ?? 0) - (payload.turns_since_rebuild ?? 0)),
    compressedTurns,
    summaryTokens,
  };
}

/** Compact token counts: 960, 1.2k, 18.4k, 40k, 123k. */
export function formatTokens(tokens: number): string {
  const n = Math.max(0, Math.round(tokens));
  if (n < 1000) return String(n);
  if (n < 100000) {
    const k = n / 1000;
    return Number.isInteger(k) ? `${k}k` : `${k.toFixed(1)}k`;
  }
  return `${Math.round(n / 1000)}k`;
}

/** Status-meter text, e.g. "ctx 46% (18.4k/40k) · rb 3/16". */
export function meterText(payload: ContextPayload | null): string {
  if (!payload || payload.max_window <= 0) return "";
  const metrics = contextMetrics(payload);
  const warned = (payload.warnings?.length ?? 0) > 0 || (payload.budget?.warnings?.length ?? 0) > 0;
  return `ctx ${metrics.percent}% (${formatTokens(metrics.used)}/${formatTokens(metrics.max)}) · rb ${metrics.rebuildIn}/${payload.rebuild_turns}${warned ? " · ⚠" : ""}`;
}
