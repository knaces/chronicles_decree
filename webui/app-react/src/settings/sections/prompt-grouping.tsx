// Prompt grouping (ui-editor-shell.md 9.2.5, D-170 5.5): the eight paired
// delimiters around the four core prompt groups. The profile stores the full
// map; an empty side removes that delimiter. Each field carries its own
// reset-to-shipped command (`instruct_grouping` seed unit), which writes
// immediately and then reloads the draft so the textarea shows server truth
// instead of a locally guessed shipped string (E-13).

import type { ReactElement } from "react";
import { SimpleGrid, Stack, Text, TextInput } from "@mantine/core";
import type { DraftController } from "../../editor/draft-controller";
import { configFieldKey, readConfigPath } from "../channels/profile-config";
import { OverrideField } from "../page-kit";

interface GroupingRow {
  title: string;
  header: string;
  footer: string;
}

const GROUPS: readonly GroupingRow[] = [
  {
    title: "System instructions",
    header: "instruct_grouping.instruct_system_header",
    footer: "instruct_grouping.instruct_system_footer",
  },
  {
    title: "Scenario block",
    header: "instruct_grouping.instruct_scenario_header",
    footer: "instruct_grouping.instruct_scenario_footer",
  },
  {
    title: "Core references (baked)",
    header: "instruct_grouping.instruct_static_header",
    footer: "instruct_grouping.instruct_static_footer",
  },
  {
    title: "Dynamic references (transient)",
    header: "instruct_grouping.instruct_volatile_header",
    footer: "instruct_grouping.instruct_volatile_footer",
  },
];

const SEED_UNIT = "instruct_grouping";

export interface PromptGroupingSectionProps {
  draft: DraftController;
}

export function PromptGroupingSection({ draft }: PromptGroupingSectionProps): ReactElement {
  const field = (leaf: string): { key: string; value: string } => {
    const key = configFieldKey(leaf);
    const raw = readConfigPath(draft.values.defaults, key);
    return { key, value: typeof raw === "string" ? raw : "" };
  };

  return (
    <Stack gap="sm" data-ui-section="prompt-grouping">
      <Text fw={600}>Prompt grouping (paired delimiters)</Text>
      <Text size="xs" c="dimmed">
        Wraps the four core prompt groups. Each side is independent: empty removes that delimiter,
        so headers-only or fully ungrouped prompts are valid. Appended references and chat history
        are never wrapped. This profile stores the full delimiters; reset restores the shipped
        text.
      </Text>
      {GROUPS.map((group) => (
        <Stack key={group.title} gap={6}>
          <Text size="sm" fw={500}>
            {group.title}
          </Text>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
            {[group.header, group.footer].map((leaf) => {
              const { key, value } = field(leaf);
              return (
                <OverrideField
                  key={leaf}
                  label={
                    <div data-ui-grouping-field={leaf}>
                      <TextInput
                        label={leaf.endsWith("_header") ? "Header" : "Footer"}
                        value={value}
                        spellCheck={false}
                        onChange={(event) => {
                          draft.setValue("defaults", key, event.currentTarget.value);
                        }}
                      />
                    </div>
                  }
                  ids={[SEED_UNIT]}
                  fields={{ [SEED_UNIT]: [key] }}
                  onReset={() => {
                    void draft.reload("defaults");
                  }}
                />
              );
            })}
          </SimpleGrid>
        </Stack>
      ))}
    </Stack>
  );
}
