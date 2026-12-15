// Guided greeting kind (ui-collections-guided.md 9.2): an optional brief plus
// the scenario selector. Generation requires an accepted scenario result, and
// the selector defaults to the first accepted one, so the greeting set always
// targets a scenario the user has already reviewed.

import { Group, Select, Stack, Switch, Text } from "@mantine/core";
import { guidedStore } from "../store";
import { cloneScenario } from "../engine/sources";
import type { GuidedKindFieldsProps, GuidedKindModule } from "../inputs-pane";

function GuidedGreetingFields({ sessionKey, inputs, scenarios }: GuidedKindFieldsProps) {
  const refs = inputs.refs;
  const chosen =
    scenarios.find((scenario) => scenario.name === refs.scenario?.name) ?? scenarios[0];
  const existing = refs.existing ?? chosen?.first_messages ?? [];

  return (
    <Stack gap="xs" style={{ minWidth: 0 }} data-guided-greeting-fields>
      <Select
        size="xs"
        label="Scenario"
        placeholder={scenarios.length === 0 ? "No accepted scenario yet" : "Choose a scenario"}
        data={scenarios.map((scenario) => ({
          value: scenario.name,
          label: scenario.name || "(unnamed scenario)",
        }))}
        value={chosen === undefined ? null : chosen.name}
        disabled={scenarios.length === 0}
        allowDeselect={false}
        onChange={(value) => {
          const next = scenarios.find((scenario) => scenario.name === value);
          if (!next) return;
          guidedStore.setInputs(sessionKey, { refs: { ...refs, scenario: cloneScenario(next) } });
        }}
        data-guided-scenario-select
      />
      {scenarios.length === 0 ? (
        <Text size="xs" c="orange">
          Accept a scenario in this window before drafting greetings.
        </Text>
      ) : null}
      <Group gap="md" wrap="wrap">
        <Switch
          size="xs"
          label="Include lore"
          checked={refs.includeLore === true}
          onChange={(event) =>
            guidedStore.setInputs(sessionKey, {
              refs: { ...refs, includeLore: event.currentTarget.checked },
            })
          }
        />
        <Switch
          size="xs"
          label="Include characters"
          checked={refs.includeCharacters === true}
          onChange={(event) =>
            guidedStore.setInputs(sessionKey, {
              refs: { ...refs, includeCharacters: event.currentTarget.checked },
            })
          }
        />
      </Group>
      <Text size="xs" c="dimmed">
        {`Existing greetings sent as angles to avoid: ${existing.length}`}
      </Text>
    </Stack>
  );
}

/** The greeting step: scenario selector, references, optional brief. */
export const guidedGreetingKind: GuidedKindModule = {
  brief: {
    label: "Brief (optional)",
    placeholder:
      "Late-night arrival; the keeper is missing and the regulars are deciding whether to open the doors.",
  },
  Fields: GuidedGreetingFields,
  reason: ({ scenarios }) =>
    scenarios.length === 0 ? "Accept a scenario in this window before drafting greetings." : null,
};
