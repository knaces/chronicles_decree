// Universe General section (ui-collections-guided.md 6.7, Lit
// `universe-editor.ts` + `universe-rules-views.ts` + `scenario-fields.ts`). One
// form body with the card fields, instruction sets, post-instruction sets, and
// scenarios; the Form/JSON switch is a segmented control inside General, never
// a second tab strip. JSON mode edits the three raw arrays.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  ActionIcon,
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  SegmentedControl,
  Stack,
  TagsInput,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import {
  IconArrowDown,
  IconArrowUp,
  IconChevronDown,
  IconChevronRight,
  IconPlus,
  IconSparkles,
  IconTrash,
} from "@tabler/icons-react";
import type { InstructionSet, UniverseCard, UniverseScenario } from "../../../../api/entities";
import { displayName } from "../../../../collections/identity";
import type { DraftController } from "../../../../editor/draft-controller";
import { ChangeMarker, useFieldChanged } from "../../../shared/change-marker";
import { useGuidedMark } from "../../../../guided/origin";
import type { GuidedKind } from "../../../../guided/types";
import { blankInstructionSet, blankScenarioSet, moveItem, removeItem } from "../payload";
import type { CardJsonText } from "../payload";
import { ScopeField, scopeSummary } from "../scope";

/** Form or raw JSON for the three card arrays. */
export type FormJsonMode = "form" | "json";

/** Everything the General section binds and emits. */
export interface GeneralSectionProps {
  value: UniverseCard;
  patch(patch: Partial<UniverseCard>): void;
  draft: DraftController;
  channelId: string;
  surfaceId: string;
  existing: boolean;
  created?: string;
  tagOptions: readonly string[];
  mode: FormJsonMode;
  jsonText: CardJsonText;
  jsonError: string | null;
  onModeChange(mode: FormJsonMode): void;
  onJsonTextChange(field: keyof CardJsonText, text: string): void;
  guidedAvailable: boolean;
  onLaunchGuided(kind: GuidedKind, scenarioIndex?: number): void;
}

interface RuleCardChromeProps {
  open: boolean;
  onToggle(): void;
  title: string;
  summary: string;
  children?: ReactElement;
}

