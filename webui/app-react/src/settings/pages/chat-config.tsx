// Chat Config (ui-editor-shell.md 5.5, 9.2.5; E-12). Two channels, one Save:
// `history` writes the profile-config leaves through `PATCH /user` and
// `appearance` writes the whole `theme/active` envelope against its integer
// revision. The page declares `channels` + `render` only -- no footer, no width,
// no Save button; the host owns the shell and the one action region.
//
// `history` is filled from `GET /profile/effective` (the server is the only
// source for inherited values). The fill promise is created per mount and
// reused by a reload; an absent leaf stays absent so the control renders empty
// instead of presenting an invented literal default, and `defaults/` is never
// duplicated here.
//
// The appearance channel is constructed from the catalog's `theme/active` row
// store, which the host always creates: a missing store is a structural bug,
// not a page state, so it throws instead of writing a second row.

import { NumberInput, Select, SimpleGrid, Stack, Text } from "@mantine/core";
import type { ReactElement } from "react";
import { apiJSON } from "../../api/http";
import type { DraftChannel, DraftController } from "../../editor/draft-controller";
import { findRowStore } from "../../state/rows";
import { createConfigChannel } from "../channels/profile-config";
import { createThemeChannel } from "../channels/theme";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";
import { ThemeVariantsSection } from "../sections/theme-variants";

/** The `history` leaves this page owns; every one is a verified JSON tag. */
const HISTORY_PATHS = [
  "history.main_turns",
  "history.main_images",
  "history.older_turns",
  "history.older_images",
  "history.default_filter",
] as const;

type HistoryField = "main_turns" | "main_images" | "older_turns" | "older_images" | "default_filter";

interface HistoryLimit {
  label: string;
  min: number;
  max: number;
}

/** Server bounds (server/src/chat/history_settings.go); the control clamps too. */
const HISTORY_LIMITS: Record<Exclude<HistoryField, "default_filter">, HistoryLimit> = {
  main_turns: { label: "Main pull (turns)", min: 50, max: 500 },
  older_turns: { label: "Older pull (turns)", min: 25, max: 500 },
  main_images: { label: "Main pull (images)", min: 10, max: 200 },
  older_images: { label: "Older pull (images)", min: 10, max: 200 },
};

const HISTORY_FILTERS = [
  { value: "all", label: "All turns" },
  { value: "user", label: "User only" },
  { value: "assistant", label: "Assistant only" },
  { value: "party", label: "Party only" },
  { value: "universe", label: "Universe only" },
];

const HISTORY_FILTER_VALUES: ReadonlySet<string> = new Set(
  HISTORY_FILTERS.map((option) => option.value),
);

const HISTORY_FIELDS: readonly HistoryField[] = [
  "main_turns",
  "main_images",
  "older_turns",
  "older_images",
  "default_filter",
];

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** `GET /profile/effective` -> the resolved `history` block (shape-tolerant). */
async function readEffectiveHistory(): Promise<Record<string, unknown>> {
  const body: unknown = await apiJSON("/profile/effective");
  const history = isRecord(body) ? body.history : undefined;
  return isRecord(history) ? history : {};
}

