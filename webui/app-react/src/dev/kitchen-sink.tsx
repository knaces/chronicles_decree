// Dev-only kitchen sink (ui-foundation.md 13.5, F-17). NOT mounted in
// `main.ts` and registered in no router: it is the manual test bed for every
// landed P2 primitive (theme sample, state kit, dialogs, job dock, live border,
// overlay stack, z-index band, window layer, spotlight registry count).
//
// It reads rows through `state/rows.ts` and never writes one; every demo state
// is local. Two local `TabDef`s back the demo windows and are unregistered on
// unmount. No `SpotlightShell` mount: the provider already owns the one
// spotlight, so this page only reports the registry size. No URL import.
//
// P3B Phase 3 adds the action-bar, job-card, feed-cap, and dock edges on
// fabricated literals: `selectFeed`/`selectDock` are pure over a local
// `JobStoreState`, so no cell seeds or reads `jobStore`.
//
// P4B/R3.3 add the width/row-count matrix: one selectable collection fixture at
// 0/1/50/500 rows, the 56/64 collection rows plus the 60px connections row and
// cache header, the real three-pane lorebook workspace over a fixture book, and
// the real guided window body at 759/760/1100. Those stages live in
// `dev/kitchen-sink-p4b.tsx` because each owns a scroll pane and this page must
// keep its single page scroller. Fixtures are fabricated props only (no writer,
// no `ui_state` row); the only reads are the guided body's own panes, which
// settle into their disconnected states when no server answers.

import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import {
  Badge,
  Button,
  Code,
  Group,
  Paper,
  Stack,
  Switch,
  Text,
  TextInput,
  Title,
} from "@mantine/core";
import { IconInbox } from "@tabler/icons-react";
import type { RowStore } from "../host/ui-state-row";
import { useRow } from "../state/rows";
import { resolveThemeEnvelope } from "../design/ui-config";
import { Z } from "../design/z-index";
import { confirm, discardGuard, prompt } from "../shell/dialogs";
import { JobDockShell } from "../shell/job-dock";
import { overlayStack } from "../shell/overlay-stack";
import type { EscapeOutcome } from "../shell/overlay-stack";
import { resolveSpotlightActions, subscribeSpotlight } from "../shell/spotlight";
import type { TabDef, TabRegistry } from "../shell/tabs/registry";
import {
  ContentBlock,
  EmptyStateBlock,
  ErrorBlock,
  SkeletonBlock,
  STATE_BLOCK_MIN_HEIGHT,
} from "../panels/state-blocks";
import { LiveTailBorder } from "../windows/live-tail-border";
import type { LiveTailState } from "../windows/live-tail-border";
import { WindowLayer, useWindowManager } from "../windows/window-host";
import { registerSurface } from "../surfaces";
import { sizeFor } from "../surfaces/sizes";
import { ChatStream } from "../chat/stream/chat-stream";
import { OrphanTail, StreamTurn } from "../chat/stream/stream-turn";
import { buildStreamDemo, STREAM_DEMO_SCENARIOS } from "./stream-demo";
import type { StreamDemoScenario } from "./stream-demo";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { ComposerRow1 } from "../chat/composer/composer-row-1";
import { ComposerRow2 } from "../chat/composer/composer-row-2";
import type { ComposerMode } from "../chat/composer/mode-menu";
import { TurnActionBar } from "../chat/actions/turn-action-bar";
import { TURN_ACTION_VARIANTS } from "../chat/actions/action-groups";
import type { TurnActionVariant } from "../chat/actions/action-groups";
import { VariantControl } from "../chat/stream/variant-control";
import type { MenuAction } from "../shell/menu";
import { JobCard } from "../jobs/job-card";
import { jobDockItems } from "../jobs/job-dock-items";
import type { JobDockHandlers, JobDockView } from "../jobs/job-dock-items";
import type { JobStoreState } from "../jobs/job-reducer";
import { selectCounts, selectDock, selectFeed, selectWorstStatus } from "../jobs/job-selectors";
import type { JobRecord } from "../jobs/job-types";
import { P4BStages, Section } from "./kitchen-sink-p4b";

export interface KitchenSinkProps {
  context: { rows: Map<string, RowStore>; uiId?: string };
  tabs: TabRegistry;
}

const DEMO_WINDOW_KEYS = ["dev:kitchen-sink.alpha", "dev:kitchen-sink.beta"] as const;

const LIVE_TAIL_STATES: readonly LiveTailState[] = ["pending", "streaming", "failed", "final"];

const PROBE_PROGRESS = { steps: 3, done: 1 } as const;

const PAGE_STYLE = {
  position: "relative",
  height: "100dvh",
  overflowY: "auto",
  background: "var(--ui-bg)",
  color: "var(--ui-text)",
  padding: "var(--ui-space-4)",
} as const;

