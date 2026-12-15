// Guided scenario kind (ui-collections-guided.md 9.2): brief references plus
// the 1-4 count that starts N independent requests. The lore/cast toggles and
// the sampled examples are part of the frozen request payload, so preview and
// generation send exactly the same reference block.

import { NumberInput, Group, Stack, Switch, Text, Button } from "@mantine/core";
import { guidedStore } from "../store";
import { GUIDED_EXAMPLE_LIMIT, sampleScenarios } from "../engine/sources";
import type { GuidedKindFieldsProps, GuidedKindModule } from "../inputs-pane";

function clampCount(value: number | string): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return 1;
  return Math.max(1, Math.min(4, Math.round(numeric)));
}

function GuidedScenarioFields({ sessionKey, inputs, draft }: GuidedKindFieldsProps) {
  const card = draft.universe;
  const loreCount = Object.keys(card?.lorebook ?? {}).length;
  const castCount = card?.characters?.length ?? 0;
  const examples = inputs.refs.examples ?? [];
  const refs = inputs.refs;

  return (
    <Stack gap="xs" style={{ minWidth: 0 }} data-guided-scenario-fields>
      {card === undefined ? (
        <Text size="xs" c="orange">
          No universe draft context: scenarios are generated without a shell to base them on.
        </Text>
      ) : null}
      <Group gap="md" wrap="wrap">
        <Switch
          size="xs"
          label={`Include lore (${loreCount})`}
          checked={refs.includeLore === true}
          disabled={loreCount === 0}
          onChange={(event) =>
            guidedStore.setInputs(sessionKey, {
              refs: { ...refs, includeLore: event.currentTarget.checked },
            })
          }
        />
        <Switch
          size="xs"
          label={`Include characters (${castCount})`}
          checked={refs.includeCharacters === true}
          disabled={castCount === 0}
          onChange={(event) =>
            guidedStore.setInputs(sessionKey, {
              refs: { ...refs, includeCharacters: event.currentTarget.checked },
            })
          }
        />
        <NumberInput
          size="xs"
          label="Count"
          min={1}
          max={4}
          allowDecimal={false}
          value={inputs.count}
          onChange={(value) => guidedStore.setInputs(sessionKey, { count: clampCount(value) })}
          style={{ width: 90 }}
          data-guided-count
        />
      </Group>
      <Group gap="xs" wrap="wrap" align="center">
        <Text size="xs" c="dimmed">
          {`Examples from this universe (up to ${GUIDED_EXAMPLE_LIMIT}): ${examples.length}`}
        </Text>
        <Button
          size="compact-xs"
          variant="default"
          data-guided-reroll
          disabled={(card?.scenarios?.length ?? 0) === 0}
          onClick={() =>
            guidedStore.setInputs(sessionKey, {
              refs: {
                ...refs,
                examples: sampleScenarios(card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT),
              },
            })
          }
        >
          Reroll
        </Button>
      </Group>
    </Stack>
  );
}

/** The scenario step: brief, references, and the 1-4 independent requests. */
export const guidedScenarioKind: GuidedKindModule = {
  brief: {
    label: "Brief",
    placeholder:
      "A quiet late-night arrival: the harbor is fogged in, the keeper is missing, and the regulars are deciding whether to open the doors.",
  },
  Fields: GuidedScenarioFields,
  reason: ({ inputs, draft }) => {
    if (draft.universe === undefined) {
      return "Nothing to base a scenario on; open guided from a universe draft.";
    }
    return inputs.brief.trim() === "" ? "Describe the scenario you want." : null;
  },
};
