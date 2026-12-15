// Universe Regex tab (ui-collections-guided.md 6.7). The card rule set is part
// of the card draft, not the profile Regex page: this editor shares the target
// sides, ids, and validation (`regex-rules.ts`) but writes only the card value.

import type { ReactElement } from "react";
import {
  ActionIcon,
  Alert,
  Badge,
  Checkbox,
  Group,
  Stack,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from "@tabler/icons-react";
import type { RegexRule, RegexRuleSet, RegexTarget } from "../../../../api/entities";
import type { DraftController } from "../../../../editor/draft-controller";
import { ChangeMarker, useFieldChanged } from "../../../shared/change-marker";
import { useGuidedMark } from "../../../../guided/origin";
import {
  blankRule,
  FROM_TARGETS,
  REGEX_FLAGS,
  TO_TARGETS,
  validateRegexRules,
  type RegexSide,
  type RegexTargetOption,
} from "../regex-rules";
import { moveItem, removeItem } from "../payload";

/** Everything the card regex tab binds. */
export interface RegexSectionProps {
  value: RegexRuleSet;
  onChange(next: RegexRuleSet): void;
  draft: DraftController;
  channelId: string;
  surfaceId: string;
  disabled?: boolean;
}

function sideRules(set: RegexRuleSet, side: RegexSide): RegexRule[] {
  return set[side] ?? [];
}

function writeSide(set: RegexRuleSet, side: RegexSide, rules: RegexRule[]): RegexRuleSet {
  return { ...set, [side]: rules };
}

function RuleCard({
  rule,
  side,
  index,
  count,
  targets,
  disabled,
  onChange,
  onRemove,
  onMove,
}: {
  rule: RegexRule;
  side: RegexSide;
  index: number;
  count: number;
  targets: RegexTargetOption[];
  disabled: boolean;
  onChange(patch: Partial<RegexRule>): void;
  onRemove(): void;
  onMove(delta: number): void;
}): ReactElement {
  const selected = new Set<RegexTarget>(rule.targets ?? []);
  const toggleTarget = (target: RegexTarget, checked: boolean): void => {
    const next = new Set(selected);
    if (checked) next.add(target);
    else next.delete(target);
    onChange({ targets: [...next] });
  };

  return (
    <details data-ui-regex-rule={rule.id ?? rule.name} style={{ minWidth: 0 }}>
      <summary style={{ display: "flex", alignItems: "center", gap: 6, cursor: "pointer" }}>
        <Checkbox
          size="xs"
          checked={rule.enabled !== false}
          disabled={disabled}
          aria-label="Rule enabled"
          onClick={(event) => event.stopPropagation()}
          onChange={(event) => onChange({ enabled: event.currentTarget.checked })}
        />
        <Text size="sm" style={{ flex: "1 1 auto", minWidth: 0 }} truncate>
          {rule.name?.trim() || rule.id || `rule ${index + 1}`}
        </Text>
        <Badge size="xs" variant="light">
          {side === "from_provider" ? "from provider" : "to provider"}
        </Badge>
        <ActionIcon
          aria-label="Move rule up"
          variant="subtle"
          size="sm"
          disabled={disabled || index === 0}
          onClick={(event) => {
            event.preventDefault();
            onMove(-1);
          }}
        >
          <IconArrowUp size={14} aria-hidden />
        </ActionIcon>
        <ActionIcon
          aria-label="Move rule down"
          variant="subtle"
          size="sm"
          disabled={disabled || index >= count - 1}
          onClick={(event) => {
            event.preventDefault();
            onMove(1);
          }}
        >
          <IconArrowDown size={14} aria-hidden />
        </ActionIcon>
        <ActionIcon
          aria-label="Delete rule"
          variant="subtle"
          color="red"
          size="sm"
          disabled={disabled}
          onClick={(event) => {
            event.preventDefault();
            onRemove();
          }}
        >
          <IconTrash size={14} aria-hidden />
        </ActionIcon>
      </summary>

      <Stack gap="xs" mt="xs">
        <Group gap="xs" grow>
          <TextInput
            size="xs"
            label="name"
            value={rule.name ?? ""}
            disabled={disabled}
            onChange={(event) => onChange({ name: event.currentTarget.value })}
          />
          <TextInput
            size="xs"
            label="note"
            value={rule.note ?? ""}
            disabled={disabled}
            onChange={(event) => onChange({ note: event.currentTarget.value })}
          />
        </Group>
        <Textarea
          size="xs"
          label="find"
          autosize
          minRows={1}
          value={rule.find ?? ""}
          disabled={disabled}
          onChange={(event) => onChange({ find: event.currentTarget.value })}
        />
        <Textarea
          size="xs"
          label="replace"
          autosize
          minRows={1}
          value={rule.replace ?? ""}
          disabled={disabled}
          onChange={(event) => onChange({ replace: event.currentTarget.value })}
        />
        <Group gap="xs" grow>
          <TextInput
            size="xs"
            label="flags"
            value={rule.flags ?? ""}
            disabled={disabled}
            onChange={(event) => onChange({ flags: event.currentTarget.value })}
          />
          <TextInput
            size="xs"
            label="command"
            value={rule.command ?? ""}
            disabled={disabled}
            onChange={(event) => onChange({ command: event.currentTarget.value })}
          />
        </Group>
        <Group gap="md" wrap="wrap">
          {targets.map((target) => (
            <Checkbox
              key={target.key}
              size="xs"
              label={`${target.label} - ${target.meta}`}
              checked={selected.has(target.key)}
              disabled={disabled}
              onChange={(event) => toggleTarget(target.key, event.currentTarget.checked)}
            />
          ))}
        </Group>
        {side === "from_provider" ? (
          <Group gap="xs" grow>
            <TextInput
              size="xs"
              label="boundary begin"
              value={rule.boundary_begin ?? ""}
              disabled={disabled}
              onChange={(event) => onChange({ boundary_begin: event.currentTarget.value })}
            />
            <TextInput
              size="xs"
              label="boundary end"
              value={rule.boundary_end ?? ""}
              disabled={disabled}
              onChange={(event) => onChange({ boundary_end: event.currentTarget.value })}
            />
          </Group>
        ) : (
          <Stack gap={4}>
            <Group gap="md" wrap="wrap">
              <Checkbox
                size="xs"
                label="instruction"
                checked={rule.instruction === true}
                disabled={disabled}
                onChange={(event) => onChange({ instruction: event.currentTarget.checked })}
              />
              <Checkbox
                size="xs"
                label="lore"
                checked={rule.lore === true}
                disabled={disabled}
                onChange={(event) => onChange({ lore: event.currentTarget.checked })}
              />
              <Checkbox
                size="xs"
                label="scenario"
                checked={rule.scenario === true}
                disabled={disabled}
                onChange={(event) => onChange({ scenario: event.currentTarget.checked })}
              />
              <Checkbox
                size="xs"
                label="history"
                checked={rule.history === true}
                disabled={disabled}
                onChange={(event) => onChange({ history: event.currentTarget.checked })}
              />
            </Group>
            <TextInput
              size="xs"
              label="older than"
              inputMode="numeric"
              placeholder="-1"
              value={rule.older_than === undefined ? "" : String(rule.older_than)}
              disabled={disabled}
              onChange={(event) => {
                const raw = event.currentTarget.value.trim();
                if (raw === "") {
                  onChange({ older_than: undefined });
                  return;
                }
                const parsed = Number(raw);
                if (Number.isFinite(parsed)) onChange({ older_than: parsed });
              }}
            />
          </Stack>
        )}
        <Group gap="md" wrap="wrap">
          <Checkbox
            size="xs"
            label="capture once"
            checked={rule.capture_once === true}
            disabled={disabled}
            onChange={(event) => onChange({ capture_once: event.currentTarget.checked })}
          />
        </Group>
        <Group gap={4} wrap="wrap">
          {REGEX_FLAGS.map((flag) => (
            <Badge key={flag.key} size="xs" variant="outline">
              {flag.label}
            </Badge>
          ))}
        </Group>
      </Stack>
    </details>
  );
}

/** Card-owned regex rules in two ordered sections. */
export function RegexSection({
  value,
  onChange,
  draft,
  channelId,
  surfaceId,
  disabled = false,
}: RegexSectionProps): ReactElement {
  const changed = useFieldChanged(draft, channelId, "regex");
  const guided = useGuidedMark(surfaceId, `${channelId}.regex`);
  const error = validateRegexRules(value);

  const sides: { side: RegexSide; label: string; targets: RegexTargetOption[] }[] = [
    { side: "from_provider", label: "From provider", targets: FROM_TARGETS },
    { side: "to_provider", label: "To provider", targets: TO_TARGETS },
  ];

  return (
    <Stack gap="sm">
      <Group gap="xs" wrap="nowrap">
        <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
          Regex rules
        </Text>
        <ChangeMarker changed={changed} guided={guided} />
      </Group>
      <Text size="xs" c="dimmed">
        Rules run in order per section. The from-provider section rewrites generated
        messages before they are saved; the to-provider section patches requests and is
        never stored. Card rules are saved with the universe.
      </Text>
      {error !== "" ? (
        <Alert color="red" variant="light" title="Regex validation" data-ui-regex-error>
          {error}
        </Alert>
      ) : null}
      {sides.map(({ side, label, targets }) => {
        const rules = sideRules(value, side);
        const ids = rules.map((rule) => rule.id).filter((id): id is string => !!id);
        return (
          <Stack gap="xs" key={side} data-ui-regex-side={side}>
            <Group gap="xs">
              <Text size="xs" fw={600} style={{ flex: "1 1 auto" }}>
                {label}
              </Text>
              <Badge size="xs" variant="light">
                {rules.length}
              </Badge>
              <ActionIcon
                aria-label={`Add ${label} rule`}
                variant="subtle"
                size="sm"
                disabled={disabled}
                onClick={() =>
                  onChange(
                    writeSide(value, side, [...rules, blankRule(side, ids)]),
                  )
                }
              >
                <IconPlus size={14} aria-hidden />
              </ActionIcon>
            </Group>
            {rules.length === 0 ? (
              <Text size="xs" c="dimmed">
                No rules.
              </Text>
            ) : (
              rules.map((rule, index) => (
                <RuleCard
                  key={rule.id ?? `${side}-${index}`}
                  rule={rule}
                  side={side}
                  index={index}
                  count={rules.length}
                  targets={targets}
                  disabled={disabled}
                  onChange={(patch) => {
                    const next = [...rules];
                    next[index] = { ...next[index], ...patch };
                    onChange(writeSide(value, side, next));
                  }}
                  onRemove={() => onChange(writeSide(value, side, removeItem(rules, index)))}
                  onMove={(delta) =>
                    onChange(writeSide(value, side, moveItem(rules, index, delta)))
                  }
                />
              ))
            )}
          </Stack>
        );
      })}
    </Stack>
  );
}