const WINDOW_STAGE_STYLE = {
  position: "relative",
  height: "70vh",
  minHeight: 480,
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-md)",
} as const;

// The stream stage is a fixed-size flex column and declares no overflow: the
// only scroller is `ChatStream`'s own viewport.
const STREAM_STAGE_STYLE: CSSProperties = {
  height: "70vh",
  minHeight: 480,
  display: "flex",
  flexDirection: "column",
  position: "relative",
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-md)",
};

function demoWindowBody(label: string): ReactNode {
  return (
    <Stack gap="xs" p="sm">
      <Text fw={600}>{label}</Text>
      <Text size="sm" c="dimmed">
        Drag the title bar to move, drag the corner to resize. Esc closes this window last.
      </Text>
    </Stack>
  );
}

// The dev surface kind (ui-integration-remediation R1.1). Registered once per
// module load, from the dev entry only: production surfaces are seeded by
// `src/surfaces/index.ts`. `dev:` is the key prefix the demo windows carry.
//
// Row 6 of the P5 table (ui-remaining-surfaces.md section 6): a transient window
// with no route and no popout, so it declares no transfer. Its size stays in
// `surfaces/sizes.ts`.
let devSurfaceRegistered = false;

function registerDevSurface(): void {
  if (devSurfaceRegistered) return;
  devSurfaceRegistered = true;
  registerSurface({
    kind: "dev",
    title: "Kitchen sink",
    hosts: ["window"],
    defaultHost: "window",
    route: false,
    popout: false,
    instance: "transient",
    transient: true,
    ...sizeFor("dev"),
    transfers: [],
    load: () => import("../surfaces/bodies/dev"),
  });
}

registerDevSurface();

const DEMO_TABS: TabDef[] = [
  {
    id: DEMO_WINDOW_KEYS[0],
    kind: "dev",
    title: "Kitchen sink A",
    render: () => demoWindowBody("Window A"),
    defaultHost: "window",
  },
  {
    id: DEMO_WINDOW_KEYS[1],
    kind: "dev",
    title: "Kitchen sink B",
    render: () => demoWindowBody("Window B"),
    defaultHost: "window",
  },
];

const DEMO_JOB_ITEMS: ReactNode[] = ["Generate chapter 1", "Generate chapter 2", "Upscale image 3"].map(
  (label) => (
    <Text key={label} size="sm">
      {label}
    </Text>
  ),
);

// --- P3B Phase 2 gallery (ui-composer-jobs.md 7) ---------------------------
// The composer is demonstrated through its two rows, not through
// `ChatComposer`: the container needs a live chat and a Query client, and this
// page has neither. Row 2 takes its C-7 confirm preference as a prop, so it
// performs no profile read; the one Query client below is still required by
// `ConnectionPicker`'s `useChatConnectionWriter` and settles to the documented
// state without fetching anything.

const COMPOSER_DEMO_WIDTHS = [320, 480, 640, 960, 1280, 1600] as const;

const COMPOSER_DEMO_STATES: readonly {
  id: string;
  text: string;
  tokens: string;
  sendLabel: string;
  sendDisabled: boolean;
}[] = [
  {
    id: "send",
    text: "The lantern gutters. Write what happens next.",
    tokens: "~123",
    sendLabel: "Send",
    sendDisabled: false,
  },
  { id: "send-disabled", text: "", tokens: "0", sendLabel: "Send", sendDisabled: true },
  {
    id: "queued",
    text: "One more line before the tide turns.",
    tokens: "~64",
    sendLabel: "Send",
    sendDisabled: true,
  },
  {
    id: "stop-and-send",
    text: "Stop there and take the other path.",
    tokens: "~88",
    sendLabel: "Stop & Send",
    sendDisabled: false,
  },
];

const DEMO_CONNECTIONS = [
  { id: 7, name: "Local GPT", type: "chat" as const, model: "gpt-4o-mini", contextSize: 32768 },
];

const DEMO_QUICK_REPLIES = [
  { name: "Describe", text: "Describe the room in three sentences.", position: 0 },
  { name: "Roll", text: "/roll 1d20", position: 1 },
];

const NOOP_ID = (..._args: unknown[]): void => {};

const DEMO_TURN_ACTIONS: MenuAction[] = [
  { id: "copy", label: "Copy", run: NOOP_ID },
  { id: "edit", label: "Edit", run: NOOP_ID },
  { id: "r2", label: "Regenerate reply", run: NOOP_ID },
  { id: "regenerate-party", label: "Regenerate party block", run: NOOP_ID },
  { id: "r4", label: "Regenerate turn", run: NOOP_ID },
  { id: "r6", label: "Delete reply", danger: true, run: NOOP_ID },
  { id: "stop", label: "Stop generation", run: NOOP_ID },
];

