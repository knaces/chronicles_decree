// Party tab (ui-remaining-surfaces.md 13 P5.5 contract row 11, D-5a-7). The
// chat party override, ported from the Lit panel form (`party-settings-form.ts`)
// and the shared draft/patch helpers (`state/party.ts`): General, Party
// generation, and Universe generation, with the two instruction sets collapsed.
//
// Chat mode differs from the profile editor in three ways the comments keep
// explicit:
// - the connection pickers appear here (profile role defaults own the profile
//   pair), and one picker writes `party_response_connection` +
//   `party_generation_connection` together; `-1` inherits the profile pair and
//   `0` is the chat connection;
// - generation text boxes hold the chat's own append, so they start empty and
//   their placeholder names the rule, not the inherited text;
// - there are no per-field resets: one Save sends the whole block, and `clear`
//   is used only for the inherited connection pair (legacy parity).
//
// Every edit is a `draft.setValue` on the Party channel; the footer's one Save
// is the only writer.

import type { ReactElement } from "react";
import { useMemo } from "react";
import {
  Accordion,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  Title,
} from "@mantine/core";
import type { ChatTabProps } from "./chat-tab-map";
import {
  useChatSettingsConnections,
  useChatSettingsSession,
} from "./chat-settings-queries";
import {
  CHAIN_LIMIT_MAX,
  CHAIN_LIMIT_MIN,
  INHERIT_CONNECTION,
  PARTY_CHANNEL,
  partyPacingOptions,
} from "./channels/party";
import type { PartyValue } from "./channels/party";

const APPEND_HINT = "Appends to the base and profile text; an empty box appends nothing.";

const TRIGGER_MODE_OPTIONS = [
  { value: "normal", label: "normal (independent triggers)" },
  { value: "sticky", label: "sticky toggled (onstage/offstage)" },
];

const DISPLAY_OPTIONS = [
  { value: "both", label: "both (panel + last reply)" },
  { value: "panel", label: "party panel" },
  { value: "last-reply", label: "last reply only" },
];

const SORT_OPTIONS = [
  { value: "position", label: "position" },
  { value: "random", label: "random" },
];

const PARTY_RESPONSE_OPTIONS = [
  { value: "grouped", label: "grouped (one call)" },
  { value: "individual", label: "individual (concurrent)" },
  { value: "individual-turn", label: "individual (turn based)" },
];

const UNIVERSE_RESPONSE_OPTIONS = [
  { value: "user", label: "user (inline, no extra call)" },
  { value: "grouped", label: "grouped (one call)" },
  { value: "individual", label: "individual (per member)" },
];

interface PromptFieldProps {
  field: keyof PartyValue;
  label: string;
  value: string;
  onChange(next: string): void;
}

/** One append box; `data-ui-chat-field` is the per-field hook. */
function PromptField({ field, label, value, onChange }: PromptFieldProps): ReactElement {
  return (
    <div data-ui-chat-field={field}>
      <Textarea
        label={label}
        description={APPEND_HINT}
        autosize
        minRows={2}
        maxRows={10}
        spellCheck={false}
        placeholder="append on top of base/profile"
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
    </div>
  );
}

