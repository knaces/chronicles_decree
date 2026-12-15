// The promptbook editor body (ui-collections-guided.md 6.7). One form bound to
// the host draft: every field is `draft.form.getInputProps("<channel>.<field>")`
// except the scope group, which is controlled draft state and never an
// uncontrolled element (a new entry starts at all scopes; a selection change
// remounts the channel and therefore resets it).
//
// The name is immutable on an existing entry (the PUT path is the identity), and
// `created_by`/`version` are provenance the server re-imports by, so both are
// read-only here. Shipped/edited provenance renders as the detail header badges.

import type { ReactElement } from "react";
import { Checkbox, Group, Select, Stack, Text, TextInput, Textarea } from "@mantine/core";
import type { DraftController } from "../../../editor/draft-controller";
import { ChangeMarker, useFieldChanged } from "../../shared/change-marker";
import { allScopes, scopeSelection, SCOPE_SURFACES } from "./rows";
import type { ScopeKey } from "./rows";
import type { PromptbookDraft } from "./payload";

/** The two placement values the editor's select offers. */
export const PLACEMENT_OPTIONS = [
  { value: "instruction", label: "instruction (static)" },
  { value: "post", label: "post (tail)" },
];

const FIELD_GRID = {
  display: "grid",
  gridTemplateColumns: "repeat(auto-fit, minmax(240px, 1fr))",
  gap: "var(--ui-space-3)",
  minWidth: 0,
} as const;

/** The controlled scope control's value and change callback. */
export interface PromptbookScopeFieldProps {
  value: readonly string[];
  onChange(next: ScopeKey[]): void;
}

/** The one scope control: three surfaces, all selected when none is stored. */
export function PromptbookScopeField({
  value,
  onChange,
}: PromptbookScopeFieldProps): ReactElement {
  const selected = new Set(scopeSelection(value));
  const toggle = (key: ScopeKey, checked: boolean): void => {
    const next = new Set(selected);
    if (checked) next.add(key);
    else next.delete(key);
    const ordered = allScopes().filter((candidate) => next.has(candidate));
    // Clearing every box falls back to every surface (the server's "empty means
    // all" trap is never written from the UI).
    onChange(ordered.length > 0 ? ordered : allScopes());
  };
  return (
    <Stack gap={2} data-ui-promptbook-scope>
      <Text size="xs" c="dimmed">
        scope
      </Text>
      <Group gap="md" wrap="wrap">
        {SCOPE_SURFACES.map((option) => (
          <Checkbox
            key={option.key}
            size="xs"
            label={option.label}
            checked={selected.has(option.key)}
            onChange={(event) => toggle(option.key, event.currentTarget.checked)}
            data-ui-scope-option={option.key}
          />
        ))}
      </Group>
    </Stack>
  );
}

/** One editor form: the draft, its channel, its value, and the create flag. */
export interface PromptbookEditorProps {
  draft: DraftController;
  channelId: string;
  value: PromptbookDraft;
  /** The pinned New row's channel: the name is editable and starts blank. */
  create: boolean;
}

/** The editor body: name, note, placement, scope, provenance, and text. */
export function PromptbookEditor({
  draft,
  channelId,
  value,
  create,
}: PromptbookEditorProps): ReactElement {
  const nameChanged = useFieldChanged(draft, channelId, "name");
  const noteChanged = useFieldChanged(draft, channelId, "note");
  const textChanged = useFieldChanged(draft, channelId, "text");
  const placementChanged = useFieldChanged(draft, channelId, "placement");
  const scopeChanged = useFieldChanged(draft, channelId, "scope");

  return (
    <Stack gap="md" data-ui-promptbook-editor>
      <div style={FIELD_GRID}>
        <Group gap={4} wrap="nowrap" align="flex-end" style={{ minWidth: 0 }}>
          <ChangeMarker changed={nameChanged} />
          {create ? (
            <TextInput
              label="name"
              placeholder="unique entry name"
              size="xs"
              style={{ flex: "1 1 auto", minWidth: 0 }}
              data-ui-promptbook-name
              {...draft.form.getInputProps(`${channelId}.name`)}
            />
          ) : (
            <TextInput
              label="name"
              size="xs"
              value={value.name}
              disabled
              description="Name is identity; duplicate the entry to rename it."
              style={{ flex: "1 1 auto", minWidth: 0 }}
              data-ui-promptbook-name
            />
          )}
        </Group>
        <Group gap={4} wrap="nowrap" align="flex-end" style={{ minWidth: 0 }}>
          <ChangeMarker changed={noteChanged} />
          <TextInput
            label="note (meta only)"
            size="xs"
            style={{ flex: "1 1 auto", minWidth: 0 }}
            data-ui-promptbook-note
            {...draft.form.getInputProps(`${channelId}.note`)}
          />
        </Group>
      </div>

      <div style={FIELD_GRID}>
        <Group gap={4} wrap="nowrap" align="flex-end" style={{ minWidth: 0 }}>
          <ChangeMarker changed={placementChanged} />
          <Select
            label="placement"
            size="xs"
            data={PLACEMENT_OPTIONS}
            allowDeselect={false}
            style={{ flex: "1 1 auto", minWidth: 0 }}
            data-ui-promptbook-placement
            {...draft.form.getInputProps(`${channelId}.placement`)}
          />
        </Group>
        <Group gap={4} wrap="nowrap" align="flex-start" style={{ minWidth: 0 }}>
          <ChangeMarker changed={scopeChanged} />
          <PromptbookScopeField
            value={value.scope}
            onChange={(next) => draft.setValue(channelId, "scope", next)}
          />
        </Group>
      </div>

      <div style={FIELD_GRID}>
        <TextInput
          label="created_by"
          size="xs"
          value={value.created_by}
          readOnly
          description="Creator label for sharing; set on import."
          data-ui-promptbook-created-by
        />
        <TextInput
          label="version"
          size="xs"
          value={value.version}
          readOnly
          description="Free-form version compared on import."
          data-ui-promptbook-version
        />
      </div>

      <Group gap={4} wrap="nowrap" align="stretch" style={{ minWidth: 0 }}>
        <ChangeMarker changed={textChanged} />
        <Textarea
          label="text"
          minRows={8}
          autosize
          style={{ flex: "1 1 auto", minWidth: 0 }}
          data-ui-promptbook-text
          {...draft.form.getInputProps(`${channelId}.text`)}
        />
      </Group>
    </Stack>
  );
}