const DEMO_JOB_RECORDS: JobRecord[] = [
  {
    id: "demo-queued",
    kind: "reply",
    chatId: 1,
    phase: "queued",
    title: "Universe reply",
    subtitle: "waiting for a slot",
    createdAt: 1,
    dismissed: false,
    queuePosition: 2,
  },
  {
    id: "demo-running",
    kind: "reply",
    chatId: 1,
    phase: "running",
    phaseLabel: "streaming",
    title: "Universe reply",
    subtitle: "gpt-4o-mini",
    createdAt: 2,
    startedAt: 2,
    dismissed: false,
    liveText: "The door creaks open on a hall of dust...",
  },
  {
    id: "demo-paused",
    kind: "image",
    chatId: 1,
    phase: "running",
    title: "Image generation",
    subtitle: "provider throttled",
    createdAt: 3,
    startedAt: 3,
    dismissed: false,
    retryAfter: 4,
  },
  {
    id: "demo-done",
    kind: "image",
    chatId: 1,
    phase: "done",
    title: "Image generation",
    subtitle: "1024x1024",
    createdAt: 4,
    startedAt: 4,
    finishedAt: 9,
    dismissed: false,
    thumbnailUrl:
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  },
  {
    id: "demo-failed",
    kind: "reply",
    chatId: 1,
    phase: "error",
    title: "Universe reply",
    subtitle: "gpt-4o-mini",
    createdAt: 5,
    startedAt: 5,
    finishedAt: 9,
    dismissed: false,
    error: "Provider rejected the request (400)",
    attempt: 2,
    maxAttempts: 3,
  },
  {
    id: "demo-cancelled",
    kind: "reply",
    chatId: 1,
    phase: "cancelled",
    title: "Universe reply",
    subtitle: "stopped",
    createdAt: 6,
    startedAt: 6,
    finishedAt: 9,
    dismissed: false,
  },
  {
    id: "demo-network-issue",
    kind: "reply",
    chatId: 1,
    phase: "running",
    phaseLabel: "reconnecting",
    title: "Universe reply",
    subtitle: "gpt-4o-mini",
    createdAt: 7,
    startedAt: 7,
    dismissed: false,
    networkIssue: true,
  },
  {
    id: "demo-running-silent",
    kind: "reply",
    chatId: 1,
    phase: "running",
    title: "Universe reply",
    subtitle: "gpt-4o-mini",
    createdAt: 8,
    startedAt: 8,
    dismissed: false,
  },
];

// Action-bar edges: B2's array, not the bar, owns the disabled reason and the
// stop entry, so each case is one fabricated `MenuAction[]`. `variants` is the
// R1 control (A2's `VariantControl`): it is never a `MenuAction` id.
interface DemoActionEdge {
  id: string;
  label: string;
  actions: MenuAction[];
  variant: TurnActionVariant;
  live?: boolean;
  variants?: number;
}

const DEMO_ACTION_EDGES: readonly DemoActionEdge[] = [
  {
    id: "blocked-reason",
    label: "live: blocked action with a reason, stop adjacent",
    variant: "live",
    live: true,
    actions: [
      { id: "stop", label: "Stop generation", run: NOOP_ID },
      {
        id: "copy",
        label: "Copy",
        disabled: true,
        disabledReason: "The reply is still streaming.",
        run: NOOP_ID,
      },
    ],
  },
  {
    id: "variants-n",
    label: "variants n: 1/5 candidates",
    variant: "primary-sealed",
    actions: [{ id: "copy", label: "Copy", run: NOOP_ID }],
    variants: 5,
  },
  {
    id: "no-candidates",
    label: "no candidates: empty row, kebab disabled",
    variant: "tail-group",
    actions: [],
  },
  {
    id: "older-turn",
    label: "older turn: R4 leads, later turns deleted",
    variant: "tail-group",
    actions: [
      { id: "r4", label: "Regenerate turn", run: NOOP_ID },
      { id: "copy", label: "Copy", run: NOOP_ID },
      { id: "r6", label: "Delete reply", danger: true, run: NOOP_ID },
      { id: "branch", label: "Branch from here", run: NOOP_ID },
    ],
  },
];

const DEMO_JOB_HANDLERS: JobDockHandlers = {
  onOpen: NOOP_ID,
  onCancel: NOOP_ID,
  onDismiss: NOOP_ID,
};

/** A local `JobStoreState` in array order; the selectors are pure over it. */
function demoJobState(records: readonly JobRecord[]): JobStoreState {
  const byId: Record<string, JobRecord> = {};
  for (const record of records) byId[record.id] = record;
  return { order: records.map((record) => record.id), byId };
}

