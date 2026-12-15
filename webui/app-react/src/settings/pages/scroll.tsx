// Scroll & context (ui-editor-shell.md 9.2.5, D-170 5.1). The profile-wide
// lore budget and turn grouping, as one leaf-scoped draft (`scroll.*`); the
// per-connection budget, rebuild cadence, and cache lifecycle stay on the
// connection rows and are linked, not duplicated here.
//
// Keys are `defaults.Scroll` JSON tags (`server/src/defaults/types.go`):
// `scroll.lore.{tokens,percent,transient_percent,append_tokens,append_percent,
// allow_overage}` and `scroll.{turn_grouping,party_turn_grouping}`. Grouping
// accepts `full_round`/`party_rows` (`scroll.GroupFullRound`/`GroupPartyRows`);
// `allow_overage` is a boolean rendered as the two-option choice.
//
// Reset is a command, not a draft: the two `OverrideField`s post the `scroll`
// seed unit (`seed_routes.go` `ReimportFields`, leaves `lore` and the two
// grouping keys) and then reload the channel, so the editor shows server truth.

import type { ReactElement } from "react";
import { Anchor, NumberInput, Select, SimpleGrid, Stack, Text } from "@mantine/core";
import { requestNavigation } from "../../editor/leave-guard";
import type { DraftChannel, DraftController } from "../../editor/draft-controller";
import { settingsPath } from "../../host/url";
import { ErrorBlock } from "../../panels/state-blocks";
import { createConfigChannel, readConfigPath } from "../channels/profile-config";
import {
  ALLOW_OVERAGE_OPTIONS,
  SCROLL_TURN_GROUPING_OPTIONS,
  allowOverageChoice,
  allowOverageValue,
  isScrollTurnGrouping,
} from "../options";
import { OverrideField, useProfileSeeds } from "../page-kit";
import type { ProfileSeedsPayload, SettingsPageContext, SettingsPageDef } from "../page-kit";
import { registeredCollectionTabs } from "../collections/registry";
import { registeredSettingsTabs } from "../page-registry";

/** The eight profile leaves this page owns (A-18). */
export const SCROLL_PATHS = [
  "scroll.lore.tokens",
  "scroll.lore.percent",
  "scroll.lore.transient_percent",
  "scroll.lore.append_tokens",
  "scroll.lore.append_percent",
  "scroll.lore.allow_overage",
  "scroll.turn_grouping",
  "scroll.party_turn_grouping",
] as const;

const SCROLL_SEED_UNIT = "scroll";

