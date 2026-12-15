// Compression tab (ui-remaining-surfaces.md 13 P5.5 contract row 15, D-5a-9).
// Ten chat-scope fields in two blocks: the window budget (`context`) and the
// browser compressor (`compressor`), with the five model/inference knobs under an
// Advanced disclosure that starts collapsed. The inherited hint of a compressor
// field names the profile value (`GET /user` `config.compressor`); the two budget
// fields have no inherited layer on the wire, so their hint names "inherit"
// alone. No server-compression notice: chat scope has no source for the flag
// (C-7), and this tab never writes the profile.
//
// Every edit is a `draft.setValue` on the Compression channel, so the tab issues
// no request; the shell's one Save sends `{context, compressor}` with `clear` for
// the reset keys. A blank input is never an override (C-8).

import { useMemo, useState } from "react";
import type { ReactElement } from "react";
import {
  Button,
  Group,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import type { ChatTabProps } from "./chat-tab-map";
import { useChatSettingsProfile } from "./chat-settings-queries";
import {
  COMPRESSION_CHANNEL,
  COMPRESSION_FIELDS,
  blockValue,
  compressionIsEmpty,
  inheritedText,
  profileCompressor,
  resetCompressionValue,
  withBlock,
} from "./channels/compression";
import type { CompressionBlock, CompressionField, CompressionValue } from "./channels/compression";
import { isOverridden, resetOverride, setOverride } from "./channels/sparse";
import type { SparseValue } from "./channels/sparse";
import { SparseField } from "./sparse-field";

/** The stored select value as the option vocabulary spells it. */
function selectValue(field: CompressionField, current: unknown): string {
  if (field.key === "enabled") return current === true ? "true" : "false";
  return String(current);
}

/** Decode one option back into the stored type (`enabled` boolean, size number). */
function decodeSelect(field: CompressionField, next: string): unknown {
  if (field.key === "enabled") return next === "true";
  if (field.key === "chunk_size") return Number(next);
  return next;
}

interface FieldRowProps {
  field: CompressionField;
  value: SparseValue;
  inherited: string;
  error?: string;
  onChange(next: SparseValue): void;
}

/** One field: the control over its block's draft, the inherited hint, the reset. */
function FieldRow({ field, value, inherited, error, onChange }: FieldRowProps): ReactElement {
  const current = value.values[field.key];
  const overridden = isOverridden(value, field.key);
  const reset = (): void => onChange(resetOverride(value, field.key));
  const set = (next: unknown): void => onChange(setOverride(value, field.key, next));

  return (
    <SparseField
      fieldKey={field.key}
      inherited={inherited}
      overridden={overridden}
      onReset={reset}
    >
      {field.control === "number" ? (
        <NumberInput
          label={field.label}
          description={field.help}
          size="sm"
          min={field.min}
          max={field.max}
          step={field.step ?? 1}
          allowDecimal={field.decimal === true}
          allowNegative={false}
          clampBehavior="blur"
          placeholder={inherited}
          value={typeof current === "number" ? current : ""}
          error={error}
          onChange={(next) => {
            if (typeof next === "number" && Number.isFinite(next)) set(next);
            else reset();
          }}
        />
      ) : null}
      {field.control === "select" ? (
        <Select
          label={field.label}
          description={field.help}
          size="sm"
          data={[...(field.options ?? [])]}
          value={overridden ? selectValue(field, current) : "inherit"}
          allowDeselect={false}
          error={error}
          onChange={(next) => {
            if (next === null) return;
            if (next === "inherit") reset();
            else set(decodeSelect(field, next));
          }}
        />
      ) : null}
      {field.control === "text" ? (
        <TextInput
          label={field.label}
          description={field.help}
          size="sm"
          placeholder={inherited}
          value={typeof current === "string" ? current : ""}
          error={error}
          onChange={(event) => set(event.currentTarget.value)}
        />
      ) : null}
    </SparseField>
  );
}

export function CompressionTab({ draft }: ChatTabProps): ReactElement | null {
  const value = draft.values[COMPRESSION_CHANNEL] as CompressionValue | undefined;
  const profile = useChatSettingsProfile();
  const [advanced, setAdvanced] = useState(false);
  const inherited = useMemo(() => profileCompressor(profile.data), [profile.data]);

  if (value === undefined) return null;

  const errors = draft.fieldErrors[COMPRESSION_CHANNEL] ?? {};
  const write = (next: CompressionValue): void => {
    if (next !== value) draft.setValue(COMPRESSION_CHANNEL, "", next);
  };
  const writeBlock = (block: CompressionBlock, next: SparseValue): void =>
    write(withBlock(value, block, next));

  const fields = (block: CompressionBlock, advancedOnly: boolean): ReactElement[] =>
    COMPRESSION_FIELDS.filter(
      (field) => field.block === block && (field.advanced === true) === advancedOnly,
    ).map((field) => (
      <FieldRow
        key={field.key}
        field={field}
        value={blockValue(value, field.block)}
        inherited={inheritedText(inherited, field)}
        error={errors[field.key]}
        onChange={(next) => writeBlock(field.block, next)}
      />
    ));

  return (
    <Stack gap="md" data-ui-chat-tab="compression">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <Text size="xs" c="dimmed">
          Chat overrides are layered over the profile compression settings in Settings -
          Compression; the window budget applies to this chat only.
        </Text>
        <Button
          size="compact-sm"
          variant="subtle"
          disabled={compressionIsEmpty(value)}
          title="Return every compression override to the inherited value"
          onClick={() => write(resetCompressionValue())}
          data-ui-chat-reset-all="true"
        >
          Reset all
        </Button>
      </Group>
      <Stack gap="xs" data-ui-compression-group="window">
        <Title order={5}>Window budget</Title>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          {fields("context", false)}
        </SimpleGrid>
      </Stack>
      <Stack gap="xs" data-ui-compression-group="compressor">
        <Title order={5}>Chat compression (browser LLMLingua-2)</Title>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          {fields("compressor", false)}
        </SimpleGrid>
      </Stack>
      <Group>
        <Button
          size="compact-sm"
          variant="subtle"
          aria-expanded={advanced}
          onClick={() => setAdvanced(!advanced)}
          data-ui-chat-advanced="true"
        >
          {advanced ? "Hide advanced" : "Advanced"}
        </Button>
      </Group>
      {advanced ? (
        <SimpleGrid
          cols={{ base: 1, sm: 2 }}
          spacing="sm"
          data-ui-compression-advanced="true"
        >
          {fields("compressor", true)}
        </SimpleGrid>
      ) : null}
    </Stack>
  );
}