const DEMO_FEED_SOURCE: readonly JobRecord[] = Array.from({ length: 60 }, (_value, index) => ({
  id: `demo-feed-${index + 1}`,
  kind: "reply",
  chatId: 1,
  phase: "done",
  title: "Universe reply",
  subtitle: `batch ${index + 1}`,
  createdAt: index + 1,
  startedAt: index + 1,
  finishedAt: index + 2,
  dismissed: false,
}));

const DEMO_FEED_CAP: readonly JobRecord[] = selectFeed(demoJobState(DEMO_FEED_SOURCE), {
  chatId: null,
});

const DEMO_DOCK_RECORDS: readonly JobRecord[] = [
  {
    id: "demo-dock-live-1",
    kind: "reply",
    chatId: 1,
    phase: "running",
    phaseLabel: "streaming",
    title: "Universe reply",
    subtitle: "gpt-4o-mini",
    createdAt: 11,
    startedAt: 11,
    dismissed: false,
    liveText: "The lantern gutters under the arch...",
  },
  {
    id: "demo-dock-live-2",
    kind: "image",
    chatId: 1,
    phase: "running",
    title: "Image generation",
    subtitle: "1024x1024",
    createdAt: 12,
    startedAt: 12,
    dismissed: false,
    retryAfter: 6,
  },
  {
    id: "demo-dock-live-3",
    kind: "reply",
    chatId: 1,
    phase: "queued",
    title: "Universe reply",
    subtitle: "queued behind the image",
    createdAt: 13,
    dismissed: false,
    queuePosition: 1,
  },
  {
    id: "demo-dock-done-1",
    kind: "image",
    chatId: 1,
    phase: "done",
    title: "Image generation",
    subtitle: "768x768",
    createdAt: 9,
    startedAt: 9,
    finishedAt: 10,
    dismissed: false,
    thumbnailUrl:
      "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7",
  },
  {
    id: "demo-dock-done-2",
    kind: "reply",
    chatId: 1,
    phase: "done",
    title: "Universe reply",
    subtitle: "sealed",
    createdAt: 8,
    startedAt: 8,
    finishedAt: 9,
    dismissed: false,
  },
];

/**
 * The `useJobDock` body without its store subscription: that hook reads the
 * singleton, which this page must not seed.
 */
function demoDockView(records: readonly JobRecord[]): JobDockView {
  const state = demoJobState(records);
  const scope = { chatId: null };
  const dock = selectDock(state, scope);
  return {
    items: jobDockItems(dock.items, DEMO_JOB_HANDLERS),
    activeCount: selectCounts(state, scope).active,
    worstStatus: selectWorstStatus(state, scope),
    total: dock.total,
  };
}

const DEMO_DOCK_VIEW = demoDockView(DEMO_DOCK_RECORDS);

/** A stage that contains the fixed dock so both dock states share one page. */
function dockStageStyle(height: number): CSSProperties {
  return {
    position: "relative",
    height,
    flex: "1 1 320px",
    minWidth: 300,
    border: "1px solid var(--ui-border)",
    borderRadius: "var(--ui-radius-md)",
    // A transformed ancestor becomes the containing block of a fixed child.
    transform: "translateZ(0)",
  };
}

function DemoComposerRow({
  width,
  demo,
}: {
  width: number;
  demo: (typeof COMPOSER_DEMO_STATES)[number];
}): ReactElement {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const [text, setText] = useState(demo.text);
  const [caret, setCaret] = useState(demo.text.length);
  return (
    <div
      style={{ width, maxWidth: "100%" }}
      data-kitchen-composer-state={demo.id}
      data-kitchen-composer-width={width}
    >
      <ComposerRow1
        meter={
          <Text size="xs" c="dimmed" style={{ whiteSpace: "nowrap" }}>
            {demo.tokens}
          </Text>
        }
        send={
          <Button
            size="compact-sm"
            variant={demo.sendDisabled ? "default" : "filled"}
            disabled={demo.sendDisabled}
          >
            {demo.sendLabel}
          </Button>
        }
        textareaRef={textareaRef}
        text={text}
        placeholder="Write a message"
        onChange={(value, next) => {
          setText(value);
          setCaret(next);
        }}
        onKeyDown={() => {}}
        onSelect={(range) => setCaret(range.start)}
      />
      <Text size="xs" c="dimmed" mt={4}>
        {demo.id} - {width}px - caret {caret}
      </Text>
    </div>
  );
}

