// Guided inputs pane (ui-collections-guided.md 9.1/9.2, 9.6). One pane per
// step: connection picker first, brief, the kind's own fields, the read-only
// host draft context, the collapsible Prompt overrides, and the one Generate
// action with its visible disabled reason.
//
// The pane owns no request state. Inputs live in `guidedStore` (one session per
// step kind), and Generate hands the store frozen start inputs; the token count
// is the pane's own read of `POST /guided/preview`, debounced through the
// engine scheduler with the same sequence guard the Lit steps use. A failed
// preview never blocks Generate; it says so instead.

import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { Anchor, Button, Group, Paper, Select, Stack, Text, Textarea } from "@mantine/core";
import { guidedPreview, listConnections } from "../api/entities";
import type {
  Connection,
  GuidedPreview,
  GuidedWireBody,
  UniverseCard,
  UniverseScenario,
} from "../api/entities";
import { createGuidedChannel } from "../settings/channels/guided";
import type { GuidedScope } from "../settings/channels/guided";
import { guidedHostFor } from "./hosts";
import { guidedStore } from "./store";
import type { GuidedStartInput } from "./store";
import { createPreviewScheduler, promptOverrides } from "./engine/preview";
import type { GuidedOverrides } from "./engine/preview";
import {
  GUIDED_EXAMPLE_LIMIT,
  buildGreetingSource,
  buildScenarioSource,
  sampleScenarios,
} from "./engine/sources";
import { fitsGuidedContext, guidedFitWarning } from "./engine/validate";
import type {
  GuidedContext,
  GuidedInputs,
  GuidedKind,
  GuidedRefs,
  GuidedRequest,
} from "./types";
import { guidedCharacterKind } from "./kinds/character";
import { guidedGreetingKind } from "./kinds/greeting";
import { guidedScenarioKind } from "./kinds/scenario";
import { guidedUniverseKind } from "./kinds/universe";

