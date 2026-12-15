// General tab (ui-remaining-surfaces.md 13 P5.5 contract row 10, D-5a-5). The
// chat's identity, its connection, the instruction/post-instruction toggles the
// universe card declares, and the promptbook membership that only this chat can
// override.
//
// Legacy contract preserved (chat-settings-views.ts:53-254):
// - toggles are grouped instructions then post_instructions, and a post toggle
//   keeps its `" (post)"` suffix so one card cannot hide behind the other list;
// - a `required` instruction renders a badge and NO control (it is always on);
// - an unset toggle reads the card's `default_toggle`;
// - promptbook is its own section: profile refs are attached forever (no remove),
//   chat refs can be removed, the toggle mutes an attached entry without
//   detaching it, and the attach picker lists only unattached names;
// - "Reset toggles" is a DRAFT edit of three empty maps (the one Save sends it).
//
// Every write here is `draft.setValue`, so the tab never issues a request: one
// draft, one Save, one `PATCH` (D-166/D-5a-5).

import { useMemo } from "react";
import type { ReactElement } from "react";
import { Badge, Button, Group, Select, Stack, Switch, Text, TextInput, Title } from "@mantine/core";
import type { InstructionSet, PromptbookEntry } from "../../api/entities";
import type { ChatTabProps } from "./chat-tab-map";
import {
  profilePromptbookRefs,
  useChatSettingsCard,
  useChatSettingsConnections,
  useChatSettingsProfile,
  useChatSettingsPromptbook,
  useChatSettingsSession,
} from "./chat-settings-queries";
import { GENERAL_CHANNEL, resetTogglesValue } from "./channels/general";
import type { GeneralToggleMap, GeneralValue } from "./channels/general";

const NO_CONNECTION = "0";

function sortedUnique(names: readonly string[]): string[] {
  const seen = new Set<string>();
  for (const name of names) if (name !== "") seen.add(name);
  return [...seen].sort((left, right) => left.localeCompare(right));
}

/** The card's default for one toggle, before the user touches it. */
function toggleValue(
  value: GeneralValue,
  map: GeneralToggleMap,
  instruction: InstructionSet,
): boolean {
  if (instruction.required === true) return true;
  return value[map][instruction.name] ?? instruction.default_toggle ?? false;
}

interface ToggleListProps {
  kind: "instructions" | "post_instructions";
  label: string;
  instructions: readonly InstructionSet[];
  value: GeneralValue;
  onToggle(map: GeneralToggleMap, name: string, next: boolean): void;
}

/** One instruction group; `required` renders a badge instead of a control. */
function ToggleList(props: ToggleListProps): ReactElement {
  const { kind, label, instructions, value, onToggle } = props;
  return (
    <Stack gap="xs" data-ui-general-instructions={kind}>
      <Title order={5}>{label}</Title>
      {instructions.length === 0 ? (
        <Text size="xs" c="dimmed">
          {`This universe declares no ${label.toLowerCase()}.`}
        </Text>
      ) : (
        instructions.map((instruction) => {
          const suffix = kind === "instructions" ? "" : " (post)";
          const toggleLabel = `${instruction.name}${suffix}`;
          if (instruction.required === true) {
            return (
              <Group key={instruction.name} gap="xs" wrap="nowrap" data-ui-general-required={toggleLabel}>
                <Badge size="xs" variant="light">
                  required
                </Badge>
                <Text size="sm">{toggleLabel}</Text>
              </Group>
            );
          }
          return (
            <Switch
              key={instruction.name}
              size="sm"
              label={toggleLabel}
              checked={toggleValue(value, kind, instruction)}
              onChange={(event) => onToggle(kind, instruction.name, event.currentTarget.checked)}
              data-ui-general-toggle={`${kind}:${instruction.name}`}
            />
          );
        })
      )}
    </Stack>
  );
}

interface PromptbookSectionProps {
  value: GeneralValue;
  entries: readonly PromptbookEntry[];
  profileRefs: readonly string[];
  onToggle(name: string, next: boolean): void;
  onAttach(name: string): void;
  onDetach(name: string): void;
}

/**
 * The attached rows, their mute/membership badges, and the attach picker over the
 * names this chat does not have yet. Profile refs are always attached and have no
 * remove action; a chat ref does.
 */
function PromptbookSection(props: PromptbookSectionProps): ReactElement {
  const { value, entries, profileRefs, onToggle, onAttach, onDetach } = props;
  const notes = useMemo(() => {
    const map = new Map<string, PromptbookEntry>();
    for (const entry of entries) map.set(entry.name, entry);
    return map;
  }, [entries]);
  const chatRefs = value.promptbook_refs;
  const names = useMemo(
    () => sortedUnique([...entries.map((entry) => entry.name), ...profileRefs, ...chatRefs]),
    [entries, profileRefs, chatRefs],
  );
  const attached = names.filter((name) => profileRefs.includes(name) || chatRefs.includes(name));
  const unattached = names.filter((name) => !attached.includes(name));

  return (
    <Stack gap="xs" data-ui-general-promptbook="true">
      <Title order={5}>Promptbook</Title>
      <Text size="xs" c="dimmed">
        Profile entries are always attached; chat entries can be removed. The toggle mutes an
        attached entry for this chat without detaching it.
      </Text>
      {attached.length === 0 ? (
        <Text size="xs" c="dimmed">
          No promptbook entries attached yet.
        </Text>
      ) : (
        attached.map((name) => {
          const entry = notes.get(name);
          const profile = profileRefs.includes(name);
          return (
            <Group
              key={name}
              justify="space-between"
              wrap="nowrap"
              data-ui-general-promptbook-ref={name}
            >
              <Stack gap={0} style={{ minWidth: 0 }}>
                <Text size="sm">{name}</Text>
                {entry?.note !== undefined && entry.note !== "" ? (
                  <Text size="xs" c="dimmed" truncate>
                    {entry.note}
                  </Text>
                ) : null}
              </Stack>
              <Group gap="xs" wrap="nowrap">
                <Switch
                  size="xs"
                  aria-label={`Mute ${name} for this chat`}
                  checked={value.promptbook[name] ?? true}
                  onChange={(event) => onToggle(name, event.currentTarget.checked)}
                  data-ui-general-mute={name}
                />
                <Badge size="xs" variant="light">
                  {profile ? "profile" : "chat"}
                </Badge>
                <Badge size="xs" variant="light">
                  {entry?.placement === "post" ? "post" : "instruction"}
                </Badge>
                {profile ? null : (
                  <Button
                    size="compact-xs"
                    variant="subtle"
                    onClick={() => onDetach(name)}
                    data-ui-general-detach={name}
                  >
                    Remove
                  </Button>
                )}
              </Group>
            </Group>
          );
        })
      )}
      <Select
        size="sm"
        label="Attach entries"
        placeholder={unattached.length === 0 ? "Every entry is attached" : "Choose an entry"}
        data={unattached.map((name) => ({ value: name, label: name }))}
        value={null}
        disabled={unattached.length === 0}
        searchable
        // A pick is one draft edit and the picker resets to its placeholder.
        onChange={(name) => {
          if (name !== null && name !== "") onAttach(name);
        }}
        data-ui-general-attach="true"
      />
    </Stack>
  );
}