function ComposerDemoSection(): ReactElement {
  const [width, setWidth] = useState<number>(480);
  const [mode, setMode] = useState<ComposerMode>("chat");
  const client = useMemo(
    () => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }),
    [],
  );
  return (
    <Section title="Composer">
      <Group gap={4} wrap="wrap">
        {COMPOSER_DEMO_WIDTHS.map((value) => (
          <Button
            key={value}
            size="compact-xs"
            variant={value === width ? "filled" : "default"}
            data-kitchen-composer-width-choice={value}
            onClick={() => setWidth(value)}
          >
            {value}px
          </Button>
        ))}
      </Group>
      <Stack gap="sm">
        {COMPOSER_DEMO_STATES.map((demo) => (
          <DemoComposerRow key={demo.id} width={width} demo={demo} />
        ))}
      </Stack>
      <QueryClientProvider client={client}>
        <div style={{ width, maxWidth: "100%" }} data-kitchen-composer-row2>
          <ComposerRow2
            chatId={1}
            mode={mode}
            command={null}
            connections={DEMO_CONNECTIONS}
            selectedConnectionId={7}
            onModeChange={setMode}
            quickReplies={DEMO_QUICK_REPLIES}
            sendImmediately={[]}
            confirmCancel={true}
            onConfirmCancelChange={NOOP_ID}
            onInsertQuickReply={NOOP_ID}
            onSendQuickReply={NOOP_ID}
            onInsertCommand={NOOP_ID}
            onOpenStarred={NOOP_ID}
            compact={width < 640}
          />
        </div>
      </QueryClientProvider>
    </Section>
  );
}

// The 50-card cap list renders on demand: the whole page mounts in every
// kitchen-sink test, so the gallery leaves the record renderer idle until the
// proof is asked for.
function FeedCapDemo(): ReactElement {
  const [shown, setShown] = useState(false);
  return (
    <div data-kitchen-feed-cap>
      <Group gap="sm" wrap="wrap" align="center">
        <Text size="xs" c="dimmed">
          {`Job feed cap: ${DEMO_FEED_SOURCE.length} records -> ${DEMO_FEED_CAP.length} cards (\`selectFeed\`, \`MAX_FEED\`)`}
        </Text>
        <Button
          size="compact-xs"
          variant="default"
          data-kitchen-feed-cap-toggle
          onClick={() => setShown((current) => !current)}
        >
          {shown ? "Hide cap list" : "Render cap list"}
        </Button>
      </Group>
      {shown ? (
        <Group gap="sm" wrap="wrap" align="stretch" mt="xs">
          {jobDockItems(DEMO_FEED_CAP, DEMO_JOB_HANDLERS)}
        </Group>
      ) : null}
    </div>
  );
}

function TurnActionsDemoSection(): ReactElement {
  return (
    <Section title="Turn actions and jobs">
      <Stack gap="sm">
        {TURN_ACTION_VARIANTS.map((variant) => (
          <div key={variant} data-kitchen-turn-variant={variant}>
            <Text size="xs" c="dimmed" mb={4}>
              {variant}
            </Text>
            <TurnActionBar
              actions={DEMO_TURN_ACTIONS}
              variant={variant}
              live={variant === "live"}
            />
          </div>
        ))}
        <Stack gap="sm" data-kitchen-action-edges>
          <Text size="xs" c="dimmed">
            Action bar edges
          </Text>
          {DEMO_ACTION_EDGES.map((edge) => (
            <div key={edge.id} data-kitchen-action-edge={edge.id}>
              <Text size="xs" c="dimmed" mb={4}>
                {edge.label}
              </Text>
              <Group gap="sm" wrap="wrap" align="center">
                <TurnActionBar
                  actions={edge.actions}
                  variant={edge.variant}
                  live={edge.live === true}
                />
                {edge.variants === undefined ? null : (
                  <VariantControl index={0} total={edge.variants} onNext={NOOP_ID} />
                )}
              </Group>
            </div>
          ))}
        </Stack>
        <Group gap="sm" wrap="wrap" align="stretch">
          {DEMO_JOB_RECORDS.map((record) => (
            <div
              key={record.id}
              style={{ flex: "1 1 260px", minWidth: 240 }}
              data-kitchen-job-record={record.id}
            >
              <JobCard
                record={record}
                onOpen={NOOP_ID}
                onCancel={NOOP_ID}
                onDismiss={NOOP_ID}
                onRegenerate={NOOP_ID}
              />
            </div>
          ))}
        </Group>
        <FeedCapDemo />
        <Stack gap="sm" data-kitchen-dock-states>
          <Text size="xs" c="dimmed">
            Job dock states from the dock adapter (no store read)
          </Text>
          <Group gap="sm" wrap="wrap" align="stretch">
            <div data-kitchen-dock="expanded" style={dockStageStyle(360)}>
              <JobDockShell
                {...DEMO_DOCK_VIEW}
                collapsed={false}
                onToggle={NOOP_ID}
                onOpenFeed={NOOP_ID}
              />
            </div>
            <div data-kitchen-dock="collapsed" style={dockStageStyle(120)}>
              <JobDockShell
                {...DEMO_DOCK_VIEW}
                collapsed
                onToggle={NOOP_ID}
                onOpenFeed={NOOP_ID}
              />
            </div>
          </Group>
        </Stack>
      </Stack>
    </Section>
  );
}

