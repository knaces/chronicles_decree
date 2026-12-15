// History tab (ui-remaining-surfaces.md 13 P5.5 contract row 13, D-5a-6). The
// chat's history pull overrides over the profile layer: five bounded fields,
// each with the inherited value named and an explicit reset. Every edit is a
// `draft.setValue` on the History channel, so the tab issues no request and the
// footer's one Save writes `{history: {...values, clear}}` and refreshes turns
// and images.
//
// The bounds are the server's (`history_settings.go`): the input carries the same
// min/max and the channel's `validate` rejects an out-of-range value before it
// can be sent. `default_filter` has no blank value, so returning to the inherited
// filter is a reset (`clear`), never an empty string.

import type { ReactElement } from "react";
import { useMemo } from "react";
import { Button, Group, NumberInput, Select, SimpleGrid, Stack, Text, Title } from "@mantine/core";
import type { ChatTabProps } from "./chat-tab-map";
import { useChatSettingsSession } from "./chat-settings-queries";
import {
  HISTORY_CHANNEL,
  HISTORY_FIELDS,
  HISTORY_KEYS,
  HISTORY_SECTIONS,
  historyInherited,
} from "./channels/history";
import type { HistoryField } from "./channels/history";
import {
  isOverridden,
  resetAllOverrides,
  resetOverride,
  setOverride,
} from "./channels/sparse";
import type { SparseValue } from "./channels/sparse";
import { SparseField } from "./sparse-field";

function inheritedText(field: HistoryField, inherited: Record<string, unknown>): string {
  const raw = inherited[field.key];
  if (typeof raw === "number") return String(raw);
  if (typeof raw === "string" && raw !== "") return raw;
  return "none";
}

interface FieldRowProps {
  field: HistoryField;
  value: SparseValue;
  inherited: Record<string, unknown>;
  error?: string;
  onChange(next: SparseValue): void;
}

/** One field: the control over the draft, plus its inherited hint and reset. */
function FieldRow({ field, value, inherited, error, onChange }: FieldRowProps): ReactElement {
  const current = value.values[field.key];
  const overridden = isOverridden(value, field.key);
  const fallback = inheritedText(field, inherited);
  const reset = (): void => onChange(resetOverride(value, field.key));
  const set = (next: unknown): void => onChange(setOverride(value, field.key, next));

  return (
    <SparseField
      fieldKey={field.key}
      inherited={fallback}
      overridden={overridden}
      onReset={reset}
    >
      {field.control === "select" ? (
        <Select
          label={field.label}
          description={field.help}
          size="sm"
          data={[
            { value: "inherit", label: `inherit — ${fallback}` },
            ...(field.options ?? []).map((option) => ({
              value: option.value,
              label: option.label,
            })),
          ]}
          value={overridden ? String(current ?? "inherit") : "inherit"}
          allowDeselect={false}
          error={error}
          onChange={(next) => {
            if (next === null) return;
            if (next === "inherit") reset();
            else set(next);
          }}
        />
      ) : (
        <NumberInput
          label={field.label}
          description={field.help}
          size="sm"
          min={field.min}
          max={field.max}
          step={field.step}
          allowDecimal={false}
          allowNegative={false}
          clampBehavior="blur"
          placeholder={fallback}
          value={typeof current === "number" ? current : ""}
          error={error}
          onChange={(next) => {
            if (typeof next === "number" && Number.isFinite(next)) set(next);
            else reset();
          }}
        />
      )}
    </SparseField>
  );
}

export function HistoryTab({ chatId, draft }: ChatTabProps): ReactElement | null {
  const value = draft.values[HISTORY_CHANNEL] as SparseValue | undefined;
  const session = useChatSettingsSession(chatId);
  const inherited = useMemo(() => historyInherited(session.data), [session.data]);

  if (value === undefined) return null;

  const errors = draft.fieldErrors[HISTORY_CHANNEL] ?? {};
  const write = (next: SparseValue): void => {
    if (next !== value) draft.setValue(HISTORY_CHANNEL, "", next);
  };
  const overridden = Object.keys(value.values).length > 0;

  return (
    <Stack gap="md" data-ui-chat-tab="history">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Text size="xs" c="dimmed">
          Chat overrides are layered over the profile pull settings in Settings - History.
        </Text>
        <Button
          size="compact-sm"
          variant="subtle"
          disabled={!overridden}
          title="Return every history override to the profile value"
          onClick={() => write(resetAllOverrides(HISTORY_KEYS))}
          data-ui-chat-reset-all="true"
        >
          Reset all
        </Button>
      </Group>
      {HISTORY_SECTIONS.map((section) => (
        <Stack key={section.id} gap="xs" data-ui-history-section={section.id}>
          <Title order={5}>{section.title}</Title>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            {HISTORY_FIELDS.filter((field) => field.section === section.id).map((field) => (
              <FieldRow
                key={field.key}
                field={field}
                value={value}
                inherited={inherited}
                error={errors[field.key]}
                onChange={write}
              />
            ))}
          </SimpleGrid>
        </Stack>
      ))}
    </Stack>
  );
}
