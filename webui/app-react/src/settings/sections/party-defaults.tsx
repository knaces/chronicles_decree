// Party defaults (ui-editor-shell.md 9.2.5, D-170 5.5). The profile layer of
// the shared party form: structural party values, the two generation prompt
// sets, and the universe reaction pacing. Every field is a `defaults` channel
// leaf (`party.*`, `party_generation.*`, `universe_generation.*`), so a save
// writes this page's leaves only and a sibling page's root is untouched (A-18).
//
// Selects/checkbox/pacing show the server-resolved profile value from
// `GET /profile/effective` when the stored leaf is absent (the seeded party
// block does not materialize `trigger_mode`); prompt text stays the raw stored
// value, exactly like the Lit profile editor. Nothing here invents a default.

import type { ReactElement } from "react";
import {
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import type { DraftController } from "../../editor/draft-controller";
import { ErrorBlock } from "../../panels/state-blocks";
import { configFieldKey, readConfigPath } from "../channels/profile-config";

const PARTY_RESPONSE_OPTIONS = [
  { value: "grouped", label: "grouped (one call)" },
  { value: "individual", label: "individual (concurrent)" },
  { value: "individual-turn", label: "individual (turn based)" },
];

const TRIGGER_MODE_OPTIONS = [
  { value: "normal", label: "normal (independent triggers)" },
  { value: "sticky", label: "sticky toggled (onstage/offstage)" },
];

const SORT_OPTIONS = [
  { value: "position", label: "position" },
  { value: "random", label: "random" },
];

const DISPLAY_OPTIONS = [
  { value: "both", label: "both (panel + last reply)" },
  { value: "panel", label: "party panel" },
  { value: "last-reply", label: "last reply only" },
];

const UNIVERSE_RESPONSE_OPTIONS = [
  { value: "user", label: "user (inline, no extra call)" },
  { value: "grouped", label: "grouped (one call)" },
  { value: "individual", label: "individual (per member)" },
];

/** `GET /profile/effective`; only the resolved party layer is read here. */
interface EffectivePayload {
  party?: unknown;
}

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function boolOf(value: unknown): boolean | undefined {
  return typeof value === "boolean" ? value : undefined;
}

function intOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function stringsOf(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === "string")
    : [];
}

const PROMPT_DESCRIPTION = "Full profile value; empty disables this instruction.";

interface PromptFieldProps {
  /** Full `user.config` path, used as the stable field key. */
  name: string;
  label: string;
  description: string;
  value: string;
  onChange(value: string): void;
}