export function KitchenSink({ context, tabs }: KitchenSinkProps): ReactElement {
  const rawTheme = useRow(context, "theme", "active");
  const resolvedTheme = useMemo(() => resolveThemeEnvelope(rawTheme), [rawTheme]);
  const activeTheme =
    resolvedTheme.envelope.themes.find((item) => item.id === resolvedTheme.envelope.activeId) ??
    resolvedTheme.envelope.themes[0];
  const config = resolvedTheme.config;

  const spotlightGroups = useSyncExternalStore(subscribeSpotlight, resolveSpotlightActions);
  const spotlightCount = spotlightGroups.reduce((sum, group) => sum + group.actions.length, 0);

  const [dockCollapsed, setDockCollapsed] = useState(false);
  const [feedOpened, setFeedOpened] = useState(false);
  const [probeId, setProbeId] = useState<string | null>(null);
  const [menuBlocker, setMenuBlocker] = useState(false);
  const [lastOutcome, setLastOutcome] = useState<EscapeOutcome | null>(null);
  const [streamScenario, setStreamScenario] = useState<StreamDemoScenario>("completed");
  const [streamNotice, setStreamNotice] = useState<string | null>(null);
  const [variantStep, setVariantStep] = useState(0);

  const demo = useMemo(() => buildStreamDemo(streamScenario), [streamScenario]);

  const selectScenario = (next: StreamDemoScenario): void => {
    setStreamScenario(next);
    setStreamNotice(null);
    setVariantStep(0);
  };

  // Retraction is a text-only change: the store notifies the one live slot and
  // the stream root keeps its projection.
  const retract = (): void => {
    const current = demo.stageText.get("main");
    demo.stageText.set("main", current.slice(0, Math.max(0, current.length - 4)));
  };

  const reasoningRowId = useMemo(() => {
    for (const item of demo.model.items) {
      for (const tail of item.tail) {
        if (demo.reasoningFor(tail.row)) return tail.row.id;
      }
    }
    return null;
  }, [demo]);

  const hasParty = demo.model.items.some((item) =>
    item.tail.some((tail) => tail.stage === "party"),
  );

  const manager = useWindowManager(context, tabs);

  // Register the two demo tabs first, then open them; both clean up so the dev
  // page leaves no tab definition, window record, or overlay entry behind.
  useEffect(() => {
    const disposers = DEMO_TABS.map((def) => tabs.register(def));
    return () => {
      for (const dispose of disposers) dispose();
    };
  }, [tabs]);

  useEffect(() => {
    if (!manager) return undefined;
    for (const key of DEMO_WINDOW_KEYS) manager.open(key);
    return () => {
      for (const key of DEMO_WINDOW_KEYS) void manager.close(key, { force: true });
    };
  }, [manager]);

  useEffect(() => {
    if (!probeId) return undefined;
    return () => overlayStack.remove(probeId);
  }, [probeId]);

  const pushProbe = () => {
    if (probeId) return;
    const id = overlayStack.push({
      kind: "window",
      onEsc: () => {
        overlayStack.remove(id);
        setProbeId(null);
      },
    });
    setProbeId(id);
  };

  return (
    <div data-ui-surface="kitchen-sink" style={PAGE_STYLE}>
      <Stack gap="md">
        <Stack gap={2}>
          <Title order={2}>Kitchen sink</Title>
          <Text size="sm" c="dimmed">
            Dev-only primitive bed. No route, no production build entry.
          </Text>
        </Stack>

        <Section title="Theme, preset, scheme">
          <Group gap="sm" wrap="wrap">
            <Badge variant="light" data-kitchen-theme>
              theme {activeTheme?.name ?? "Default"}
            </Badge>
            <Badge variant="light" data-kitchen-scheme>
              scheme {config.colorScheme}
            </Badge>
            <Badge variant="light" data-kitchen-preset>
              preset {config.sizePreset}
            </Badge>
            {resolvedTheme.fallbacks.length > 0 ? (
              <Badge color="orange" variant="light">
                fallbacks {resolvedTheme.fallbacks.join(", ")}
              </Badge>
            ) : null}
          </Group>
          <Group gap="sm" wrap="wrap">
            <Button>Primary action</Button>
            <Button variant="default">Secondary action</Button>
            <TextInput label="Sample input" placeholder="Type here" defaultValue="" />
            <Text c="dimmed" size="sm">
              Body sample reads `--ui-font-body`.
            </Text>
          </Group>
        </Section>

        <Section title="State kit (height parity)">
          <Group align="stretch" gap="sm" wrap="wrap">
            <div style={{ flex: "1 1 220px", minWidth: 220 }}>
              <EmptyStateBlock
                icon={<IconInbox size={20} />}
                title="No chats yet"
                description="Start one from the landing screen."
                action={<Button size="compact-sm">New chat</Button>}
              />
            </div>
            <div style={{ flex: "1 1 220px", minWidth: 220 }}>
              <SkeletonBlock variant="rows" />
            </div>
            <div style={{ flex: "1 1 220px", minWidth: 220 }}>
              <ErrorBlock
                title="Could not load this chat"
                message="The server did not answer. Retry keeps the current draft."
                retry={() => {}}
                requestId="req-kitchen-sink"
              />
            </div>
            <div style={{ flex: "1 1 220px", minWidth: 220 }}>
              <ContentBlock>
                <Text size="sm" p="sm">
                  Content at `STATE_BLOCK_MIN_HEIGHT` = {STATE_BLOCK_MIN_HEIGHT}.
                </Text>
              </ContentBlock>
            </div>
          </Group>
        </Section>

        <Section title="Dialogs">
          <Group gap="sm" wrap="wrap">
            <Button
              variant="default"
              data-kitchen-dialog="confirm"
              onClick={() =>
                confirm({
                  title: "Archive this chat",
                  body: "Archiving hides the chat from the landing list; the turns stay on the server.",
                  confirmLabel: "Archive",
                })
              }
            >
              Plain confirm
            </Button>
            <Button
              color="red"
              variant="light"
              data-kitchen-dialog="destructive"
              onClick={() =>
                confirm({
                  title: "Delete this chat",
                  body: "Delete removes this chat, its turns, and its images. This cannot be undone.",
                  confirmLabel: "Delete chat",
                  destructive: true,
                })
              }
            >
              Destructive confirm
            </Button>
            <Button
              variant="default"
              data-kitchen-dialog="typed"
              onClick={() =>
                confirm({
                  title: "Delete the universe",
                  body: "Deleting removes the universe, every scenario, and its greetings.",
                  confirmLabel: "Delete universe",
                  requireText: "Ashfall",
                  destructive: true,
                })
              }
            >
              Typed confirm
            </Button>
            <Button
              variant="default"
              data-kitchen-dialog="prompt"
              onClick={() =>
                prompt({
                  title: "Rename this chat",
                  label: "Chat name",
                  initial: "Ashfall",
                  validate: (value) => (value.trim().length === 0 ? "Enter a name." : null),
                  onSubmit: () => {},
                })
              }
            >
              Prompt
            </Button>
            <Button
              variant="default"
              data-kitchen-dialog="discard"
              onClick={() =>
                discardGuard({
                  onSave: () => {},
                  onDiscard: () => {},
                })
              }
            >
              Discard guard
            </Button>
          </Group>
        </Section>

        <Section title="Job dock">
          <Group gap="sm" wrap="wrap">
            <Button variant="default" onClick={() => setDockCollapsed(false)}>
              Expanded dock
            </Button>
            <Button variant="default" onClick={() => setDockCollapsed(true)}>
              Collapsed dock
            </Button>
          </Group>
          {feedOpened ? (
            <Text size="sm" c="dimmed">
              Job feed opened by the demo dock.
            </Text>
          ) : null}
          <JobDockShell
            activeCount={2}
            worstStatus="running"
            items={DEMO_JOB_ITEMS}
            total={3}
            collapsed={dockCollapsed}
            onToggle={() => setDockCollapsed((current) => !current)}
            onOpenFeed={() => setFeedOpened(true)}
          />
        </Section>

        <Section title="Live tail border">
          <Group align="stretch" gap="sm" wrap="wrap">
            {LIVE_TAIL_STATES.map((state) => (
              <div key={state} style={{ flex: "1 1 180px", minWidth: 180 }}>
                <Text size="xs" c="dimmed" mb={4}>
                  {state}
                </Text>
                <LiveTailBorder state={state} progress={PROBE_PROGRESS}>
                  <Paper withBorder p="sm">
                    <Text size="sm">Turn card body ({state})</Text>
                  </Paper>
                </LiveTailBorder>
              </div>
            ))}
          </Group>
        </Section>

        <Section title="Chat stream">
          <Group gap={4} wrap="wrap">
            {STREAM_DEMO_SCENARIOS.map((name) => (
              <Button
                key={name}
                size="compact-xs"
                variant={name === streamScenario ? "filled" : "default"}
                data-kitchen-stream-choice={name}
                onClick={() => selectScenario(name)}
              >
                {name}
              </Button>
            ))}
          </Group>
          <Group gap="sm" wrap="wrap" align="center">
            <Badge variant="light" data-kitchen-stream-scenario>
              {streamScenario}
            </Badge>
            <Text size="xs" c="dimmed" data-kitchen-stream-status>
              status {demo.model.status}
            </Text>
            <Button
              size="compact-xs"
              variant="default"
              data-kitchen-stream-notice
              onClick={() =>
                setStreamNotice(
                  streamNotice === null
                    ? "Out of sync - history refresh queued."
                    : null,
                )
              }
            >
              {streamNotice === null ? "Raise notice" : "Clear notice"}
            </Button>
            {streamScenario === "retraction" ? (
              <Button
                size="compact-xs"
                variant="default"
                data-kitchen-stream-retract
                onClick={retract}
              >
                Retract 4 chars
              </Button>
            ) : null}
            {reasoningRowId !== null ? (
              <Button
                size="compact-xs"
                variant="default"
                data-kitchen-stream-reasoning
                onClick={() => demo.ui.toggleReasoning(reasoningRowId)}
              >
                Toggle reasoning
              </Button>
            ) : null}
            {variantStep !== 0 ? (
              <Text size="xs" c="dimmed" data-kitchen-stream-variant>
                variant step {variantStep}
              </Text>
            ) : null}
            {hasParty ? (
              <Text size="xs" c="dimmed" data-kitchen-stream-names>
                Party cast: {Object.values(demo.memberNames).join(", ")}
              </Text>
            ) : null}
          </Group>
          <div data-kitchen-stream-stage style={STREAM_STAGE_STYLE}>
            <ChatStream
              model={demo.model}
              uiStore={demo.ui}
              pendingTurns={0}
              notice={streamNotice ?? undefined}
              onNotice={(message) => setStreamNotice(message)}
              renderTurn={(item, ctx) =>
                demo.orphan && item.kind === "orphan" ? (
                  <OrphanTail
                    rows={item.tail.map((tail) => tail.row)}
                    ui={demo.ui}
                    stageText={demo.stageText}
                  />
                ) : (
                  <StreamTurn
                    model={demo.model}
                    item={item}
                    ctx={ctx}
                    ui={demo.ui}
                    stageText={demo.stageText}
                    systemRows={
                      item.ordinal === demo.model.items.length - 1
                        ? demo.systemRows
                        : undefined
                    }
                    reasoningFor={(tail) => demo.reasoningFor(tail.row)?.text ?? null}
                    mediaFor={(tail) => demo.mediaFor(tail.row)}
                    onVariant={(_row, delta) =>
                      setVariantStep((value) => value + delta)
                    }
                  />
                )
              }
            />
          </div>
        </Section>

        <ComposerDemoSection />

        <TurnActionsDemoSection />

        <Section title="Overlay stack">
          <Group gap="sm" wrap="wrap">
            <Button variant="default" onClick={pushProbe} disabled={probeId !== null}>
              Push window entry
            </Button>
            <Button
              variant="default"
              onClick={() => {
                if (!probeId) return;
                overlayStack.remove(probeId);
                setProbeId(null);
              }}
              disabled={probeId === null}
            >
              Remove entry
            </Button>
            <Button variant="default" onClick={() => setLastOutcome(overlayStack.handleEscape())}>
              Run Escape
            </Button>
            <Switch
              label="Block Escape with a menu-shaped layer"
              checked={menuBlocker}
              onChange={(event) => setMenuBlocker(event.currentTarget.checked)}
            />
          </Group>
          {menuBlocker ? (
            <Paper withBorder p="xs" data-ui-esc-blocker="">
              <Text size="sm">Menu-shaped blocker is open: Escape closes this first.</Text>
            </Paper>
          ) : null}
          <Text size="sm" data-kitchen-overlay-probe>
            size {overlayStack.size()} / last Escape {lastOutcome ?? "none"}
          </Text>
        </Section>

        <Section title="Z-index probe">
          <Group gap="lg" wrap="wrap" data-kitchen-z-probe>
            <Text size="sm">
              window <Code>{Z.window}</Code>
            </Text>
            <Text size="sm">
              windowMax <Code>{Z.windowMax}</Code>
            </Text>
            <Text size="sm">
              contextMenu <Code>{Z.contextMenu}</Code>
            </Text>
          </Group>
        </Section>

        <Section title="Spotlight registry">
          <Text size="sm" data-kitchen-spotlight-count>
            {spotlightCount} registered action{spotlightCount === 1 ? "" : "s"}. The provider owns the
            one spotlight; this page never mounts a second.
          </Text>
        </Section>

        <Section title="Window layer">
          <div style={WINDOW_STAGE_STYLE}>
            <WindowLayer context={context} tabs={tabs} manager={manager} />
          </div>
        </Section>

        <P4BStages />
      </Stack>
    </div>
  );
}
