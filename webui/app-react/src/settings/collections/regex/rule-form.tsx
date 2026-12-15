// The regex rule fields (ui-collections-guided.md 6.4). Section-scoped: the
// from-provider form has boundaries, find, flags, replace, command, targets, and
// capture_once; the to-provider form has find, flags, replace, command, targets,
// capture_once, the four block groups, and older_than (enabled only with
// history). Field errors arrive already keyed by `rule.<field>`.

import type { ReactElement } from "react";
import {
  Checkbox,
  Group,
  MultiSelect,
  NumberInput,
  Stack,
  Text,
  TextInput,
  Textarea,
} from "@mantine/core";
import type { RegexTarget } from "../../../api/entities";
import type { DraftController } from "../../../editor/draft-controller";
import {
  REGEX_BLOCK_GROUPS,
  REGEX_FLAGS,
  targetOptionsFor,
} from "./rules";
import type { RegexRuleValue } from "./rules";

/** The step the older_than control offers; `-1` is the default window. */
const OLDER_THAN_MIN = -1;

/** Props of the section-scoped rule fields and the errors keyed `rule.<field>`. */
export interface RegexRuleFormProps {
  draft: DraftController;
  channelId: string;
  value: RegexRuleValue;
  errors: Record<string, string>;
}

function flagsValue(rule: RegexRuleValue["rule"]): string[] {
  return Array.from(rule.flags ?? "");
}

/** The section's own fields: boundaries or block groups, then the shared ones. */
export function RegexRuleForm({
  draft,
  channelId,
  value,
  errors,
}: RegexRuleFormProps): ReactElement {
  const { side, rule } = value;
  const set = (field: string, next: unknown): void => draft.setValue(channelId, `rule.${field}`, next);
  const targets = targetOptionsFor(side).map((option) => ({
    value: option.key,
    label: `${option.label} - ${option.meta}`,
  }));

  return (
    <Stack gap="sm" data-ui-rx-form={side}>
      <TextInput
        label="Name"
        placeholder="rule name"
        data-ui-rx-field="name"
        value={rule.name ?? ""}
        error={errors["rule.name"]}
        onChange={(event) => set("name", event.currentTarget.value)}
      />
      <TextInput
        label="Note"
        placeholder="note (metadata only)"
        data-ui-rx-field="note"
        value={rule.note ?? ""}
        error={errors["rule.note"]}
        onChange={(event) => set("note", event.currentTarget.value)}
      />
      {side === "from_provider" ? (
        <Group grow align="flex-start" gap="sm">
          <TextInput
            label="Boundary begin"
            placeholder="<image[^>]*>"
            data-ui-rx-field="boundary_begin"
            value={rule.boundary_begin ?? ""}
            error={errors["rule.boundaries"]}
            onChange={(event) => set("boundary_begin", event.currentTarget.value)}
          />
          <TextInput
            label="Boundary end"
            placeholder="</image>"
            data-ui-rx-field="boundary_end"
            value={rule.boundary_end ?? ""}
            onChange={(event) => set("boundary_end", event.currentTarget.value)}
          />
        </Group>
      ) : null}
      <Textarea
        label="Find"
        placeholder="pattern"
        data-ui-rx-field="find"
        autosize
        minRows={1}
        value={rule.find}
        error={errors["rule.find"]}
        onChange={(event) => set("find", event.currentTarget.value)}
      />
      <MultiSelect
        label="Flags"
        data-ui-rx-field="flags"
        data={REGEX_FLAGS.map((flag) => ({ value: flag.key, label: `${flag.label} (${flag.meta})` }))}
        value={flagsValue(rule)}
        clearable
        searchable={false}
        onChange={(next) => set("flags", next.join(""))}
      />
      <Textarea
        label="Replace"
        placeholder="replacement; $1 is the first capture"
        data-ui-rx-field="replace"
        autosize
        minRows={1}
        value={rule.replace ?? ""}
        onChange={(event) => set("replace", event.currentTarget.value)}
      />
      <TextInput
        label="Command"
        placeholder="image raw $1"
        data-ui-rx-field="command"
        value={rule.command ?? ""}
        onChange={(event) => set("command", event.currentTarget.value)}
      />
      <MultiSelect
        label="Targets"
        data-ui-rx-field="targets"
        data={targets}
        value={rule.targets ?? []}
        clearable
        searchable={false}
        error={errors["rule.targets"]}
        onChange={(next) => set("targets", next as RegexTarget[])}
      />
      <Checkbox
        label="Capture once"
        data-ui-rx-field="capture_once"
        checked={rule.capture_once === true}
        onChange={(event) => set("capture_once", event.currentTarget.checked)}
      />
      {side === "from_provider" ? (
        <Text size="xs" c="dimmed">
          No boundary checks the whole reply at finish. With a boundary, the rule scans while
          streaming.
        </Text>
      ) : (
        <Stack gap="xs">
          <Text size="xs" fw={500}>
            Block groups
          </Text>
          <Group gap="md">
            {REGEX_BLOCK_GROUPS.map((group) => (
              <Checkbox
                key={group.key}
                label={group.label}
                data-ui-rx-group={group.key}
                checked={rule[group.key as keyof typeof rule] === true}
                onChange={(event) => {
                  const checked = event.currentTarget.checked;
                  set(group.key, checked);
                  // The Lit editor clears the window when history is dropped.
                  if (group.key === "history" && !checked && (rule.older_than ?? -1) !== -1) {
                    set("older_than", -1);
                  }
                }}
              />
            ))}
          </Group>
          {errors["rule.groups"] === undefined ? null : (
            <Text size="xs" c="red" role="alert" data-ui-rx-group-error>
              {errors["rule.groups"]}
            </Text>
          )}
          <NumberInput
            label="Older than"
            data-ui-rx-field="older_than"
            min={OLDER_THAN_MIN}
            allowDecimal={false}
            allowNegative
            clampBehavior="blur"
            value={rule.older_than ?? -1}
            disabled={rule.history !== true}
            error={errors["rule.older_than"]}
            onChange={(next) => {
              if (typeof next === "number") set("older_than", next);
            }}
          />
          <Text size="xs" c="dimmed">
            -1 = last reply + all history; 0 = everything except the last reply; x = older than
            turn x.
          </Text>
        </Stack>
      )}
    </Stack>
  );
}