function numberValue(value: unknown): number | string {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

function choiceValue(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function isWholeNumber(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    (max === Number.POSITIVE_INFINITY || value <= max)
  );
}

function validateScroll(next: Record<string, unknown>): Record<string, string> | null {
  const errors: Record<string, string> = {};
  const lore = isRecord(next.lore) ? next.lore : {};
  const read = (path: string): unknown => readConfigPath(lore, path);
  const bounds: Array<[string, string, number, number]> = [
    ["tokens", "The lore token ceiling", 0, Number.POSITIVE_INFINITY],
    ["percent", "The lore percent of the budget", 0, 80],
    ["transient_percent", "The transient share", 0, 100],
    ["append_tokens", "The append token cap", 0, Number.POSITIVE_INFINITY],
    ["append_percent", "The append share", 0, 100],
  ];
  for (const [field, label, min, max] of bounds) {
    const value = read(field);
    if (value === undefined) continue;
    if (!isWholeNumber(value, min, max)) {
      errors[`lore.${field}`] =
        max === Number.POSITIVE_INFINITY
          ? `${label} must be a whole number of at least ${min}.`
          : `${label} must be a whole number between ${min} and ${max}.`;
    }
  }
  for (const field of ["turn_grouping", "party_turn_grouping"]) {
    const value = next[field];
    if (value !== undefined && !isScrollTurnGrouping(value)) {
      errors[field] = "Choose full round or party rows.";
    }
  }
  const overage = read("allow_overage");
  if (overage !== undefined && typeof overage !== "boolean") {
    errors["lore.allow_overage"] = "Choose trim to ceiling or keep entries.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The `scroll` seed unit's shipped origin, read from `/profile/seeds`. */
function seedSource(payload: ProfileSeedsPayload | undefined, id: string): string | null {
  if (!payload || !Array.isArray(payload.seeds)) return null;
  for (const entry of payload.seeds) {
    if (!isRecord(entry) || entry.id !== id) continue;
    return typeof entry.source === "string" && entry.source !== "" ? entry.source : null;
  }
  return null;
}

interface NumberFieldProps {
  draft: DraftController;
  path: string;
  label: string;
  description: string;
  min: number;
  max?: number;
}

function NumberField({
  draft,
  path,
  label,
  description,
  min,
  max,
}: NumberFieldProps): ReactElement {
  const value = readConfigPath(draft.values.scroll, path);
  const errors = draft.fieldErrors.scroll ?? {};
  return (
    <div data-ui-scroll-field={path}>
      <NumberInput
        label={label}
        description={description}
        min={min}
        max={max}
        allowDecimal={false}
        allowNegative={false}
        clampBehavior="strict"
        value={numberValue(value)}
        error={errors[path]}
        onChange={(next) => {
          if (typeof next === "number") draft.setValue("scroll", path, next);
        }}
      />
    </div>
  );
}

interface GroupingSelectProps {
  draft: DraftController;
  field: "turn_grouping" | "party_turn_grouping";
  label: string;
  description: string;
}

function GroupingSelect({ draft, field, label, description }: GroupingSelectProps): ReactElement {
  const errors = draft.fieldErrors.scroll ?? {};
  return (
    <div data-ui-scroll-field={field}>
      <Select
        label={label}
        description={description}
        data={[...SCROLL_TURN_GROUPING_OPTIONS]}
        value={choiceValue(readConfigPath(draft.values.scroll, field))}
        allowDeselect={false}
        error={errors[field]}
        onChange={(value) => {
          if (value !== null) draft.setValue("scroll", field, value);
        }}
      />
    </div>
  );
}

function ShippedSource(): ReactElement {
  const seeds = useProfileSeeds();
  const source = seedSource(seeds.data, SCROLL_SEED_UNIT);
  let text: string;
  if (seeds.isError) {
    text = "Shipped default source unavailable.";
  } else if (seeds.data === undefined) {
    text = "Shipped default source loading...";
  } else if (source === null) {
    text = "The shipped scroll catalog recorded no source for this profile.";
  } else {
    text = `Shipped defaults: ${source}`;
  }
  return (
    <Text size="xs" c={seeds.isError ? "red" : "dimmed"} data-ui-shipped-source>
      {text}
    </Text>
  );
}

/**
 * A cross-page link. Navigation runs the leave guard first, exactly like the
 * settings nav, then assigns the real path (the nav's compact Select has the
 * same fallback in `surface-nav.tsx`); this module imports no router.
 */
function ConnectionsLink({ uiId }: { uiId: string }): ReactElement | null {
  // Two registries answer "does /settings/<tab> exist": page modules and the
  // collection-host surfaces, which own the Connections tab.
  if (
    !registeredSettingsTabs().includes("connections") &&
    !registeredCollectionTabs().includes("connections")
  ) {
    return null;
  }
  const href = settingsPath(uiId, "connections");
  return (
    <Text size="xs" c="dimmed" data-ui-connections-link>
      Budget, rebuild cadence, and cache lifecycle are per connection:{" "}
      <Anchor
        href={href}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return;
          }
          event.preventDefault();
          void requestNavigation(() => {
            window.location.assign(href);
          });
        }}
      >
        Connections
      </Anchor>
    </Text>
  );
}