function RuleCardChrome({
  open,
  onToggle,
  title,
  summary,
  children,
}: RuleCardChromeProps): ReactElement {
  return (
    <Group gap="xs" wrap="nowrap" align="center">
      <ActionIcon
        aria-label={open ? `Collapse ${title}` : `Expand ${title}`}
        variant="subtle"
        size="sm"
        onClick={onToggle}
      >
        {open ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
      </ActionIcon>
      <Text size="sm" style={{ flex: "1 1 auto" }} truncate>
        {title}
      </Text>
      <Badge size="xs" variant="light">
        {summary}
      </Badge>
      {children}
    </Group>
  );
}

interface InstructionRuleCardProps {
  kind: "instructions" | "post_instructions";
  index: number;
  count: number;
  item: InstructionSet;
  draft: DraftController;
  channelId: string;
  onPatch(patch: Partial<InstructionSet>): void;
  onMove(delta: number): void;
  onRemove(): void;
}

function InstructionRuleCard({
  kind,
  index,
  count,
  item,
  draft,
  channelId,
  onPatch,
  onMove,
  onRemove,
}: InstructionRuleCardProps): ReactElement {
  const [open, setOpen] = useState(true);
  const changed = useFieldChanged(draft, channelId, `${kind}.${index}`);
  const required = item.required === true;
  return (
    <div
      data-ui-instruction-rule={`${kind}:${index}`}
      style={{
        border: "1px solid var(--ui-border)",
        borderRadius: "var(--ui-radius-sm)",
        padding: "var(--ui-space-2)",
        display: "grid",
        gap: "var(--ui-space-2)",
      }}
    >
      <Group gap="xs" wrap="nowrap" align="flex-end">
        <ChangeMarker changed={changed} />
        <div style={{ flex: "1 1 auto", minWidth: 0 }}>
          <RuleCardChrome
            open={open}
            onToggle={() => setOpen((current) => !current)}
            title={item.name?.trim() || `${kind === "instructions" ? "instruction" : "post instruction"} ${index + 1}`}
            summary={scopeSummary(item.scope)}
          />
        </div>
        <Group gap={2} wrap="nowrap">
          <ActionIcon
            aria-label="Move up"
            variant="subtle"
            size="sm"
            disabled={index === 0}
            onClick={() => onMove(-1)}
          >
            <IconArrowUp size={14} />
          </ActionIcon>
          <ActionIcon
            aria-label="Move down"
            variant="subtle"
            size="sm"
            disabled={index >= count - 1}
            onClick={() => onMove(1)}
          >
            <IconArrowDown size={14} />
          </ActionIcon>
          <ActionIcon aria-label="Remove rule" variant="subtle" color="red" size="sm" onClick={onRemove}>
            <IconTrash size={14} />
          </ActionIcon>
        </Group>
      </Group>
      {open ? (
        <Stack gap="xs">
          <Group gap="xs" grow>
            <TextInput
              size="xs"
              label="rule name"
              value={item.name ?? ""}
              onChange={(event) => onPatch({ name: event.currentTarget.value })}
              data-ui-rule-name
            />
            <TextInput
              size="xs"
              label="note / summary"
              value={item.note ?? ""}
              onChange={(event) => onPatch({ note: event.currentTarget.value })}
            />
          </Group>
          <Group gap="md" wrap="wrap">
            <Checkbox
              size="xs"
              label="required (always on)"
              checked={required}
              onChange={(event) => onPatch({ required: event.currentTarget.checked })}
            />
            <Checkbox
              size="xs"
              label="default toggle"
              checked={item.default_toggle ?? false}
              disabled={required}
              onChange={(event) => onPatch({ default_toggle: event.currentTarget.checked })}
            />
          </Group>
          <ScopeField
            value={item.scope}
            onChange={(next) => onPatch({ scope: next })}
            label="scope"
            help="Required stays always-on within the selected surfaces."
          />
          <Textarea
            size="xs"
            label="instruction"
            autosize
            minRows={3}
            value={item.instructions ?? ""}
            onChange={(event) => onPatch({ instructions: event.currentTarget.value })}
            data-ui-rule-instructions
          />
        </Stack>
      ) : null}
    </div>
  );
}

interface ScenarioRuleCardProps {
  index: number;
  count: number;
  item: UniverseScenario;
  draft: DraftController;
  channelId: string;
  guidedAvailable: boolean;
  onPatch(patch: Partial<UniverseScenario>): void;
  onMove(delta: number): void;
  onRemove(): void;
  onGuidedGreetings(index: number): void;
}

function ScenarioRuleCard({
  index,
  count,
  item,
  draft,
  channelId,
  guidedAvailable,
  onPatch,
  onMove,
  onRemove,
  onGuidedGreetings,
}: ScenarioRuleCardProps): ReactElement {
  const [open, setOpen] = useState(true);
  const changed = useFieldChanged(draft, channelId, `scenarios.${index}`);
  const messages = item.first_messages ?? [];
  return (
    <div
      data-ui-scenario-rule={index}
      style={{
        border: "1px solid var(--ui-border)",
        borderRadius: "var(--ui-radius-sm)",
        padding: "var(--ui-space-2)",
        display: "grid",
        gap: "var(--ui-space-2)",
      }}
    >
      <Group gap="xs" wrap="nowrap" align="center">
        <ChangeMarker changed={changed} />
        <div style={{ flex: "1 1 auto", minWidth: 0 }}>
          <RuleCardChrome
            open={open}
            onToggle={() => setOpen((current) => !current)}
            title={item.name?.trim() || `scenario ${index + 1}`}
            summary={scopeSummary(item.scope)}
          />
        </div>
        <Button
          size="compact-xs"
          variant="subtle"
          leftSection={<IconSparkles size={13} />}
          disabled={!guidedAvailable}
          title={guidedAvailable ? "Draft greetings for this scenario" : "Guided is unavailable"}
          onClick={() => onGuidedGreetings(index)}
          data-ui-guided-greeting={index}
        >
          Greetings
        </Button>
        <Group gap={2} wrap="nowrap">
          <ActionIcon
            aria-label="Move scenario up"
            variant="subtle"
            size="sm"
            disabled={index === 0}
            onClick={() => onMove(-1)}
          >
            <IconArrowUp size={14} />
          </ActionIcon>
          <ActionIcon
            aria-label="Move scenario down"
            variant="subtle"
            size="sm"
            disabled={index >= count - 1}
            onClick={() => onMove(1)}
          >
            <IconArrowDown size={14} />
          </ActionIcon>
          <ActionIcon
            aria-label="Remove scenario"
            variant="subtle"
            color="red"
            size="sm"
            onClick={onRemove}
          >
            <IconTrash size={14} />
          </ActionIcon>
        </Group>
      </Group>
      {open ? (
        <Stack gap="xs">
          <Group gap="xs" grow>
            <TextInput
              size="xs"
              label="scenario name"
              value={item.name ?? ""}
              onChange={(event) => onPatch({ name: event.currentTarget.value })}
              data-ui-scenario-name
            />
            <TextInput
              size="xs"
              label="note (meta only)"
              value={item.note ?? ""}
              onChange={(event) => onPatch({ note: event.currentTarget.value })}
            />
          </Group>
          <Textarea
            size="xs"
            label="instruction"
            autosize
            minRows={2}
            value={item.instruction ?? ""}
            onChange={(event) => onPatch({ instruction: event.currentTarget.value })}
          />
          <Textarea
            size="xs"
            label="post instruction (scenario tail)"
            autosize
            minRows={2}
            value={item.post_instruction ?? ""}
            onChange={(event) => onPatch({ post_instruction: event.currentTarget.value })}
          />
          <ScopeField
            value={item.scope}
            onChange={(next) => onPatch({ scope: next })}
            label="scope"
            help="Which surfaces this scenario's instruction and post instruction apply to."
          />
          <Textarea
            size="xs"
            label="image style"
            autosize
            minRows={1}
            value={item.image_style ?? ""}
            onChange={(event) => onPatch({ image_style: event.currentTarget.value })}
          />
          <Stack gap={4}>
            <Group gap="xs">
              <Text size="xs" c="dimmed" style={{ flex: "1 1 auto" }}>
                first messages (greetings)
              </Text>
              <Badge size="xs" variant="light">
                {messages.length}
              </Badge>
            </Group>
            {messages.map((message, messageIndex) => (
              <Group key={messageIndex} gap="xs" wrap="nowrap" align="flex-start">
                <Textarea
                  size="xs"
                  autosize
                  minRows={1}
                  style={{ flex: "1 1 auto", minWidth: 0 }}
                  value={message}
                  placeholder={`greeting ${messageIndex + 1}`}
                  onChange={(event) => {
                    const next = [...messages];
                    next[messageIndex] = event.currentTarget.value;
                    onPatch({ first_messages: next });
                  }}
                />
                <ActionIcon
                  aria-label="Remove greeting"
                  variant="subtle"
                  color="red"
                  size="sm"
                  onClick={() =>
                    onPatch({ first_messages: removeItem(messages, messageIndex) })
                  }
                >
                  <IconTrash size={14} />
                </ActionIcon>
              </Group>
            ))}
            <Group>
              <Button
                size="compact-xs"
                variant="subtle"
                leftSection={<IconPlus size={13} />}
                onClick={() => onPatch({ first_messages: [...messages, ""] })}
              >
                Add greeting
              </Button>
            </Group>
          </Stack>
        </Stack>
      ) : null}
    </div>
  );
}

function InstructionList({
  kind,
  label,
  items,
  draft,
  channelId,
  surfaceId,
  onChange,
}: {
  kind: "instructions" | "post_instructions";
  label: string;
  items: InstructionSet[];
  draft: DraftController;
  channelId: string;
  surfaceId: string;
  onChange(next: InstructionSet[]): void;
}): ReactElement {
  const changed = useFieldChanged(draft, channelId, kind);
  const guided = useGuidedMark(surfaceId, `${channelId}.${kind}`);
  return (
    <Stack gap="xs">
      <Group gap="xs" wrap="nowrap">
        <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
          {label}
        </Text>
        <ChangeMarker changed={changed} guided={guided} />
        <Badge size="xs" variant="light">
          {items.length}
        </Badge>
        <ActionIcon
          aria-label={`Add ${label}`}
          variant="subtle"
          size="sm"
          onClick={() => onChange([...items, blankInstructionSet()])}
          data-ui-instruction-add
        >
          <IconPlus size={14} />
        </ActionIcon>
      </Group>
      {items.length === 0 ? (
        <Text size="xs" c="dimmed">
          none
        </Text>
      ) : (
        items.map((item, index) => (
          <InstructionRuleCard
            key={index}
            kind={kind}
            index={index}
            count={items.length}
            item={item}
            draft={draft}
            channelId={channelId}
            onPatch={(patch) => {
              const next = [...items];
              next[index] = { ...next[index], ...patch };
              onChange(next);
            }}
            onMove={(delta) => onChange(moveItem(items, index, delta))}
            onRemove={() => onChange(removeItem(items, index))}
          />
        ))
      )}
    </Stack>
  );
}

function ScenarioList({
  items,
  draft,
  channelId,
  surfaceId,
  guidedAvailable,
  onChange,
  onLaunchGuided,
}: {
  items: UniverseScenario[];
  draft: DraftController;
  channelId: string;
  surfaceId: string;
  guidedAvailable: boolean;
  onChange(next: UniverseScenario[]): void;
  onLaunchGuided(kind: GuidedKind, scenarioIndex?: number): void;
}): ReactElement {
  const changed = useFieldChanged(draft, channelId, "scenarios");
  const guided = useGuidedMark(surfaceId, `${channelId}.scenarios`);
  return (
    <Stack gap="xs">
      <Group gap="xs" wrap="nowrap">
        <Text size="sm" fw={600} style={{ flex: "1 1 auto" }}>
          Scenarios
        </Text>
        <ChangeMarker changed={changed} guided={guided} />
        <Badge size="xs" variant="light">
          {items.length}
        </Badge>
        <Button
          size="compact-xs"
          variant="default"
          leftSection={<IconSparkles size={13} />}
          disabled={!guidedAvailable}
          title={guidedAvailable ? "Draft a scenario from a brief" : "Guided is unavailable"}
          onClick={() => onLaunchGuided("scenario")}
          data-ui-guided-scenario
        >
          Guided scenario
        </Button>
        <ActionIcon
          aria-label="Add scenario"
          variant="subtle"
          size="sm"
          onClick={() => onChange([...items, blankScenarioSet()])}
          data-ui-scenario-add
        >
          <IconPlus size={14} />
        </ActionIcon>
      </Group>
      {items.length === 0 ? (
        <Text size="xs" c="dimmed">
          none
        </Text>
      ) : (
        items.map((item, index) => (
          <ScenarioRuleCard
            key={index}
            index={index}
            count={items.length}
            item={item}
            draft={draft}
            channelId={channelId}
            guidedAvailable={guidedAvailable}
            onPatch={(patch) => {
              const next = [...items];
              next[index] = { ...next[index], ...patch };
              onChange(next);
            }}
            onMove={(delta) => onChange(moveItem(items, index, delta))}
            onRemove={() => onChange(removeItem(items, index))}
            onGuidedGreetings={(scenarioIndex) => onLaunchGuided("greeting", scenarioIndex)}
          />
        ))
      )}
    </Stack>
  );
}

/** General section: card fields, three rule arrays, and the Form/JSON switch. */
export function GeneralSection(props: GeneralSectionProps): ReactElement {
  const {
    value,
    patch,
    draft,
    channelId,
    surfaceId,
    existing,
    created,
    tagOptions,
    mode,
    jsonText,
    jsonError,
    onModeChange,
    onJsonTextChange,
    guidedAvailable,
    onLaunchGuided,
  } = props;

  const nameChanged = useFieldChanged(draft, channelId, "name");
  const noteChanged = useFieldChanged(draft, channelId, "note");
  const examplesChanged = useFieldChanged(draft, channelId, "example");
  const tagsChanged = useFieldChanged(draft, channelId, "tags");

  return (
    <Stack gap="md">
      <SegmentedControl
        size="xs"
        value={mode}
        onChange={(next) => onModeChange(next === "json" ? "json" : "form")}
        data={[
          { value: "form", label: "Form" },
          { value: "json", label: "JSON" },
        ]}
        data-ui-universe-mode
      />

      {mode === "json" ? (
        <Stack gap="sm">
          {jsonError ? (
            <Alert
              color="red"
              variant="light"
              title="Invalid JSON - Save is blocked"
              data-ui-universe-json-error
            >
              {jsonError} Fix the JSON to enable Save; nothing unparsed reaches the draft.
            </Alert>
          ) : null}
          <Textarea
            label="instructions JSON"
            autosize
            minRows={6}
            value={jsonText.instructions}
            onChange={(event) => onJsonTextChange("instructions", event.currentTarget.value)}
            data-ui-universe-json="instructions"
          />
          <Textarea
            label="post instructions JSON"
            autosize
            minRows={6}
            value={jsonText.post_instructions}
            onChange={(event) =>
              onJsonTextChange("post_instructions", event.currentTarget.value)
            }
            data-ui-universe-json="post_instructions"
          />
          <Textarea
            label="scenarios JSON"
            autosize
            minRows={6}
            value={jsonText.scenarios}
            onChange={(event) => onJsonTextChange("scenarios", event.currentTarget.value)}
            data-ui-universe-json="scenarios"
          />
          <Text size="xs" c="dimmed">
            Raw card arrays. `&lt;&lt;&lt; ... &gt;&gt;&gt;` blocks and `//` comments are accepted; a
            parsed edit updates the draft at once and an unparsed one blocks Save.
          </Text>
        </Stack>
      ) : (
        <>
          <Group gap="xs" wrap="nowrap" align="flex-end">
            <ChangeMarker changed={nameChanged} />
            <TextInput
              label="name"
              required
              value={existing ? displayName(value.name) : value.name}
              disabled={existing}
              style={{ flex: "1 1 auto", minWidth: 0 }}
              onChange={(event) => patch({ name: event.currentTarget.value })}
              description={
                existing
                  ? "The stored identity prefix is hidden; the canonical name is never rebuilt."
                  : "Display name; the server allocates the identity prefix."
              }
              data-ui-universe-name
            />
          </Group>
          <Group gap="xs" wrap="nowrap" align="flex-end">
            <ChangeMarker changed={noteChanged} />
            <TextInput
              label="note"
              value={value.note ?? ""}
              style={{ flex: "1 1 auto", minWidth: 0 }}
              onChange={(event) => patch({ note: event.currentTarget.value })}
              description="Library summary only; it is never sent to the model."
              data-ui-universe-note
            />
          </Group>
          <Group gap="xs" grow align="flex-end">
            <TextInput
              label="created_by"
              value={value.created_by ?? ""}
              onChange={(event) => patch({ created_by: event.currentTarget.value })}
            />
            <TextInput
              label="version"
              value={value.version ?? ""}
              onChange={(event) => patch({ version: event.currentTarget.value })}
            />
          </Group>
          {existing && created ? (
            <Text size="xs" c="dimmed">
              created {created}
            </Text>
          ) : null}
          <Group gap="xs" wrap="nowrap" align="flex-end">
            <ChangeMarker changed={tagsChanged} />
            <TagsInput
              label="tags"
              value={[...(value.tags ?? [])]}
              data={[...tagOptions]}
              style={{ flex: "1 1 auto", minWidth: 0 }}
              onChange={(next) => patch({ tags: next })}
              description="Library filter labels; tags never reach the prompt."
            />
          </Group>

          <details>
            <summary>
              <Text component="span" size="xs" fw={600}>
                Examples
              </Text>{" "}
              <Text component="span" size="xs" c="dimmed">
                optional card examples, collapsed by default
              </Text>
            </summary>
            <Stack gap="xs" mt="xs">
              <Group gap="xs" wrap="nowrap" align="flex-start">
                <ChangeMarker changed={examplesChanged} />
                <Textarea
                  label="example"
                  autosize
                  minRows={2}
                  style={{ flex: "1 1 auto", minWidth: 0 }}
                  value={value.example ?? ""}
                  onChange={(event) => patch({ example: event.currentTarget.value })}
                />
              </Group>
              <Textarea
                label="party example"
                autosize
                minRows={2}
                value={value.party_example ?? ""}
                onChange={(event) => patch({ party_example: event.currentTarget.value })}
              />
            </Stack>
          </details>

          <Text size="xs" c="dimmed">
            Prompt macros: {"{{user}}"}, {"{{universe}}"}, {"{{self}}"} (this card),{" "}
            {"{{allparty}}"}, {"{{allnotuser}}"}; {"{{party}}"} is party-prompt only.
          </Text>

          <InstructionList
            kind="instructions"
            label="Instructions"
            items={value.instructions ?? []}
            draft={draft}
            channelId={channelId}
            surfaceId={surfaceId}
            onChange={(next) => patch({ instructions: next })}
          />
          <InstructionList
            kind="post_instructions"
            label="Post instructions"
            items={value.post_instructions ?? []}
            draft={draft}
            channelId={channelId}
            surfaceId={surfaceId}
            onChange={(next) => patch({ post_instructions: next })}
          />
          <ScenarioList
            items={value.scenarios ?? []}
            draft={draft}
            channelId={channelId}
            surfaceId={surfaceId}
            guidedAvailable={guidedAvailable}
            onChange={(next) => patch({ scenarios: next })}
            onLaunchGuided={onLaunchGuided}
          />
        </>
      )}
    </Stack>
  );
}
