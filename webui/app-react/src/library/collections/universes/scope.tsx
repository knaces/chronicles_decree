// Generation-surface scope vocabulary (ui-collections-guided.md 5.7; Lit
// `components/library/instruction-scope.ts`). The keys mirror the server
// `promptscope`; an empty or omitted selection means every surface and always
// renders as all three checked. Pure helpers plus the one checkbox control.

import type { ReactElement } from "react";
import { Checkbox, Stack, Text } from "@mantine/core";

/** The three generation surfaces in canonical order. */
export const SCOPE_SURFACES = [
  { key: "user", label: "user (main reply)" },
  { key: "party", label: "party generation" },
  { key: "universe", label: "universe reaction" },
] as const;

/** One generation surface key. */
export type ScopeKey = (typeof SCOPE_SURFACES)[number]["key"];

const SCOPE_KEYS: ScopeKey[] = SCOPE_SURFACES.map((option) => option.key);
const SCOPE_LABELS = new Map<string, string>(
  SCOPE_SURFACES.map((option) => [option.key, option.label]),
);

/** Every surface in canonical order. */
export function allScopes(): ScopeKey[] {
  return [...SCOPE_KEYS];
}

/** Canonical selected keys; an empty or omitted selection means every surface. */
export function scopeSelection(raw?: readonly string[]): ScopeKey[] {
  const picked = new Set(raw ?? []);
  if (picked.size === 0) return allScopes();
  const selected = SCOPE_KEYS.filter((key) => picked.has(key));
  return selected.length ? selected : allScopes();
}

/** Human-readable surface list for row meta and editor hints. */
export function scopeSummary(raw?: readonly string[]): string {
  const selected = scopeSelection(raw);
  if (selected.length === SCOPE_SURFACES.length) return "all surfaces";
  return selected.map((key) => SCOPE_LABELS.get(key) ?? key).join(" / ");
}

/** Compact canonical keys for list badges. */
export function scopeKeys(raw?: readonly string[]): string {
  return scopeSelection(raw).join("/");
}

/** The checkbox group bound to one rule/scenario scope list. */
export interface ScopeFieldProps {
  value?: readonly string[];
  onChange(next: ScopeKey[]): void;
  help?: string;
  label?: string;
}

/**
 * Checkbox group for `user|party|universe`; clearing every box falls back to all
 * surfaces rather than the backend's "empty means all" trap.
 */
export function ScopeField({
  value,
  onChange,
  help = "Which generation surfaces use this. All three is the default; an empty scope means every surface.",
  label = "scope",
}: ScopeFieldProps): ReactElement {
  const selected = new Set(scopeSelection(value));
  return (
    <Stack gap={4} data-ui-scope>
      <Text size="xs" c="dimmed">
        {label}
      </Text>
      {SCOPE_SURFACES.map((option) => (
        <Checkbox
          key={option.key}
          size="xs"
          label={option.label}
          checked={selected.has(option.key)}
          data-ui-scope-key={option.key}
          onChange={(event) => {
            const next = new Set(selected);
            if (event.currentTarget.checked) next.add(option.key);
            else next.delete(option.key);
            const canonical = allScopes().filter((key) => next.has(key));
            onChange(canonical.length ? canonical : allScopes());
          }}
        />
      ))}
      <Text size="xs" c="dimmed">
        {help}
      </Text>
    </Stack>
  );
}