/**
 * The tab body. Hooks run before the loading guard so the read set is stable
 * across the loading -> content swap.
 */
export function GeneralTab({ chatId, draft }: ChatTabProps): ReactElement | null {
  const value = draft.values[GENERAL_CHANNEL] as GeneralValue | undefined;
  const session = useChatSettingsSession(chatId);
  const card = useChatSettingsCard(session.data?.universe);
  const profile = useChatSettingsProfile();
  const promptbook = useChatSettingsPromptbook();
  const connections = useChatSettingsConnections();

  const profileRefs = useMemo(() => profilePromptbookRefs(profile.data), [profile.data]);
  const entries = useMemo(() => promptbook.data ?? [], [promptbook.data]);

  if (value === undefined) return null;

  const setField = <K extends keyof GeneralValue>(key: K, next: GeneralValue[K]): void => {
    draft.setValue(GENERAL_CHANNEL, String(key), next);
  };

  const toggle = (map: GeneralToggleMap, name: string, next: boolean): void => {
    setField(map, { ...value[map], [name]: next });
  };

  const attach = (name: string): void => {
    if (value.promptbook_refs.includes(name)) return;
    setField("promptbook_refs", [...value.promptbook_refs, name]);
  };

  const detach = (name: string): void => {
    setField(
      "promptbook_refs",
      value.promptbook_refs.filter((entry) => entry !== name),
    );
  };

  /** Reset is three empty maps in the draft; the one Save writes them. */
  const resetToggles = (): void => {
    const next = resetTogglesValue(value);
    setField("instructions", next.instructions);
    setField("post_instructions", next.post_instructions);
    setField("promptbook", next.promptbook);
  };

  const scenarioNote =
    card.data?.scenarios?.find((scenario) => scenario.name === value.scenario)?.note ?? "";
  const connectionOptions = [
    { value: NO_CONNECTION, label: "None" },
    ...(connections.data ?? []).map((option) => ({
      value: String(option.id),
      label: option.name,
    })),
  ];

  return (
    <Stack gap="md" data-ui-general-tab="true">
      <TextInput
        label="Chat name"
        description="Blank falls back to the scenario, then the universe."
        placeholder="default: scenario or universe"
        size="sm"
        value={value.name}
        onChange={(event) => setField("name", event.currentTarget.value)}
        data-ui-general-name="true"
      />
      <Group grow align="flex-start" wrap="wrap">
        <Stack gap={2}>
          <Select
            label="Scenario"
            size="sm"
            placeholder="No scenario"
            data={[
              { value: "", label: "No scenario" },
              ...(card.data?.scenarios ?? []).map((scenario) => ({
                value: scenario.name,
                label: scenario.name,
              })),
            ]}
            value={value.scenario}
            allowDeselect={false}
            searchable
            onChange={(next) => setField("scenario", next ?? "")}
            data-ui-general-scenario="true"
          />
          {scenarioNote === "" ? null : (
            <Text size="xs" c="dimmed">
              {scenarioNote}
            </Text>
          )}
        </Stack>
        <Select
          label="Connection"
          description="Scene and party replies use this chat connection."
          size="sm"
          data={connectionOptions}
          value={String(value.connection_id)}
          allowDeselect={false}
          searchable
          onChange={(next) => setField("connection_id", Number(next ?? NO_CONNECTION) || 0)}
          data-ui-general-connection="true"
        />
      </Group>
      <ToggleList
        kind="instructions"
        label="Instructions"
        instructions={card.data?.instructions ?? []}
        value={value}
        onToggle={toggle}
      />
      <ToggleList
        kind="post_instructions"
        label="Post-instructions"
        instructions={card.data?.post_instructions ?? []}
        value={value}
        onToggle={toggle}
      />
      <PromptbookSection
        value={value}
        entries={entries}
        profileRefs={profileRefs}
        onToggle={(name, next) => toggle("promptbook", name, next)}
        onAttach={attach}
        onDetach={detach}
      />
      <Group justify="flex-end">
        <Button
          size="compact-sm"
          variant="subtle"
          title="Reset every instruction/post-instruction/promptbook toggle to the universe defaults"
          onClick={resetToggles}
          data-ui-general-reset="true"
        >
          Reset toggles
        </Button>
      </Group>
    </Stack>
  );
}
