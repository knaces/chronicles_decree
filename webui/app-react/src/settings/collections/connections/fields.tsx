// Bound form controls for the three connection editors (ui-collections-guided.md
// 6.2). One channel per editor, so every control reads its value from
// `draft.values[channel]` and writes through `draft.setValue(channel, field, v)`;
// nothing here owns state, validation, or a save. The field key is the channel
// path below the channel id, and a dotted key (`image_focus.free`) addresses one
// leaf of a nested record.

import type { ReactElement, ReactNode } from "react";
import { Autocomplete, NumberInput, Select, Stack, Switch, Text, Textarea, TextInput } from "@mantine/core";
import type { DraftController } from "../../../editor/draft-controller";

export interface BoundField {
  draft: DraftController;
  channel: string;
  field: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The whole value of one channel (the form model). */
export function channelValue<T>(draft: DraftController, channel: string): T | undefined {
  return draft.values[channel] as T | undefined;
}

/** Reads a dotted path inside one channel value. */
export function fieldValue(draft: DraftController, channel: string, field: string): unknown {
  let cursor: unknown = draft.values[channel];
  for (const segment of field.split(".")) {
    if (!isRecord(cursor)) return undefined;
    cursor = cursor[segment];
  }
  return cursor;
}

/** The inline error of one field, from the form's grouped error map. */
export function fieldError(
  draft: DraftController,
  channel: string,
  field: string,
): string | undefined {
  return draft.fieldErrors[channel]?.[field];
}

export function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export function asNumber(value: unknown): number | string {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

export function asBool(value: unknown): boolean {
  return value === true;
}

export interface FormSectionProps {
  title: string;
  description?: string;
  children: ReactNode;
}

/** One labelled group inside a detail body. */
export function FormSection({ title, description, children }: FormSectionProps): ReactElement {
  return (
    <Stack gap="sm" data-ui-form-section>
      <div>
        <Text fw={600} size="sm">
          {title}
        </Text>
        {description === undefined ? null : (
          <Text size="xs" c="dimmed">
            {description}
          </Text>
        )}
      </div>
      {children}
    </Stack>
  );
}

export interface TextFieldProps extends BoundField {
  label: string;
  description?: string;
  placeholder?: string;
  readOnly?: boolean;
  password?: boolean;
  numeric?: boolean;
  required?: boolean;
}

export function TextField(props: TextFieldProps): ReactElement {
  const { draft, channel, field, label, description, placeholder, readOnly, password, numeric } =
    props;
  return (
    <TextInput
      label={label}
      description={description}
      placeholder={placeholder}
      readOnly={readOnly}
      required={props.required}
      type={password ? "password" : numeric ? "number" : undefined}
      value={asText(fieldValue(draft, channel, field))}
      error={fieldError(draft, channel, field)}
      onChange={(event) => draft.setValue(channel, field, event.currentTarget.value)}
      data-ui-field={field}
    />
  );
}

export interface TextareaFieldProps extends BoundField {
  label: string;
  description?: string;
  placeholder?: string;
  rows?: number;
}

export function TextareaField(props: TextareaFieldProps): ReactElement {
  const { draft, channel, field, label, description, placeholder, rows } = props;
  return (
    <Textarea
      label={label}
      description={description}
      placeholder={placeholder}
      autosize
      minRows={rows ?? 2}
      maxRows={12}
      spellCheck={false}
      value={asText(fieldValue(draft, channel, field))}
      error={fieldError(draft, channel, field)}
      onChange={(event) => draft.setValue(channel, field, event.currentTarget.value)}
      data-ui-field={field}
    />
  );
}

/** A JSON textarea: monospace, no autocorrect, same binding as a text field. */
export function JsonField(props: Omit<TextareaFieldProps, "placeholder">): ReactElement {
  const { draft, channel, field, label, description, rows } = props;
  return (
    <Textarea
      label={label}
      description={description}
      autosize
      minRows={rows ?? 3}
      maxRows={14}
      spellCheck={false}
      styles={{ input: { fontFamily: "var(--mantine-font-family-monospace)" } }}
      value={asText(fieldValue(draft, channel, field))}
      error={fieldError(draft, channel, field)}
      onChange={(event) => draft.setValue(channel, field, event.currentTarget.value)}
      data-ui-field={field}
    />
  );
}

export interface NumberFieldProps extends BoundField {
  label: string;
  description?: string;
  placeholder?: string;
  min?: number;
  max?: number;
  step?: number;
  whole?: boolean;
  /** Runs after the value write, so a page can track "the user edited this". */
  onEdit?(value: number | null): void;
}

export function NumberField(props: NumberFieldProps): ReactElement {
  const { draft, channel, field, label, description, placeholder, min, max, step, whole, onEdit } =
    props;
  return (
    <NumberInput
      label={label}
      description={description}
      placeholder={placeholder}
      min={min}
      max={max}
      step={step}
      allowDecimal={whole !== true}
      allowNegative={(min ?? 0) < 0}
      value={asNumber(fieldValue(draft, channel, field))}
      error={fieldError(draft, channel, field)}
      onChange={(next) => {
        const parsed = typeof next === "number" && Number.isFinite(next) ? next : null;
        draft.setValue(channel, field, parsed);
        onEdit?.(parsed);
      }}
      data-ui-field={field}
    />
  );
}

export interface SelectFieldProps extends BoundField {
  label: string;
  description?: string;
  placeholder?: string;
  data: readonly { value: string; label: string }[];
  /** Allow the empty option; defaults to the field being able to be unset. */
  clearable?: boolean;
  /** Runs after the value write (a protocol change resets endpoint fields). */
  onChanged?(value: string): void;
}

export function SelectField(props: SelectFieldProps): ReactElement {
  const { draft, channel, field, label, description, placeholder, data, clearable } = props;
  const value = asText(fieldValue(draft, channel, field));
  return (
    <Select
      label={label}
      description={description}
      placeholder={placeholder}
      data={[...data]}
      value={value === "" ? null : value}
      allowDeselect={clearable === true}
      searchable={data.length > 8}
      nothingFoundMessage="No matches"
      error={fieldError(draft, channel, field)}
      onChange={(next) => {
        const written = next ?? "";
        draft.setValue(channel, field, written);
        props.onChanged?.(written);
      }}
      data-ui-field={field}
    />
  );
}

export interface ComboboxFieldProps extends BoundField {
  label: string;
  description?: string;
  placeholder?: string;
  data: readonly string[];
  /** A trailing action rendered beside the input (the model fetch button). */
  right?: ReactNode;
}

/** A free-text id with suggestions (model ids and provider slugs are creatable). */
export function ComboboxField(props: ComboboxFieldProps): ReactElement {
  const { draft, channel, field, label, description, placeholder, data } = props;
  return (
    <Autocomplete
      label={label}
      description={description}
      placeholder={placeholder}
      data={[...data]}
      autoComplete="off"
      value={asText(fieldValue(draft, channel, field))}
      error={fieldError(draft, channel, field)}
      rightSectionWidth={props.right === undefined ? undefined : 92}
      rightSection={props.right}
      onChange={(next) => draft.setValue(channel, field, next)}
      data-ui-field={field}
    />
  );
}

export interface SwitchFieldProps extends BoundField {
  label: string;
  description?: string;
}

export function SwitchField(props: SwitchFieldProps): ReactElement {
  const { draft, channel, field, label, description } = props;
  return (
    <Switch
      label={label}
      description={description}
      checked={asBool(fieldValue(draft, channel, field))}
      onChange={(event) => draft.setValue(channel, field, event.currentTarget.checked)}
      data-ui-field={field}
    />
  );
}
