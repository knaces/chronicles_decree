// New-chat cast and promptbook defaults (ui-editor-shell.md 9.2.5, D-170 5.5).
// The two values are whole `user.config` roots (`characters`, `promptbook`), so
// the channel stores and replaces the arrays whole (A-18 root extension). The
// list sources are `GET /characters` and `GET /promptbook`; the identifiers are
// the same ones the server stores: the character `name` and the promptbook
// entry `name` (the Lit profile checkbox lists are the parity source).

import type { ReactElement } from "react";
import { Checkbox, SimpleGrid, Stack, Text } from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import type { DraftController } from "../../editor/draft-controller";
import { ErrorBlock } from "../../panels/state-blocks";
import { configFieldKey, readConfigPath } from "../channels/profile-config";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function namesFrom(body: unknown, listKey: "characters" | "entries"): string[] {
  const rows = isRecord(body) && Array.isArray(body[listKey]) ? body[listKey] : [];
  const names: string[] = [];
  for (const row of rows) {
    if (isRecord(row) && typeof row.name === "string" && row.name !== "") {
      names.push(row.name);
    }
  }
  return names;
}

/** Every library character name; `GET /characters` -> `{ characters: [...] }`. */
function useCharacterNames() {
  return useQuery({
    queryKey: ["characters"],
    queryFn: async (): Promise<string[]> => namesFrom(await apiJSON<unknown>("/characters"), "characters"),
  });
}

/** Every promptbook entry name; `GET /promptbook` -> `{ entries: [...] }`. */
function usePromptbookNames() {
  return useQuery({
    queryKey: ["promptbook"],
    queryFn: async (): Promise<string[]> => namesFrom(await apiJSON<unknown>("/promptbook"), "entries"),
  });
}

function selectedNames(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

interface NameListProps {
  label: string;
  hint: string;
  root: "characters" | "promptbook";
  emptyText: string;
  names: string[];
  selected: string[];
  pending: boolean;
  error: unknown;
  onRetry(): void;
  onChange(next: string[]): void;
}

function NameList({
  label,
  hint,
  root,
  emptyText,
  names,
  selected,
  pending,
  error,
  onRetry,
  onChange,
}: NameListProps): ReactElement {
  return (
    <Stack gap={6}>
      <Text size="sm" fw={500}>
        {label}
      </Text>
      <Text size="xs" c="dimmed">
        {hint}
      </Text>
      {pending ? (
        <Text size="xs" c="dimmed">
          Loading...
        </Text>
      ) : error !== null && error !== undefined ? (
        <ErrorBlock
          title={`${label} unavailable`}
          message={error instanceof Error && error.message !== "" ? error.message : "The list could not be read."}
          retry={onRetry}
          minHeight={0}
        />
      ) : names.length === 0 ? (
        <Text size="xs" c="dimmed">
          {emptyText}
        </Text>
      ) : (
        <Checkbox.Group
          value={selected}
          onChange={onChange}
          data-ui-new-chat={root}
          aria-label={label}
        >
          <Stack gap={4}>
            {names.map((name) => (
              <Checkbox
                key={name}
                value={name}
                label={name}
                data-ui-new-chat-option={`${root}:${name}`}
              />
            ))}
          </Stack>
        </Checkbox.Group>
      )}
    </Stack>
  );
}

export interface NewChatsSectionProps {
  draft: DraftController;
}

export function NewChatsSection({ draft }: NewChatsSectionProps): ReactElement {
  const characters = useCharacterNames();
  const promptbook = usePromptbookNames();
  const selectedCharacters = selectedNames(
    readConfigPath(draft.values.defaults, configFieldKey("characters")),
  );
  const selectedPromptbook = selectedNames(
    readConfigPath(draft.values.defaults, configFieldKey("promptbook")),
  );

  return (
    <Stack gap="sm" data-ui-section="new-chats">
      <Text fw={600}>New chats: cast and promptbook</Text>
      <Text size="xs" c="dimmed">
        Profile defaults applied when a chat is created. Per-chat additions and removals live in
        the party panel and Chat settings.
      </Text>
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
        <NameList
          label="Default characters"
          hint="Seeded into the party of a new chat."
          root="characters"
          emptyText="No characters in the library yet."
          names={characters.data ?? []}
          selected={selectedCharacters}
          pending={characters.isPending}
          error={characters.error}
          onRetry={() => {
            void characters.refetch();
          }}
          onChange={(next) => draft.setValue("defaults", configFieldKey("characters"), next)}
        />
        <NameList
          label="Default promptbook attachments"
          hint="Attached to every new chat."
          root="promptbook"
          emptyText="No promptbook entries yet."
          names={promptbook.data ?? []}
          selected={selectedPromptbook}
          pending={promptbook.isPending}
          error={promptbook.error}
          onRetry={() => {
            void promptbook.refetch();
          }}
          onChange={(next) => draft.setValue("defaults", configFieldKey("promptbook"), next)}
        />
      </SimpleGrid>
    </Stack>
  );
}
