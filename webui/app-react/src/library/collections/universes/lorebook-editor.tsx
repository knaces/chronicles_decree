// Card-embedded lorebook map editor (ui-collections-guided.md 6.5/6.7; Lit
// `universe-lorebook-tab.ts`). Two panes over the card's own `lorebook` map: a
// name list and the shared entry form. The card draft owns the map; this editor
// emits the whole next map and never touches the book workspace store.

import { useEffect, useState } from "react";
import type { ReactElement } from "react";
import { ActionIcon, Badge, Group, Stack, Text, TextInput } from "@mantine/core";
import { IconPlus, IconTrash } from "@tabler/icons-react";
import type { LorebookSpec } from "../../../api/entities";
import { blankLoreEntry, entryMeta, LoreEntryForm } from "./lore-entry";

/** The card-owned entry map plus the selected-entry form. */
export interface LorebookMapEditorProps {
  entries: Record<string, LorebookSpec>;
  onChange(next: Record<string, LorebookSpec>): void;
  /** Distinguishes inputs when two editors are on one page. */
  idPrefix: string;
  disabled?: boolean;
}

function uniqueName(entries: Record<string, LorebookSpec>): string {
  if (!entries.entry) return "entry";
  let index = 2;
  while (entries[`entry_${index}`]) index += 1;
  return `entry_${index}`;
}

/** Two-pane entry map editor owned by the card draft. */
export function LorebookMapEditor({
  entries,
  onChange,
  idPrefix,
  disabled = false,
}: LorebookMapEditorProps): ReactElement {
  const [selected, setSelected] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [renameText, setRenameText] = useState("");
  const [renameError, setRenameError] = useState<string | null>(null);

  const names = Object.keys(entries);
  const current = selected !== null && entries[selected] ? selected : null;

  useEffect(() => {
    if (selected !== null && !entries[selected]) setSelected(null);
  }, [entries, selected]);

  useEffect(() => {
    setRenameText(current ?? "");
    setRenameError(null);
  }, [current]);

  const add = (): void => {
    const name = uniqueName(entries);
    onChange({ ...entries, [name]: blankLoreEntry() });
    setSelected(name);
    setRenameError(null);
  };

  const remove = (name: string): void => {
    const next = { ...entries };
    delete next[name];
    onChange(next);
    if (selected === name) setSelected(null);
    setRenameError(null);
  };

  const rename = (from: string, to: string): void => {
    const next = to.trim();
    if (!next || next === from) {
      setRenameText(from);
      setRenameError(next === "" ? "entry name is required" : null);
      return;
    }
    if (entries[next]) {
      setRenameText(from);
      setRenameError(`entry ${next} already exists`);
      return;
    }
    const map: Record<string, LorebookSpec> = {};
    for (const [name, spec] of Object.entries(entries)) {
      if (name === from) map[next] = spec;
      else map[name] = spec;
    }
    onChange(map);
    setSelected(next);
    setRenameError(null);
  };

  const visible = names.filter((name) =>
    query.trim() === "" ? true : name.toLowerCase().includes(query.trim().toLowerCase()),
  );

  return (
    <div
      data-ui-lorebook-map={idPrefix}
      style={{
        display: "grid",
        gridTemplateColumns: "minmax(180px, 280px) minmax(0, 1fr)",
        gap: "var(--ui-space-2)",
        minHeight: 320,
      }}
    >
      <Stack
        gap="xs"
        style={{
          minHeight: 0,
          border: "1px solid var(--ui-border)",
          borderRadius: "var(--ui-radius-sm)",
          padding: "var(--ui-space-1)",
        }}
      >
        <Group gap="xs" wrap="nowrap">
          <Text size="xs" fw={600} style={{ flex: "1 1 auto" }}>
            Entries
          </Text>
          <ActionIcon
            aria-label="Add lorebook entry"
            variant="subtle"
            size="sm"
            disabled={disabled}
            onClick={add}
            data-ui-lore-entry-add
          >
            <IconPlus size={14} aria-hidden />
          </ActionIcon>
        </Group>
        <TextInput
          size="xs"
          placeholder="Search entries"
          value={query}
          onChange={(event) => setQuery(event.currentTarget.value)}
          aria-label="Search lorebook entries"
        />
        <div style={{ overflowY: "auto", maxHeight: 480, minHeight: 120 }}>
          {visible.length === 0 ? (
            <Text size="xs" c="dimmed">
              {names.length === 0 ? "No entries yet." : "No entries match."}
            </Text>
          ) : (
            visible.map((name) => {
              const spec = entries[name];
              const active = name === current;
              return (
                <button
                  key={name}
                  type="button"
                  data-ui-lore-entry-row={name}
                  data-ui-selected={active ? "true" : "false"}
                  onClick={() => setSelected(name)}
                  style={{
                    display: "flex",
                    flexDirection: "column",
                    alignItems: "flex-start",
                    width: "100%",
                    gap: 2,
                    padding: "4px 6px",
                    border: "none",
                    borderInlineStartWidth: 2,
                    borderInlineStartStyle: "solid",
                    borderInlineStartColor: active ? "var(--ui-accent)" : "transparent",
                    background: active ? "var(--ui-accent-soft)" : "transparent",
                    cursor: "pointer",
                    textAlign: "left",
                  }}
                >
                  <Text size="sm" truncate style={{ maxWidth: "100%" }}>
                    {name}
                  </Text>
                  <Group gap={4} wrap="nowrap" style={{ minWidth: 0 }}>
                    <Text size="xs" c="dimmed" truncate>
                      {entryMeta(spec)}
                    </Text>
                    <Badge size="xs" variant="light">
                      {spec.enabled !== false ? "on" : "off"}
                    </Badge>
                  </Group>
                </button>
              );
            })
          )}
        </div>
      </Stack>

      <Stack gap="sm" style={{ minWidth: 0 }}>
        {current === null ? (
          <Text size="sm" c="dimmed">
            Select an entry or add one.
          </Text>
        ) : (
          <>
            <Group gap="xs" align="flex-end" wrap="nowrap">
              <TextInput
                size="xs"
                label="entry name"
                value={renameText}
                disabled={disabled}
                style={{ flex: "1 1 auto", minWidth: 0 }}
                onChange={(event) => setRenameText(event.currentTarget.value)}
                onBlur={(event) => rename(current, event.currentTarget.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    rename(current, event.currentTarget.value);
                  }
                }}
                data-ui-lore-entry-name
              />
              <ActionIcon
                aria-label="Delete entry"
                variant="subtle"
                color="red"
                size="sm"
                disabled={disabled}
                onClick={() => remove(current)}
                data-ui-lore-entry-delete
              >
                <IconTrash size={14} aria-hidden />
              </ActionIcon>
            </Group>
            {renameError ? (
              <Text size="xs" c="red" data-ui-lore-entry-error>
                {renameError}
              </Text>
            ) : null}
            <LoreEntryForm
              spec={entries[current]}
              disabled={disabled}
              onChange={(next) => onChange({ ...entries, [current]: next })}
            />
          </>
        )}
      </Stack>
    </div>
  );
}
