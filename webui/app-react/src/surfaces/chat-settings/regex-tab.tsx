// Regex tab (ui-remaining-surfaces.md 13 P5.5 contract row 14, D-5a-8). The
// effective rule list for this chat, per side and per source, with one toggle per
// rule. Every toggle is `draft.setValue` on the Regex channel, so the tab issues
// no request and the shell's one Save writes `{regex_disabled: [...]}` (D-166).
//
// Rule editing has no surface here: ids, bodies, and flags belong to Settings -
// Regex (profile) or the universe editor (card). A rule without an id cannot be
// toggled, because an id is the only key the disable list has; the row keeps the
// "save the rule to assign an id" badge instead of a checkbox that would write a
// guess.

import { useMemo } from "react";
import type { ReactElement } from "react";
import { Badge, Checkbox, Code, Group, Stack, Text } from "@mantine/core";
import { ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import type { ChatTabProps } from "./chat-tab-map";
import {
  useChatSettingsCard,
  useChatSettingsProfile,
  useChatSettingsSession,
} from "./chat-settings-queries";
import {
  REGEX_CHANNEL,
  REGEX_SIDES,
  profileRegexSet,
  regexRows,
  regexSetFrom,
  ruleEnabled,
  toggleRule,
} from "./channels/regex";
import type { RegexRow, RegexValue } from "./channels/regex";

interface RuleRowProps {
  row: RegexRow;
  index: number;
  disabled: readonly string[];
  onToggle(id: string, enabled: boolean): void;
}

/** One rule: source and side stay visible after the two layers are merged. */
function RuleRow({ row, index, disabled, onToggle }: RuleRowProps): ReactElement {
  const { rule, side, source } = row;
  const id = rule.id;
  const assigned = typeof id === "string" && id !== "";
  const enabled = ruleEnabled(disabled, assigned ? id : undefined);
  const name = rule.name !== undefined && rule.name !== "" ? rule.name : "(unnamed)";

  return (
    <Group
      gap="xs"
      wrap="nowrap"
      data-ui-regex-rule={`${side}:${source}:${assigned ? id : "none"}:${index}`}
    >
      <Checkbox
        size="xs"
        checked={enabled}
        disabled={!assigned}
        aria-label={`Enable ${name} for this chat`}
        onChange={(event) => {
          if (assigned) onToggle(id, event.currentTarget.checked);
        }}
        data-ui-regex-toggle={assigned ? id : "none"}
      />
      <Code>{assigned ? id : "no id"}</Code>
      <Text size="sm" fw={600}>
        {name}
      </Text>
      <Text size="xs" c="dimmed" truncate style={{ flex: 1 }}>
        {rule.note ?? ""}
      </Text>
      <Badge size="xs" variant="light">
        {source}
      </Badge>
      {assigned ? null : (
        <Badge size="xs" variant="light" color="red">
          save the rule to assign an id
        </Badge>
      )}
    </Group>
  );
}

export function RegexTab({ chatId, draft }: ChatTabProps): ReactElement | null {
  const value = draft.values[REGEX_CHANNEL] as RegexValue | undefined;
  const session = useChatSettingsSession(chatId);
  const card = useChatSettingsCard(session.data?.universe);
  const profile = useChatSettingsProfile();

  const rows = useMemo(
    () => regexRows(regexSetFrom(card.data?.regex), profileRegexSet(profile.data)),
    [card.data, profile.data],
  );
  const loading = card.isLoading || profile.isLoading;

  if (value === undefined) return null;

  const write = (next: RegexValue): void => {
    if (next !== value) draft.setValue(REGEX_CHANNEL, "", next);
  };

  return (
    <Stack gap="md" data-ui-chat-tab="regex">
      <Text size="xs" c="dimmed">
        Toggle a rule for this chat only. Rules are edited in Settings - Regex (profile) or the
        universe editor (card); disabling here never changes the stored rule.
      </Text>
      {profile.isError ? (
        <ErrorBlock
          title="Profile rules could not be loaded"
          message="The profile request failed. Card rules below are still the effective ones."
          retry={() => void profile.refetch()}
        />
      ) : null}
      {loading && rows.length === 0 ? (
        <SkeletonBlock variant="rows" label="Loading regex rules" />
      ) : (
        REGEX_SIDES.map((side) => {
          const sideRows = rows.filter((row) => row.side === side.id);
          const active = sideRows.filter((row) => ruleEnabled(value.disabled, row.rule.id)).length;
          return (
            <Stack key={side.id} gap="xs" data-ui-regex-side={side.id}>
              <Group gap="xs" wrap="nowrap">
                <Code>{side.id}</Code>
                <Badge size="xs" variant="light" color={side.destructive ? "red" : "gray"}>
                  {side.effect}
                </Badge>
                <Text size="xs" c="dimmed">
                  {`${active} active rule(s)`}
                </Text>
              </Group>
              {sideRows.length === 0 ? (
                <Text size="xs" c="dimmed">
                  {side.id === "from_provider" ? "No response rules." : "No request rules."}
                </Text>
              ) : (
                sideRows.map((row, index) => (
                  <RuleRow
                    key={`${side.id}:${row.source}:${row.rule.id ?? "none"}:${index}`}
                    row={row}
                    index={index}
                    disabled={value.disabled}
                    onToggle={(id, next) => write(toggleRule(value, id, next))}
                  />
                ))
              )}
            </Stack>
          );
        })
      )}
    </Stack>
  );
}