export function PartyTab({ chatId, draft }: ChatTabProps): ReactElement | null {
  const value = draft.values[PARTY_CHANNEL] as PartyValue | undefined;
  const session = useChatSettingsSession(chatId);
  const connections = useChatSettingsConnections();
  const pacing = useMemo(() => partyPacingOptions(session.data), [session.data]);

  if (value === undefined) return null;

  const errors = draft.fieldErrors[PARTY_CHANNEL] ?? {};
  const set = <K extends keyof PartyValue>(key: K, next: PartyValue[K]): void => {
    draft.setValue(PARTY_CHANNEL, String(key), next);
  };

  const connectionOptions = (connections.data ?? []).map((option) => ({
    value: String(option.id),
    label: option.name,
  }));

  return (
    <Stack gap="md" data-ui-chat-tab="party">
      <Stack gap="xs" data-ui-party-section="general">
        <Title order={5}>General</Title>
        <Switch
          size="sm"
          label="party enabled"
          description="Turns the party turn engine on for this chat. Members still speak only when their triggers fire."
          checked={value.enabled}
          onChange={(event) => set("enabled", event.currentTarget.checked)}
          data-ui-chat-field="enabled"
        />
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <Select
            label="trigger mode"
            description="Normal keeps every trigger independent. Sticky makes onstage/offstage a scene state: keyword matches bring a member back onstage, and turn-counter/probability triggers fire only while the member is onstage."
            size="sm"
            data={TRIGGER_MODE_OPTIONS}
            value={value.trigger_mode}
            allowDeselect={false}
            error={errors.trigger_mode}
            onChange={(next) => {
              if (next !== null) set("trigger_mode", next);
            }}
            data-ui-chat-field="trigger_mode"
          />
          <Select
            label="party text shown in"
            description="Where party turns render: the tail carousels, the party panel, or both."
            size="sm"
            data={DISPLAY_OPTIONS}
            value={value.display}
            allowDeselect={false}
            error={errors.display}
            onChange={(next) => {
              if (next !== null) set("display", next);
            }}
            data-ui-chat-field="display"
          />
          <Select
            label="sort"
            description="Order selected members speak in: roster position or a random order each round."
            size="sm"
            data={SORT_OPTIONS}
            value={value.sort}
            allowDeselect={false}
            error={errors.sort}
            onChange={(next) => {
              if (next !== null) set("sort", next);
            }}
            data-ui-chat-field="sort"
          />
        </SimpleGrid>
      </Stack>

      <Stack gap="xs" data-ui-party-section="party_generation">
        <Title order={5}>Party generation</Title>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <Select
            label="connection"
            description="Connection used for party replies. One connection covers both single and grouped calls; the method only changes how the model is asked."
            size="sm"
            data={[
              { value: String(INHERIT_CONNECTION), label: "inherit profile" },
              { value: "0", label: "chat connection" },
              ...connectionOptions,
            ]}
            value={String(value.generation_connection)}
            allowDeselect={false}
            searchable
            nothingFoundMessage="No matching connection"
            error={errors.generation_connection}
            onChange={(next) => {
              if (next !== null) set("generation_connection", Number(next));
            }}
            data-ui-chat-field="generation_connection"
          />
          <Select
            label="method"
            description="Grouped asks once and parses <turn> blocks; individual calls each triggered member concurrently; individual-turn picks one triggered member per round."
            size="sm"
            data={PARTY_RESPONSE_OPTIONS}
            value={value.party_response}
            allowDeselect={false}
            error={errors.party_response}
            onChange={(next) => {
              if (next !== null) set("party_response", next);
            }}
            data-ui-chat-field="party_response"
          />
          <NumberInput
            label="chain limit"
            description="Maximum party members that may speak in one round (1-32)."
            size="sm"
            min={CHAIN_LIMIT_MIN}
            max={CHAIN_LIMIT_MAX}
            allowDecimal={false}
            allowNegative={false}
            clampBehavior="blur"
            value={value.chain_limit}
            error={errors.chain_limit}
            onChange={(next) => {
              if (typeof next === "number" && Number.isFinite(next)) set("chain_limit", next);
            }}
            data-ui-chat-field="chain_limit"
          />
        </SimpleGrid>
        <Text size="xs" c="dimmed">
          One connection covers both single and grouped party calls; the method only changes how
          the model is asked for them.
        </Text>
        <Accordion variant="separated" chevronPosition="left" keepMounted>
          <Accordion.Item value="party-generation-instructions">
            <Accordion.Control>Instruction sets</Accordion.Control>
            <Accordion.Panel>
              <Stack gap="xs">
                <PromptField
                  field="single"
                  label="single instruction"
                  value={value.single}
                  onChange={(next) => set("single", next)}
                />
                <PromptField
                  field="single_sticky"
                  label="single sticky instruction"
                  value={value.single_sticky}
                  onChange={(next) => set("single_sticky", next)}
                />
                <PromptField
                  field="group"
                  label="group instruction"
                  value={value.group}
                  onChange={(next) => set("group", next)}
                />
                <PromptField
                  field="group_sticky"
                  label="group sticky instruction"
                  value={value.group_sticky}
                  onChange={(next) => set("group_sticky", next)}
                />
                <PromptField
                  field="party_post"
                  label="post instruction"
                  value={value.party_post}
                  onChange={(next) => set("party_post", next)}
                />
                <PromptField
                  field="party_post_piggyback"
                  label="piggyback post instruction"
                  value={value.party_post_piggyback}
                  onChange={(next) => set("party_post_piggyback", next)}
                />
                <Text size="xs" c="dimmed">
                  Sticky variants replace the top instruction when trigger mode is sticky. The
                  piggyback post reinforces the turn format when the cached universe prefix pushes
                  the top instruction down.
                </Text>
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      </Stack>

      <Stack gap="xs" data-ui-party-section="universe_generation">
        <Title order={5}>Universe generation</Title>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <Select
            label="connection"
            description="Optional connection override for universe reaction calls. Inherit uses the chat connection, which keeps the prompt cache warm."
            size="sm"
            data={[
              { value: "0", label: "inherit chat connection" },
              ...connectionOptions,
            ]}
            value={String(value.universe_party_connection)}
            allowDeselect={false}
            searchable
            nothingFoundMessage="No matching connection"
            error={errors.universe_party_connection}
            onChange={(next) => {
              if (next !== null) set("universe_party_connection", Number(next));
            }}
            data-ui-chat-field="universe_party_connection"
          />
          <Select
            label="method"
            description="user writes the scene reply itself with party turns inline (no extra call); grouped makes one reaction call; individual makes one call per party message."
            size="sm"
            data={UNIVERSE_RESPONSE_OPTIONS}
            value={value.universe_response}
            allowDeselect={false}
            error={errors.universe_response}
            onChange={(next) => {
              if (next !== null) set("universe_response", next);
            }}
            data-ui-chat-field="universe_response"
          />
          <Select
            label="pacing"
            description="Pacing instruction inserted before grouped or individual reaction prompts; it is skipped for the inline user method."
            size="sm"
            data={pacing.map((option, index) => ({ value: String(index), label: option }))}
            value={pacing.length === 0 ? null : String(value.pacing_index)}
            disabled={pacing.length === 0}
            placeholder={pacing.length === 0 ? "no pacing options" : undefined}
            allowDeselect={false}
            error={errors.pacing_index}
            onChange={(next) => {
              if (next === null) return;
              const index = Number(next);
              if (Number.isFinite(index)) set("pacing_index", index);
            }}
            data-ui-chat-field="pacing_index"
          />
        </SimpleGrid>
        <Text size="xs" c="dimmed">
          Extra universe reaction calls after party replies. The user method writes the scene
          reply itself, so the connection and pacing only apply to grouped/individual reactions.
        </Text>
        <Accordion variant="separated" chevronPosition="left" keepMounted>
          <Accordion.Item value="universe-generation-instructions">
            <Accordion.Control>Instruction sets</Accordion.Control>
            <Accordion.Panel>
              <Stack gap="xs">
                <Text fw={600} size="xs">
                  user reply (main scene)
                </Text>
                <PromptField
                  field="user_header"
                  label="header"
                  value={value.user_header}
                  onChange={(next) => set("user_header", next)}
                />
                <PromptField
                  field="user_footer"
                  label="footer"
                  value={value.user_footer}
                  onChange={(next) => set("user_footer", next)}
                />
                <PromptField
                  field="user_final"
                  label="final instruction"
                  value={value.user_final}
                  onChange={(next) => set("user_final", next)}
                />
                <Text fw={600} size="xs">
                  party reaction (separate universe to party calls)
                </Text>
                <PromptField
                  field="party_header"
                  label="header"
                  value={value.party_header}
                  onChange={(next) => set("party_header", next)}
                />
                <PromptField
                  field="party_footer"
                  label="footer"
                  value={value.party_footer}
                  onChange={(next) => set("party_footer", next)}
                />
                <PromptField
                  field="party_final"
                  label="final instruction"
                  value={value.party_final}
                  onChange={(next) => set("party_final", next)}
                />
                <PromptField
                  field="party_post_instruct"
                  label="post instruction"
                  value={value.party_post_instruct}
                  onChange={(next) => set("party_post_instruct", next)}
                />
              </Stack>
            </Accordion.Panel>
          </Accordion.Item>
        </Accordion>
      </Stack>
    </Stack>
  );
}