function PromptField({
  name,
  label,
  description,
  value,
  onChange,
}: PromptFieldProps): ReactElement {
  return (
    <div data-ui-defaults-field={name}>
      <Textarea
        label={label}
        description={description}
        value={value}
        autosize
        minRows={2}
        maxRows={10}
        spellCheck={false}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}

export interface PartyDefaultsSectionProps {
  draft: DraftController;
}

export function PartyDefaultsSection({ draft }: PartyDefaultsSectionProps): ReactElement {
  const effectiveQuery = useQuery<EffectivePayload>({
    queryKey: ["profile", "effective"],
    queryFn: () => apiJSON<EffectivePayload>("/profile/effective"),
  });

  const channel = recordOf(draft.values.defaults);
  const read = (path: string): unknown => readConfigPath(channel, configFieldKey(path));
  const set = (path: string, value: unknown): void => {
    draft.setValue("defaults", configFieldKey(path), value);
  };

  const effective = recordOf(effectiveQuery.data?.party);
  /**
   * The stored leaf wins; `/profile/effective` answers only when it is absent.
   * The resolved party layer nests the structural fields directly (`enabled`),
   * while this channel's leaf is rooted under the config domain (`party.enabled`).
   */
  const resolved = (path: string): unknown => {
    const stored = read(path);
    if (stored !== undefined) return stored;
    return readConfigPath(effective, path.startsWith("party.") ? path.slice("party.".length) : path);
  };

  if (effectiveQuery.isError) {
    return (
      <ErrorBlock
        title="Party defaults unavailable"
        message={
          effectiveQuery.error instanceof Error && effectiveQuery.error.message !== ""
            ? effectiveQuery.error.message
            : "The effective profile settings could not be read."
        }
        retry={() => {
          void effectiveQuery.refetch();
        }}
      />
    );
  }
  if (effectiveQuery.data === undefined) {
    return (
      <Text size="sm" c="dimmed">
        Loading profile defaults...
      </Text>
    );
  }

  const pacingSelect = stringsOf(
    readConfigPath(effective, "universe_generation.party.pacing.select"),
  );
  const pacingIndex =
    intOf(read("universe_generation.party.pacing.index")) ??
    intOf(readConfigPath(effective, "universe_generation.party.pacing.index"));
  const pacing = pacingIndex === undefined ? null : String(pacingIndex);

  return (
    <Stack gap="lg" data-ui-section="party-defaults">
      <Stack gap="sm">
        <Text fw={600}>Party behaviour</Text>
        <Switch
          label="Party enabled"
          description="Turns the party turn engine on for new chats. Members still speak only when their triggers fire."
          checked={boolOf(resolved("party.enabled")) === true}
          data-ui-defaults-field="party.enabled"
          onChange={(event) => set("party.enabled", event.currentTarget.checked)}
        />
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <Select
            label="Party response method"
            description="Grouped asks once and parses <turn> blocks; individual calls each triggered member concurrently; individual-turn picks one triggered member per round."
            data={PARTY_RESPONSE_OPTIONS}
            value={textOf(resolved("party.party_response")) || null}
            allowDeselect={false}
            data-ui-defaults-field="party.party_response"
            onChange={(value) => {
              if (value !== null) set("party.party_response", value);
            }}
          />
          <Select
            label="Trigger mode"
            description="Normal keeps every trigger independent. Sticky makes onstage/offstage a scene state: keyword matches bring a member back onstage, and turn-counter/probability triggers fire only while the member is onstage."
            data={TRIGGER_MODE_OPTIONS}
            value={textOf(resolved("party.trigger_mode")) || null}
            allowDeselect={false}
            data-ui-defaults-field="party.trigger_mode"
            onChange={(value) => {
              if (value !== null) set("party.trigger_mode", value);
            }}
          />
          <Select
            label="Sort"
            description="Order selected members speak in: roster position or a random order each round."
            data={SORT_OPTIONS}
            value={textOf(resolved("party.sort")) || null}
            allowDeselect={false}
            data-ui-defaults-field="party.sort"
            onChange={(value) => {
              if (value !== null) set("party.sort", value);
            }}
          />
          <Select
            label="Party text shown in"
            description="Where party turns render: the tail carousels, the party panel, or both."
            data={DISPLAY_OPTIONS}
            value={textOf(resolved("party.display")) || null}
            allowDeselect={false}
            data-ui-defaults-field="party.display"
            onChange={(value) => {
              if (value !== null) set("party.display", value);
            }}
          />
          <NumberInput
            label="Chain limit"
            description="Maximum party members that may speak in one round (1-32)."
            min={1}
            max={32}
            value={intOf(resolved("party.chain_limit")) ?? ""}
            data-ui-defaults-field="party.chain_limit"
            onChange={(value) => {
              if (value === "") return;
              const next = typeof value === "number" ? value : Number(value);
              if (Number.isFinite(next)) set("party.chain_limit", next);
            }}
          />
          <Select
            label="Universe response method"
            description="user writes the scene reply itself with party turns inline (no extra call); grouped makes one reaction call; individual makes one call per party message."
            data={UNIVERSE_RESPONSE_OPTIONS}
            value={textOf(resolved("party.universe_response")) || null}
            allowDeselect={false}
            data-ui-defaults-field="party.universe_response"
            onChange={(value) => {
              if (value !== null) set("party.universe_response", value);
            }}
          />
        </SimpleGrid>
      </Stack>

      <Stack gap="sm">
        <Text fw={600}>Party generation instructions</Text>
        <Text size="xs" c="dimmed">
          Sticky variants replace the top instruction when trigger mode is sticky. The piggyback
          post reinforces the turn format when the cached universe prefix pushes the top
          instruction down.
        </Text>
        <PromptField
          name="party_generation.single"
          label="Single instruction"
          description={PROMPT_DESCRIPTION}
          value={textOf(read("party_generation.single"))}
          onChange={(value) => set("party_generation.single", value)}
        />
        <PromptField
          name="party_generation.single_sticky"
          label="Single sticky instruction"
          description={PROMPT_DESCRIPTION}
          value={textOf(read("party_generation.single_sticky"))}
          onChange={(value) => set("party_generation.single_sticky", value)}
        />
        <PromptField
          name="party_generation.group"
          label="Group instruction"
          description={PROMPT_DESCRIPTION}
          value={textOf(read("party_generation.group"))}
          onChange={(value) => set("party_generation.group", value)}
        />
        <PromptField
          name="party_generation.group_sticky"
          label="Group sticky instruction"
          description={PROMPT_DESCRIPTION}
          value={textOf(read("party_generation.group_sticky"))}
          onChange={(value) => set("party_generation.group_sticky", value)}
        />
        <PromptField
          name="party_generation.post_instruct"
          label="Post instruction"
          description={PROMPT_DESCRIPTION}
          value={textOf(read("party_generation.post_instruct"))}
          onChange={(value) => set("party_generation.post_instruct", value)}
        />
        <PromptField
          name="party_generation.post_instruct_piggyback"
          label="Piggyback post instruction"
          description={PROMPT_DESCRIPTION}
          value={textOf(read("party_generation.post_instruct_piggyback"))}
          onChange={(value) => set("party_generation.post_instruct_piggyback", value)}
        />
      </Stack>

      <Stack gap="sm">
        <Text fw={600}>Universe instructions</Text>
        <Text size="xs" c="dimmed">
          Extra universe reaction calls after party replies. The user method writes the scene
          reply itself, so connection and pacing only apply to grouped/individual reactions.
        </Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <PromptField
            name="universe_generation.user.header"
            label="User reply header"
            description={PROMPT_DESCRIPTION}
            value={textOf(read("universe_generation.user.header"))}
            onChange={(value) => set("universe_generation.user.header", value)}
          />
          <PromptField
            name="universe_generation.user.footer"
            label="User reply footer"
            description={PROMPT_DESCRIPTION}
            value={textOf(read("universe_generation.user.footer"))}
            onChange={(value) => set("universe_generation.user.footer", value)}
          />
        </SimpleGrid>
        <PromptField
          name="universe_generation.user.final_instruct"
          label="User reply final instruction"
          description="Full profile value; empty disables the <preplan> anchor."
          value={textOf(read("universe_generation.user.final_instruct"))}
          onChange={(value) => set("universe_generation.user.final_instruct", value)}
        />
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="md">
          <Select
            label="Party reaction pacing"
            description="Pacing instruction inserted before grouped or individual reaction prompts; it is skipped for the inline user method."
            data={pacingSelect.map((option, index) => ({
              value: String(index),
              label: option,
            }))}
            value={pacingSelect.length > 0 ? pacing : null}
            allowDeselect={false}
            data-ui-defaults-field="universe_generation.party.pacing.index"
            onChange={(value) => {
              if (value === null) return;
              const index = Number(value);
              if (Number.isFinite(index)) {
                set("universe_generation.party.pacing.index", index);
              }
            }}
          />
          <PromptField
            name="universe_generation.party.header"
            label="Party reaction header"
            description={PROMPT_DESCRIPTION}
            value={textOf(read("universe_generation.party.header"))}
            onChange={(value) => set("universe_generation.party.header", value)}
          />
          <PromptField
            name="universe_generation.party.footer"
            label="Party reaction footer"
            description={PROMPT_DESCRIPTION}
            value={textOf(read("universe_generation.party.footer"))}
            onChange={(value) => set("universe_generation.party.footer", value)}
          />
          <PromptField
            name="universe_generation.party.post_instruct"
            label="Party reaction post instruction"
            description={PROMPT_DESCRIPTION}
            value={textOf(read("universe_generation.party.post_instruct"))}
            onChange={(value) => set("universe_generation.party.post_instruct", value)}
          />
        </SimpleGrid>
        <PromptField
          name="universe_generation.party.final_instruct"
          label="Party reaction final instruction"
          description="Full profile value; empty disables the <preplan> anchor."
          value={textOf(read("universe_generation.party.final_instruct"))}
          onChange={(value) => set("universe_generation.party.final_instruct", value)}
        />
      </Stack>
    </Stack>
  );
}