/** The narrow view of an opaque host context this pane reads; the rest is display-only. */
export interface GuidedDraftContext {
  universe?: UniverseCard;
  scenario?: UniverseScenario;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Narrows the binding context: a host puts its draft universe and the scenario
 * a greeting step targets under `universe` / `scenario`; any other key is
 * ignored here and stays display-only.
 */
export function readGuidedContext(context: GuidedContext | undefined): GuidedDraftContext {
  if (!isRecord(context)) return {};
  const universe = isRecord(context.universe)
    ? (context.universe as unknown as UniverseCard)
    : undefined;
  const scenario = isRecord(context.scenario)
    ? (context.scenario as unknown as UniverseScenario)
    : undefined;
  return {
    ...(universe === undefined ? {} : { universe }),
    ...(scenario === undefined ? {} : { scenario }),
  };
}

export interface GuidedKindFieldsProps {
  sessionKey: string;
  inputs: GuidedInputs;
  draft: GuidedDraftContext;
  /** Accepted scenario results, in creation order (greeting's selector). */
  scenarios: readonly UniverseScenario[];
}

export interface GuidedKindModule {
  /** Brief field copy for this kind. */
  brief: { label: string; placeholder: string };
  /** The kind's own fields under the brief. */
  Fields: (props: GuidedKindFieldsProps) => ReactElement | null;
  /** Visible reason Generate is disabled for this kind, or null when it can run. */
  reason: (props: GuidedKindFieldsProps) => string | null;
}

const KIND_MODULES: Record<GuidedKind, GuidedKindModule> = {
  universe: guidedUniverseKind,
  character: guidedCharacterKind,
  scenario: guidedScenarioKind,
  greeting: guidedGreetingKind,
};

/** Chat-capable connections only; a guided call is a chat completion. */
function isChatCapable(connection: Connection): boolean {
  return connection.type === "chat" || connection.type === "multimodal";
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  if (typeof error === "string" && error !== "") return error;
  return "The request failed.";
}

function clampScenarioCount(value: number): number {
  const numeric = Number.isFinite(value) ? Math.round(value) : 1;
  return Math.max(1, Math.min(4, numeric));
}

/**
 * The preview body for one draft. `guided/store.ts` owns the same mapping for
 * the frozen generation body; the pane only mirrors it so preview and
 * generation cannot drift on the fields it does send.
 */
function wireBodyOf(input: GuidedStartInput, kind: GuidedKind): GuidedWireBody {
  return {
    kind,
    input: input.brief,
    connection_id: input.connectionId,
    ...(input.scenario === undefined ? {} : { scenario: input.scenario }),
    ...(input.greeting === undefined ? {} : { greeting: input.greeting }),
    ...(input.template === undefined ? {} : { template: input.template }),
    ...(input.schema === undefined ? {} : { schema: input.schema }),
  };
}

interface BodiesContext {
  inputs: GuidedInputs;
  draft: GuidedDraftContext;
  scenarios: readonly UniverseScenario[];
  overrides: GuidedOverrides;
  /** Requests already in this step's log, for the `Scenario N` labels. */
  existing: number;
}

/** One start input per request: scenario count starts N independent requests. */
function draftBodies(kind: GuidedKind, context: BodiesContext): GuidedStartInput[] {
  const { inputs, draft, scenarios, overrides, existing } = context;
  const refs = inputs.refs;
  const includeLore = refs.includeLore === true;
  const includeCharacters = refs.includeCharacters === true;
  const base: GuidedStartInput = {
    connectionId: Number(inputs.connectionId) || 0,
    brief: inputs.brief,
    count: inputs.count,
    refs,
    ...(inputs.context === undefined ? {} : { context: inputs.context }),
    ...overrides,
  };
  switch (kind) {
    case "universe":
      return [{ ...base, label: "Universe shell" }];
    case "character":
      return [{ ...base, label: "Character" }];
    case "scenario": {
      const card = draft.universe ?? { name: "" };
      const source = buildScenarioSource(card, {
        includeLore,
        includeCharacters,
        examples: refs.examples ?? [],
      });
      const count = clampScenarioCount(inputs.count);
      return Array.from({ length: count }, (_unused, index) => ({
        ...base,
        count,
        label: `Scenario ${existing + index + 1}`,
        scenario: source,
      }));
    }
    case "greeting": {
      const scenario =
        scenarios.find((item) => item.name === refs.scenario?.name) ?? scenarios[0];
      if (scenario === undefined) return [];
      const source = buildGreetingSource(draft.universe ?? { name: "" }, scenario, {
        includeLore,
        includeCharacters,
        existing: refs.existing ?? scenario.first_messages ?? [],
      });
      return [
        {
          ...base,
          label: `Greetings - ${scenario.name || "(unnamed scenario)"}`,
          greeting: source,
        },
      ];
    }
  }
}

const EMPTY_SCOPE: GuidedScope = { template: "", schema: "" };

interface GuideState {
  /** The loaded profile guide this run diffs against. */
  base: GuidedScope;
  template: string;
  schema: string;
  error: string | null;
}

const EMPTY_GUIDE: GuideState = { base: EMPTY_SCOPE, template: "", schema: "", error: null };

interface ConnectionsState {
  status: "loading" | "ready" | "error";
  items: Connection[];
  error: string | null;
}

export interface GuidedInputsPaneProps {
  /** The step kind this pane edits; it owns one `guidedSessionKey`. */
  kind: GuidedKind;
  sessionKey: string;
  /** The binding key `hostSurfaceId#hostEntityKey` the context comes from. */
  hostKey: string;
  inputs: GuidedInputs;
  requests: readonly GuidedRequest[];
  scenarios: readonly UniverseScenario[];
}

/**
 * The inputs pane for one step kind: connection, brief, kind fields, host
 * context, prompt overrides, and Generate with its disabled reason.
 */
export function GuidedInputsPane({
  kind,
  sessionKey,
  hostKey,
  inputs,
  requests,
  scenarios,
}: GuidedInputsPaneProps): ReactElement {
  const module = KIND_MODULES[kind];
  const draft = useMemo(() => readGuidedContext(guidedHostFor(hostKey)?.context), [hostKey]);
  const card = draft.universe;

  const [connections, setConnections] = useState<ConnectionsState>({
    status: "loading",
    items: [],
    error: null,
  });
  const [guide, setGuide] = useState<GuideState>(EMPTY_GUIDE);
  const [preview, setPreview] = useState<GuidedPreview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const scheduler = useMemo(() => createPreviewScheduler(), []);

  useEffect(() => {
    let live = true;
    listConnections()
      .then((items) => {
        if (live) setConnections({ status: "ready", items: items.filter(isChatCapable), error: null });
      })
      .catch((error: unknown) => {
        if (live) setConnections({ status: "error", items: [], error: messageOf(error) });
      });
    return () => {
      live = false;
    };
  }, []);

  // The profile guide is the base this run diffs against; blank fields still
  // mean "inherit", so a failed read leaves the overrides usable and says so.
  useEffect(() => {
    let live = true;
    createGuidedChannel()
      .load()
      .then(({ value }) => {
        if (!live) return;
        const scope = value[kind] ?? EMPTY_SCOPE;
        setGuide({ base: scope, template: scope.template, schema: scope.schema, error: null });
      })
      .catch((error: unknown) => {
        if (!live) return;
        setGuide({
          base: EMPTY_SCOPE,
          template: "",
          schema: "",
          error: `Profile guide unavailable: ${messageOf(error)}`,
        });
      });
    return () => {
      live = false;
    };
  }, [kind]);

  useEffect(() => () => scheduler.cancel(), [scheduler]);

  // Seed the reference toggles and the example sample once per session, from
  // the host draft: the same defaults the Lit steps use.
  useEffect(() => {
    if (kind !== "scenario" && kind !== "greeting") return;
    const refs = inputs.refs;
    const loreCount = Object.keys(card?.lorebook ?? {}).length;
    const castCount = card?.characters?.length ?? 0;
    const patch: Partial<GuidedRefs> = {};
    if (refs.includeLore === undefined) patch.includeLore = loreCount > 0;
    if (refs.includeCharacters === undefined) patch.includeCharacters = castCount > 0;
    if (
      kind === "scenario" &&
      refs.examples === undefined &&
      (card?.scenarios?.length ?? 0) > 0
    ) {
      patch.examples = sampleScenarios(card?.scenarios ?? [], GUIDED_EXAMPLE_LIMIT);
    }
    if (Object.keys(patch).length === 0) return;
    guidedStore.setInputs(sessionKey, { refs: { ...refs, ...patch } });
  }, [kind, sessionKey, inputs.refs, card]);

  const overrides = promptOverrides({
    template: guide.template,
    schema: guide.schema,
    baseTemplate: guide.base.template,
    baseSchema: guide.base.schema,
  });

  const kindProps: GuidedKindFieldsProps = { sessionKey, inputs, draft, scenarios };
  const kindReason = module.reason(kindProps);
  const bodies =
    kindReason === null
      ? draftBodies(kind, { inputs, draft, scenarios, overrides, existing: requests.length })
      : [];

  const overContext =
    preview !== null &&
    !fitsGuidedContext(preview.tokens, preview.context_size ?? 0, preview.output_cap ?? 0);

  const previewKey = [
    inputs.connectionId,
    inputs.brief,
    JSON.stringify(inputs.refs),
    overrides.template ?? "",
    overrides.schema ?? "",
    card?.name ?? "",
    scenarios.map((scenario) => scenario.name).join("|"),
  ].join("\u0000");

  useEffect(() => {
    if (bodies.length === 0 || inputs.connectionId === "") {
      scheduler.cancel();
      setPreview(null);
      setPreviewError(null);
      return;
    }
    const body = wireBodyOf(bodies[0]!, kind);
    scheduler.schedule(async (isCurrent) => {
      try {
        const result = await guidedPreview(body);
        if (!isCurrent()) return;
        setPreview(result);
        setPreviewError(null);
      } catch (error) {
        if (!isCurrent()) return;
        setPreview(null);
        setPreviewError(messageOf(error));
      }
    });
    // `previewKey` covers every field the preview body reads (connection,
    // brief, refs, overrides, host card, accepted scenario names).
  }, [scheduler, kind, inputs.connectionId, previewKey]);

  const connectionReason =
    inputs.connectionId === "" ? "Choose a chat connection." : null;
  const fitReason = overContext ? guidedFitWarning(preview?.output_cap ?? 0) : null;
  const generateReason = connectionReason ?? kindReason ?? fitReason;

  const generate = (): void => {
    for (const body of bodies) guidedStore.start(sessionKey, body);
  };

  const universeName = card?.name ?? "";
  const loreCount = Object.keys(card?.lorebook ?? {}).length;
  const castCount = card?.characters?.length ?? 0;
  const scenarioCount = card?.scenarios?.length ?? 0;

  return (
    <Stack gap="sm" style={{ minWidth: 0 }} data-guided-inputs={kind}>
      <div style={{ minWidth: 0, width: "100%" }} data-guided-connection>
        <Select
          label="Connection"
          placeholder={connections.items.length === 0 ? "No chat connections" : "Choose a chat connection"}
          data={connections.items.map((item) => ({ value: String(item.id), label: item.name }))}
          value={inputs.connectionId === "" ? null : inputs.connectionId}
          onChange={(value) => guidedStore.setInputs(sessionKey, { connectionId: value ?? "" })}
          disabled={connections.items.length === 0}
          searchable
          comboboxProps={{ withinPortal: true }}
          nothingFoundMessage="No matches"
        />
        {connections.status === "error" ? (
          <Text size="xs" c="red" data-guided-connections-error>
            {`Connections unavailable: ${connections.error ?? ""}`}
          </Text>
        ) : null}
        {connections.status === "ready" && connections.items.length === 0 ? (
          <Text size="xs" c="dimmed">
            No chat connections. Add one in{" "}
            <Anchor href="/settings/connections" size="xs">
              Settings - Connections
            </Anchor>
            .
          </Text>
        ) : null}
      </div>

      <Textarea
        label={module.brief.label}
        placeholder={module.brief.placeholder}
        autosize
        minRows={3}
        maxRows={10}
        value={inputs.brief}
        onChange={(event) => guidedStore.setInputs(sessionKey, { brief: event.currentTarget.value })}
        data-guided-brief
      />

      <module.Fields sessionKey={sessionKey} inputs={inputs} draft={draft} scenarios={scenarios} />

      <Paper withBorder p="xs" radius="md" style={{ minWidth: 0 }} data-guided-context>
        <Stack gap={2} style={{ minWidth: 0 }}>
          <Text size="xs" fw={600}>
            Host draft
          </Text>
          {card === undefined ? (
            <Text size="xs" c="dimmed">
              No host draft context.
            </Text>
          ) : (
            <>
              <Text size="xs">{universeName || "(unnamed universe)"}</Text>
              <Text size="xs" c="dimmed">
                {`${loreCount} lore / ${castCount} characters / ${scenarioCount} scenarios`}
              </Text>
            </>
          )}
          {draft.scenario === undefined ? null : (
            <Text size="xs" c="dimmed">{`Scenario: ${draft.scenario.name}`}</Text>
          )}
        </Stack>
      </Paper>

      <details data-guided-prompt>
        <summary style={{ cursor: "pointer" }}>Prompt</summary>
        <Stack gap="xs" mt="xs" style={{ minWidth: 0 }}>
          <Text size="xs" c="dimmed">
            Loaded from your profile guide. Edits here apply to this run only and are not saved.
          </Text>
          {guide.error === null ? null : (
            <Text size="xs" c="red" data-guided-guide-error>
              {guide.error}
            </Text>
          )}
          <Textarea
            label="Template"
            autosize
            minRows={4}
            maxRows={16}
            spellCheck={false}
            value={guide.template}
            onChange={(event) => {
              const template = event.currentTarget.value;
              setGuide((current) => ({ ...current, template }));
            }}
            styles={{ input: { fontFamily: "var(--ui-font-mono, monospace)" } }}
            data-guided-template
          />
          <Textarea
            label="Output schema"
            autosize
            minRows={3}
            maxRows={12}
            spellCheck={false}
            value={guide.schema}
            onChange={(event) => {
              const schema = event.currentTarget.value;
              setGuide((current) => ({ ...current, schema }));
            }}
            styles={{ input: { fontFamily: "var(--ui-font-mono, monospace)" } }}
            data-guided-schema
          />
          <Group justify="flex-end">
            <Button
              size="compact-sm"
              variant="default"
              data-guided-revert
              onClick={() =>
                setGuide((current) => ({
                  ...current,
                  template: current.base.template,
                  schema: current.base.schema,
                }))
              }
            >
              Revert to profile
            </Button>
          </Group>
        </Stack>
      </details>

      <Group gap="xs" wrap="wrap" align="center" data-guided-payload>
        <Text size="xs" c="dimmed">
          Payload:
        </Text>
        <Text size="xs" fw={600}>
          {preview === null ? (scheduler.pending ? "counting..." : "-") : `${preview.tokens.toLocaleString()} tok`}
        </Text>
        {preview === null || preview.encoding === "" ? null : (
          <Text size="xs" c="dimmed">
            {preview.encoding}
          </Text>
        )}
        {preview === null || (preview.context_size ?? 0) <= 0 ? null : (
          <Text size="xs" c="dimmed">
            {`of ${(preview.context_size ?? 0).toLocaleString()} ctx`}
          </Text>
        )}
        {fitReason === null ? null : (
          <Text size="xs" c="red" data-guided-fit-warning>
            {fitReason}
          </Text>
        )}
        {previewError === null ? null : (
          <Text size="xs" c="dimmed" data-guided-preview-error>
            {`Token preview unavailable: ${previewError}`}
          </Text>
        )}
      </Group>

      <Stack gap={4} style={{ minWidth: 0 }}>
        <Button
          variant="default"
          data-guided-generate
          disabled={generateReason !== null || bodies.length === 0}
          onClick={generate}
        >
          Generate
        </Button>
        {generateReason === null ? null : (
          <Text size="xs" c="dimmed" data-guided-generate-reason>
            {generateReason}
          </Text>
        )}
      </Stack>
    </Stack>
  );
}