function validateHistory(next: Record<string, unknown>): Record<string, string> | null {
  const errors: Record<string, string> = {};
  for (const [field, limit] of Object.entries(HISTORY_LIMITS)) {
    const value = next[field];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isInteger(value)) {
      errors[field] = `${limit.label} must be a whole number.`;
    } else if (value < limit.min || value > limit.max) {
      errors[field] = `${limit.label} must be between ${limit.min} and ${limit.max}.`;
    }
  }
  const filter = next.default_filter;
  if (filter !== undefined && (typeof filter !== "string" || !HISTORY_FILTER_VALUES.has(filter))) {
    errors.default_filter = "Choose one of the listed filters.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/**
 * The `history` channel. The effective read is lazy and cached for the channel's
 * lifetime (one mount), so a reload does not re-issue it and a rejected read
 * surfaces as the channel's load error instead of a silent default.
 */
function createHistoryChannel(): DraftChannel<Record<string, unknown>> {
  let effective: Promise<Record<string, unknown>> | null = null;
  return createConfigChannel({
    id: "history",
    paths: HISTORY_PATHS,
    async fill(current) {
      effective ??= readEffectiveHistory();
      const values = await effective;
      const filled: Record<string, unknown> = { ...current };
      for (const field of HISTORY_FIELDS) {
        if (filled[field] !== undefined) continue;
        const value = values[field];
        if (value !== undefined) filled[field] = value;
      }
      return filled;
    },
    validate: validateHistory,
  });
}

function numberValue(value: unknown): number | string {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

function toInteger(value: string | number): number | undefined {
  if (typeof value === "number") return Number.isFinite(value) ? Math.round(value) : undefined;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function HistorySection({ draft }: { draft: DraftController }): ReactElement {
  const history = isRecord(draft.values.history) ? draft.values.history : {};
  const errors = draft.fieldErrors.history ?? {};
  const set = (field: HistoryField, value: unknown): void => {
    draft.setValue("history", field, value);
  };

  return (
    <Stack gap="sm" data-ui-section="history">
      <div>
        <Text fw={600} size="sm">
          History
        </Text>
        <Text size="xs" c="dimmed">
          How much of the chat each generation pulls in. Empty fields stay unset.
        </Text>
      </div>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <div data-ui-history-field="main_turns">
          <NumberInput
            label={HISTORY_LIMITS.main_turns.label}
            min={HISTORY_LIMITS.main_turns.min}
            max={HISTORY_LIMITS.main_turns.max}
            clampBehavior="strict"
            allowDecimal={false}
            allowNegative={false}
            value={numberValue(history.main_turns)}
            error={errors.main_turns}
            onChange={(value) => set("main_turns", toInteger(value))}
          />
        </div>
        <div data-ui-history-field="older_turns">
          <NumberInput
            label={HISTORY_LIMITS.older_turns.label}
            min={HISTORY_LIMITS.older_turns.min}
            max={HISTORY_LIMITS.older_turns.max}
            clampBehavior="strict"
            allowDecimal={false}
            allowNegative={false}
            value={numberValue(history.older_turns)}
            error={errors.older_turns}
            onChange={(value) => set("older_turns", toInteger(value))}
          />
        </div>
        <div data-ui-history-field="main_images">
          <NumberInput
            label={HISTORY_LIMITS.main_images.label}
            min={HISTORY_LIMITS.main_images.min}
            max={HISTORY_LIMITS.main_images.max}
            clampBehavior="strict"
            allowDecimal={false}
            allowNegative={false}
            value={numberValue(history.main_images)}
            error={errors.main_images}
            onChange={(value) => set("main_images", toInteger(value))}
          />
        </div>
        <div data-ui-history-field="older_images">
          <NumberInput
            label={HISTORY_LIMITS.older_images.label}
            min={HISTORY_LIMITS.older_images.min}
            max={HISTORY_LIMITS.older_images.max}
            clampBehavior="strict"
            allowDecimal={false}
            allowNegative={false}
            value={numberValue(history.older_images)}
            error={errors.older_images}
            onChange={(value) => set("older_images", toInteger(value))}
          />
        </div>
        <div data-ui-history-field="default_filter">
          <Select
            label="Default filter"
            placeholder="No filter override"
            clearable
            data={HISTORY_FILTERS}
            value={typeof history.default_filter === "string" ? history.default_filter : null}
            error={errors.default_filter}
            onChange={(value) => set("default_filter", value === null ? undefined : value)}
          />
        </div>
      </SimpleGrid>
    </Stack>
  );
}

export const page: SettingsPageDef = {
  id: "chat-config",
  title: "Chat Config",
  channels(ctx: SettingsPageContext): DraftChannel<unknown>[] {
    const themeStore = findRowStore(ctx.host, "theme", "active");
    if (!themeStore) {
      throw new Error("chat-config: theme/active row store is missing");
    }
    // Order is the save order: profile config first, then the conditional
    // `theme/active` write, so a partial failure names the earlier channel.
    return [
      createHistoryChannel(),
      createThemeChannel({ client: ctx.host.client, store: themeStore }),
    ];
  },
  render(ctx: SettingsPageContext, draft: DraftController): ReactElement {
    return (
      <Stack gap="xl" data-ui-page="chat-config">
        <HistorySection draft={draft} />
        <ThemeVariantsSection context={ctx} draft={draft} />
      </Stack>
    );
  },
};
