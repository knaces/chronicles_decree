// Images tab (ui-remaining-surfaces.md 13 P5.5 contract row 12, D-5a-6). The
// chat's image overrides over the profile, universe, and image-target layers:
// sixteen fields in Connections / Prompt generation / Image model variables /
// Network, each showing the inherited value and an explicit reset. A blank field
// is never an override (C-8): clearing the text returns to the inherited value
// and names the key in `clear`.
//
// Connection pickers are filtered by target (`image` vs `image_text`) from the
// one `/connections` list; the "inherit" entry is the reset, and a stored `0` is
// the field-specific "none" the server applies. `image_focus_instructions` has no
// control (a per-chat value would replace the whole focus map).
//
// Every edit is a `draft.setValue` on the Images channel: no request leaves this
// tab, and the footer's one Save writes `{image: {...values, clear}}`.

import type { ReactElement } from "react";
import { useMemo } from "react";
import {
  Button,
  Group,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
  Title,
} from "@mantine/core";
import { useConnections } from "../../settings/page-kit";
import type { ConnectionRow } from "../../settings/page-kit";
import type { ChatTabProps } from "./chat-tab-map";
import { useChatSettingsSession } from "./chat-settings-queries";
import {
  IMAGES_CHANNEL,
  IMAGE_FIELDS,
  IMAGE_KEYS,
  IMAGE_SECTIONS,
  connectionsForTarget,
  imagesInherited,
} from "./channels/images";
import type { ImageField } from "./channels/images";
import {
  isOverridden,
  resetAllOverrides,
  resetOverride,
  setOverride,
} from "./channels/sparse";
import type { SparseValue } from "./channels/sparse";
import { SparseField } from "./sparse-field";

function connectionName(rows: readonly ConnectionRow[], id: number): string {
  return rows.find((row) => row.id === id)?.name ?? `#${id}`;
}

/** What the field falls back to, formatted for the hint and the placeholders. */
function inheritedText(
  field: ImageField,
  inherited: Record<string, unknown>,
  rows: readonly ConnectionRow[],
): string {
  const raw = inherited[field.key];
  if (field.control === "connection") {
    const id = typeof raw === "number" && Number.isFinite(raw) ? raw : 0;
    if (id <= 0) return field.zeroLabel ?? "none";
    return connectionName(rows, id);
  }
  if (typeof raw === "boolean") return raw ? "on" : "off";
  if (typeof raw === "number") return String(raw);
  if (typeof raw === "string") return raw.trim() === "" ? "none" : raw;
  return "none";
}

interface FieldRowProps {
  field: ImageField;
  value: SparseValue;
  inherited: Record<string, unknown>;
  rows: readonly ConnectionRow[];
  error?: string;
  onChange(next: SparseValue): void;
}

