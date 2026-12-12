// Dev-only kitchen sink (ui-foundation.md 13.5, F-17). NOT mounted in
// `main.ts` and registered in no router: it is the manual test bed for every
// landed P2 primitive (theme sample, state kit, dialogs, job dock, live border,
// overlay stack, z-index band, window layer, spotlight registry count).
//
// It reads rows through `state/rows.ts` and never writes one; every demo state
// is local. Two local `TabDef`s back the demo windows and are unregistered on
// unmount. No `SpotlightShell` mount: the provider already owns the one
// spotlight, so this page only reports the registry size. No URL import.

import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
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
import { ChatStream } from "../chat/stream/chat-stream";
import { OrphanTail, StreamTurn } from "../chat/stream/stream-turn";
import { buildStreamDemo, STREAM_DEMO_SCENARIOS } from "./stream-demo";
import type { StreamDemoScenario } from "./stream-demo";

export interface KitchenSinkProps {
  context: { rows: Map<string, RowStore>; uiId?: string };
  tabs: TabRegistry;
}

const DEMO_WINDOW_KEYS = ["dev.kitchen-sink.alpha", "dev.kitchen-sink.beta"] as const;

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

function Section({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <Title order={3} size="h5">
          {title}
        </Title>
        {children}
      </Stack>
    </Paper>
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
      </Stack>
    </div>
  );
}