export const page: SettingsPageDef = {
  id: "scroll",
  title: "Scroll & context",
  channels: (): DraftChannel<unknown>[] => [
    createConfigChannel({ id: "scroll", paths: SCROLL_PATHS, validate: validateScroll }),
  ],
  render(ctx: SettingsPageContext, draft: DraftController): ReactElement {
    const loadError = draft.loadError;
    if (loadError !== null) {
      return (
        <ErrorBlock
          title="Scroll settings unavailable"
          message={loadError.message}
          retry={() => {
            void draft.reload(loadError.channelId);
          }}
        />
      );
    }
    const reload = (): void => {
      void draft.reload("scroll");
    };
    return (
      <Stack gap="xl" data-ui-page="scroll">
        <Stack gap="sm" data-ui-section="lore-budget">
          <OverrideField
            label={
              <div>
                <Text fw={600} size="sm">
                  Lore budget (profile-wide)
                </Text>
                <Text size="xs" c="dimmed">
                  Hard requirements are reserved first; lore is starved last and never silently
                  dropped.
                </Text>
              </div>
            }
            ids={[SCROLL_SEED_UNIT]}
            fields={{ scroll: ["lore"] }}
            onReset={reload}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <NumberField
              draft={draft}
              path="lore.tokens"
              label="Lore token ceiling"
              description="0 ignores the token side."
              min={0}
            />
            <NumberField
              draft={draft}
              path="lore.percent"
              label="Lore percent of the context window"
              description="0 ignores the percent side."
              min={0}
              max={80}
            />
            <NumberField
              draft={draft}
              path="lore.transient_percent"
              label="Transient share (%)"
              description="Soft split of the lore allocation."
              min={0}
              max={100}
            />
            <NumberField
              draft={draft}
              path="lore.append_tokens"
              label="Append token cap"
              description="0 ignores the token side."
              min={0}
            />
            <NumberField
              draft={draft}
              path="lore.append_percent"
              label="Append share of the ceiling (%)"
              description="Living appends between rebuilds."
              min={0}
              max={100}
            />
            <div data-ui-scroll-field="lore.allow_overage">
              <Select
                label="Allow overage"
                description="Keep regular matched lore past the allocation and charge it to the available tokens, or trim it."
                data={[...ALLOW_OVERAGE_OPTIONS]}
                value={allowOverageChoice(
                  readConfigPath(draft.values.scroll, "lore.allow_overage"),
                )}
                allowDeselect={false}
                error={(draft.fieldErrors.scroll ?? {})["lore.allow_overage"]}
                onChange={(value) => {
                  if (value !== null) {
                    draft.setValue("scroll", "lore.allow_overage", allowOverageValue(value));
                  }
                }}
              />
            </div>
          </SimpleGrid>
          <Text size="xs" c="dimmed">
            ignore_budget entries are hard inserts and are always kept.
          </Text>
        </Stack>

        <Stack gap="sm" data-ui-section="turn-grouping">
          <OverrideField
            label={
              <div>
                <Text fw={600} size="sm">
                  Grouping (profile-wide)
                </Text>
                <Text size="xs" c="dimmed">
                  How chat rows collapse into logical turns before the budget is applied.
                </Text>
              </div>
            }
            ids={[SCROLL_SEED_UNIT]}
            fields={{ scroll: ["turn_grouping", "party_turn_grouping"] }}
            onReset={reload}
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <GroupingSelect
              draft={draft}
              field="turn_grouping"
              label="Turn grouping"
              description="Full round groups one user prompt with all its replies; party rows group consecutive rows."
            />
            <GroupingSelect
              draft={draft}
              field="party_turn_grouping"
              label="Party turn grouping"
              description="Logical grouping used for party payloads."
            />
          </SimpleGrid>
        </Stack>

        <ShippedSource />
        <ConnectionsLink uiId={ctx.uiId} />
      </Stack>
    );
  },
};