/** One field: the control over the draft, plus its inherited hint and reset. */
function FieldRow({ field, value, inherited, rows, error, onChange }: FieldRowProps): ReactElement {
  const current = value.values[field.key];
  const overridden = isOverridden(value, field.key);
  const fallback = inheritedText(field, inherited, rows);
  const reset = (): void => onChange(resetOverride(value, field.key));
  const set = (next: unknown): void => onChange(setOverride(value, field.key, next));

  if (field.control === "connection") {
    const options = connectionsForTarget(rows, field.target ?? "image").map((row) => ({
      value: String(row.id),
      label: row.name,
    }));
    return (
      <SparseField
        fieldKey={field.key}
        inherited={fallback}
        overridden={overridden}
        onReset={reset}
      >
        <Select
          label={field.label}
          description={field.help}
          size="sm"
          data={[
            { value: "inherit", label: `inherit - ${fallback}` },
            { value: "0", label: field.zeroLabel ?? "none" },
            ...options,
          ]}
          value={overridden ? String(current ?? "inherit") : "inherit"}
          allowDeselect={false}
          searchable
          nothingFoundMessage="No matching connection"
          error={error}
          onChange={(next) => {
            if (next === null) return;
            if (next === "inherit") reset();
            else set(Number(next));
          }}
        />
      </SparseField>
    );
  }

  if (field.control === "select") {
    return (
      <SparseField
        fieldKey={field.key}
        inherited={fallback}
        overridden={overridden}
        onReset={reset}
      >
        <Select
          label={field.label}
          description={field.help}
          size="sm"
          data={[
            { value: "inherit", label: `inherit - ${fallback}` },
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
      </SparseField>
    );
  }

  if (field.control === "toggle") {
    return (
      <SparseField
        fieldKey={field.key}
        inherited={fallback}
        overridden={overridden}
        onReset={reset}
      >
        <Switch
          size="sm"
          label={field.label}
          description={field.help}
          checked={overridden ? current === true : inherited[field.key] === true}
          error={error}
          onChange={(event) => set(event.currentTarget.checked)}
        />
      </SparseField>
    );
  }

  if (field.control === "number") {
    const whole = field.whole === true;
    return (
      <SparseField
        fieldKey={field.key}
        inherited={fallback}
        overridden={overridden}
        onReset={reset}
      >
        <NumberInput
          label={field.label}
          description={field.help}
          size="sm"
          min={field.min}
          max={field.max}
          step={field.step}
          allowDecimal={!whole}
          allowNegative={false}
          decimalScale={whole ? 0 : 2}
          clampBehavior="blur"
          placeholder={fallback}
          value={typeof current === "number" ? current : ""}
          error={error}
          onChange={(next) => {
            if (typeof next === "number" && Number.isFinite(next)) set(next);
            else reset();
          }}
        />
      </SparseField>
    );
  }

  if (field.control === "textarea") {
    return (
      <SparseField
        fieldKey={field.key}
        inherited={fallback}
        overridden={overridden}
        hint={field.hint}
        onReset={reset}
      >
        <Textarea
          label={field.label}
          description={field.help}
          autosize
          minRows={2}
          maxRows={10}
          spellCheck={false}
          placeholder={fallback}
          value={overridden ? String(current ?? "") : ""}
          error={error}
          onChange={(event) => set(event.currentTarget.value)}
        />
      </SparseField>
    );
  }

  return (
    <SparseField
      fieldKey={field.key}
      inherited={fallback}
      overridden={overridden}
      hint={field.hint}
      onReset={reset}
    >
      <TextInput
        label={field.label}
        description={field.help}
        placeholder={fallback}
        value={overridden ? String(current ?? "") : ""}
        error={error}
        onChange={(event) => set(event.currentTarget.value)}
      />
    </SparseField>
  );
}

export function ImagesTab({ chatId, draft }: ChatTabProps): ReactElement | null {
  const value = draft.values[IMAGES_CHANNEL] as SparseValue | undefined;
  const session = useChatSettingsSession(chatId);
  const connections = useConnections();
  const inherited = useMemo(() => imagesInherited(session.data), [session.data]);
  const rows = useMemo(() => connections.data ?? [], [connections.data]);

  if (value === undefined) return null;

  const errors = draft.fieldErrors[IMAGES_CHANNEL] ?? {};
  const write = (next: SparseValue): void => {
    if (next !== value) draft.setValue(IMAGES_CHANNEL, "", next);
  };
  const overridden = Object.keys(value.values).length > 0;

  return (
    <Stack gap="md" data-ui-chat-tab="images">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Text size="xs" c="dimmed">
          Chat overrides are layered over profile, universe, and image-target defaults.
        </Text>
        <Button
          size="compact-sm"
          variant="subtle"
          disabled={!overridden}
          title="Return every image override to the inherited value"
          onClick={() => write(resetAllOverrides(IMAGE_KEYS))}
          data-ui-chat-reset-all="true"
        >
          Reset all
        </Button>
      </Group>
      {IMAGE_SECTIONS.map((section) => (
        <Stack key={section.id} gap="xs" data-ui-images-section={section.id}>
          <Title order={5}>{section.title}</Title>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            {IMAGE_FIELDS.filter((field) => field.section === section.id).map((field) => (
              <FieldRow
                key={field.key}
                field={field}
                value={value}
                inherited={inherited}
                rows={rows}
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
