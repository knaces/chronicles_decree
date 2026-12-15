// The tail group for one turn (ui-chat-stream.md 8, 8.1, 9 A2.2). It composes
// the header from the annotation stages, nests party replies under the universe
// spine (M-13), draws the live stage slots (store-owned text) and the reserved
// placeholders, and keeps `meta.system` rows in a details popover (4.3). It is
// the only place that reads `stream-ui` for a row's reasoning/media state.

import { useCallback, useId, useState } from "react";
import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ActionIcon, Group, Menu, Popover, Stack, Text, Tooltip } from "@mantine/core";
import {
  IconChevronDown,
  IconChevronUp,
  IconDotsVertical,
  IconInfoCircle,
  IconPlayerStop,
} from "@tabler/icons-react";
import { LiveSlot } from "./live-slot";
import { MessageCard } from "./message-card";
import type { MediaItem } from "./media-block";
import { renderMenuItems } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import { useStageText } from "./stage-text";
import type { StageTextStore } from "./stage-text";
import { useStreamUiValue } from "../state/stream-ui";
import type { StreamUiStore } from "../state/stream-ui";
import type { VariantControlProps } from "./variant-control";
import type {
  ChatTurn,
  Placeholder,
  StageAnnotation,
  TailAnnotation,
  TailRow,
  TurnItem,
} from "./types";

export interface TailGroupProps {
  item: TurnItem;
  /** This turn's tail rows, projection order. */
  rows: TailRow[];
  placeholders: Placeholder[];
  annotation: TailAnnotation | null;
  stageText: StageTextStore;
  ui: StreamUiStore;
  systemRows?: ChatTurn[];
  actions?: (row: TailRow) => MenuAction[];
  groupActions?: MenuAction[];
  /** Replaces the group kebab when supplied (P2-10); absent renders today's DOM. */
  actionBar?: ReactNode;
  onGrowth(): void;
  onText?(stageKey: string, text: string): void;
  onVariant?(row: TailRow, delta: -1 | 1): void;
  /** Stops the current generation; rendered while the annotation is pending. */
  onStop?(): void;
  /** Live-generation gate for a row's variant stepper. */
  variantGate?(row: TailRow): { disabled: boolean; reason?: string };
  /** Party member id -> display name; absent keeps the badge-only card. */
  memberNameFor?(member: number | null): string | null;
  /** Reasoning text per row; `ChatTurn` carries no reasoning field (8). */
  reasoningFor?(row: TailRow): string | null;
  /** Media for an anchored row; the host filters cancelled items (8). */
  mediaFor?(row: TailRow): MediaItem[] | null;
}

const ROOT_STYLE: CSSProperties = { minWidth: 0 };
const HEADER_STYLE: CSSProperties = { minWidth: 0 };

const TITLE_STYLE: CSSProperties = {
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-body)",
  fontWeight: 600,
  color: "var(--ui-text)",
  whiteSpace: "nowrap",
};

const LABEL_STYLE: CSSProperties = {
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  color: "var(--ui-muted)",
  minWidth: 0,
};

const DISCLOSURE_STYLE: CSSProperties = {
  alignSelf: "flex-start",
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  padding: 0,
  border: "none",
  background: "transparent",
  color: "var(--ui-muted)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  cursor: "pointer",
};

const DETAIL_ROW_STYLE: CSSProperties = { minWidth: 0 };

function connectorStyle(live: boolean): CSSProperties {
  return {
    minWidth: 0,
    borderLeft: `2px solid ${
      live ? "var(--ui-accent-soft)" : "var(--ui-border)"
    }`,
    paddingLeft: "var(--ui-space-3)",
  };
}

function selectedCandidate(stage: StageAnnotation): string {
  if (stage.candidates.length === 0) return "";
  const index =
    stage.index >= 0 && stage.index < stage.candidates.length ? stage.index : 0;
  return stage.candidates[index] ?? "";
}

/** Canonical `meta.slot` style key; the aliases resolve in `stage-text.ts`. */
function stageKeyOf(stage: StageAnnotation): string {
  // The annotation carries the key the server streamed under, so a
  // continuation reads `main:continue` instead of resolving to `main`.
  if (stage.slotKey) return stage.slotKey;
  if (stage.stage === "party" && stage.member !== null) return `party:${stage.member}`;
  if (stage.stage === "party") return "party";
  if (stage.stage === "followup") return "followup";
  return "primary";
}

function committedFor(rows: readonly TailRow[], stage: StageAnnotation): boolean {
  return rows.some((row) => {
    if (row.provisional) return false;
    // The committed row id names the stage's own row (a continuation streams
    // under `main:continue` while its row keeps `meta.slot=main`).
    if (stage.committedId !== undefined) return row.row.id === stage.committedId;
    if (stage.slotKey !== undefined) return row.row.meta?.slot === stage.slotKey;
    return (
      row.stage === stage.stage && (row.row.member ?? null) === stage.member
    );
  });
}

function annotationFor(
  annotation: TailAnnotation | null,
  row: TailRow,
): StageAnnotation | null {
  if (!annotation) return null;
  // The committed row id names its own stage; a continuation row keeps
  // `meta.slot=main`, so the stage kind alone would resolve to the identity
  // stage of the anchor row.
  const committed = annotation.stages.find(
    (stage) => stage.committedId !== undefined && stage.committedId === row.row.id,
  );
  if (committed) return committed;
  return (
    annotation.stages.find(
      (stage) =>
        stage.stage === row.stage &&
        stage.member === (row.row.member ?? null),
    ) ?? null
  );
}

function partyCount(
  annotation: TailAnnotation | null,
  rows: readonly TailRow[],
): number {
  const members = new Set<number>();
  if (annotation) {
    for (const stage of annotation.stages) {
      if (stage.stage === "party" && stage.member !== null) {
        members.add(stage.member);
      }
    }
  }
  if (members.size === 0) {
    for (const row of rows) {
      if (row.stage === "party") members.add(row.row.member ?? -1);
    }
  }
  return members.size;
}

function hasStage(
  annotation: TailAnnotation | null,
  rows: readonly TailRow[],
  stage: StageAnnotation["stage"],
): boolean {
  if (annotation) return annotation.stages.some((entry) => entry.stage === stage);
  return rows.some((row) => row.stage === stage);
}

function compositionLabel(
  annotation: TailAnnotation | null,
  rows: readonly TailRow[],
  partyCollapsed: boolean,
): string {
  let label = "Universe";
  if (hasStage(annotation, rows, "party")) {
    const count = partyCount(annotation, rows);
    if (partyCollapsed) {
      label += ` + Party: ${count} replies`;
    } else if (count > 0) {
      label += ` + Party (${count})`;
    } else {
      label += " + Party";
    }
  }
  if (hasStage(annotation, rows, "followup")) label += " + Follow-up";
  return label;
}

function VariantsFor({
  annotation,
  row,
  onVariant,
  variantGate,
  onStop,
}: {
  annotation: TailAnnotation | null;
  row: TailRow;
  onVariant?: (row: TailRow, delta: -1 | 1) => void;
  variantGate?: (row: TailRow) => { disabled: boolean; reason?: string };
  onStop?: () => void;
}): VariantControlProps | null {
  const stage = annotationFor(annotation, row);
  if (!stage || stage.candidates.length <= 1 || !onVariant) return null;
  const gate = variantGate ? variantGate(row) : { disabled: false };
  return {
    index: stage.index,
    total: stage.candidates.length,
    onPrev: () => onVariant(row, -1),
    onNext: () => onVariant(row, 1),
    disabled: gate.disabled,
    disabledReason: gate.reason,
    onStop,
  };
}

function TailRowCard({
  row,
  annotation,
  ui,
  actions,
  onVariant,
  variantGate,
  onStop,
  memberNameFor,
  reasoningFor,
  mediaFor,
}: {
  row: TailRow;
  annotation: TailAnnotation | null;
  ui: StreamUiStore;
  actions?: (row: TailRow) => MenuAction[];
  onVariant?: (row: TailRow, delta: -1 | 1) => void;
  variantGate?: (row: TailRow) => { disabled: boolean; reason?: string };
  onStop?: () => void;
  memberNameFor?(member: number | null): string | null;
  reasoningFor?(row: TailRow): string | null;
  mediaFor?(row: TailRow): MediaItem[] | null;
}): ReactElement {
  const id = row.row.id;
  const reasoningExpanded = useStreamUiValue(
    ui,
    (state) => state.reasoning[String(id)] === true,
  );
  const mediaExpanded = useStreamUiValue(
    ui,
    (state) => state.media[String(id)] === true,
  );

  const reasoningText = reasoningFor ? reasoningFor(row) : null;
  const mediaItems = mediaFor ? mediaFor(row) : null;
  const variants = VariantsFor({ annotation, row, onVariant, variantGate, onStop });

  return (
    <MessageCard
      row={row.row}
      stage={row.stage}
      provisional={row.provisional}
      edited={row.provisional ? undefined : row.row.meta?.edited === true}
      memberName={memberNameFor ? memberNameFor(row.row.member ?? null) : null}
      variants={variants}
      reasoning={
        reasoningText === null
          ? null
          : {
              text: reasoningText,
              expanded: reasoningExpanded,
              onToggle: () => ui.toggleReasoning(id),
            }
      }
      media={
        mediaItems && mediaItems.length > 0
          ? {
              items: mediaItems,
              expanded: mediaExpanded,
              onToggle: () => ui.toggleMedia(id),
            }
          : null
      }
      actions={actions ? actions(row) : []}
      stale={row.row.meta?.prompt?.stale === true}
    />
  );
}

function StageLive({
  stage,
  stageKey,
  hasPlaceholder,
  memberName,
  stageText,
  onGrowth,
  onText,
}: {
  stage: StageAnnotation;
  stageKey: string;
  hasPlaceholder: boolean;
  memberName?: string | null;
  stageText: StageTextStore;
  onGrowth(): void;
  onText?(stageKey: string, text: string): void;
}): ReactElement | null {
  const stored = useStageText(stageText, stageKey);
  // The store owns live text; the annotation candidate is the last projection
  // snapshot, used only until the host writes the stage.
  const text = stored !== "" ? stored : selectedCandidate(stage);
  const report = useCallback(
    (next: string) => onText?.(stageKey, next),
    [onText, stageKey],
  );

  if (text === "" && !hasPlaceholder) return null;
  return (
    <LiveSlot
      stage={stage}
      text={text}
      memberName={memberName}
      onGrowth={onGrowth}
      onText={report}
    />
  );
}

export function TailGroup({
  item,
  rows,
  placeholders,
  annotation,
  stageText,
  ui,
  systemRows = [],
  actions,
  groupActions = [],
  actionBar,
  onGrowth,
  onText,
  onVariant,
  onStop,
  variantGate,
  memberNameFor,
  reasoningFor,
  mediaFor,
}: TailGroupProps): ReactElement {
  const [partyCollapsed, setPartyCollapsed] = useState(false);
  // `useId` yields `:r0:`; the colons are stripped so the id is selector-safe.
  const partyId = `party-${useId().replace(/:/g, "")}`;

  const primaryRows = rows.filter((row) => row.stage === "primary");
  const partyRows = rows.filter((row) => row.stage === "party");
  const followupRows = rows.filter((row) => row.stage === "followup");

  const liveEntries = (annotation?.stages ?? [])
    .filter((stage) => !committedFor(rows, stage))
    .map((stage) => {
      const placeholder =
        placeholders.find(
          (entry) =>
            entry.stage === stage.stage && entry.member === stage.member,
        ) ?? null;
      return {
        stage,
        placeholder,
        key: `${stage.stage}:${stage.member ?? "x"}`,
        position: placeholder?.reservedPosition ?? Number.MAX_SAFE_INTEGER,
      };
    })
    .sort((a, b) => a.position - b.position);

  const claimed = new Set<Placeholder>();
  for (const entry of liveEntries) {
    if (entry.placeholder) claimed.add(entry.placeholder);
  }
  const reserved = placeholders
    .filter((placeholder) => !claimed.has(placeholder))
    .sort((a, b) => a.reservedPosition - b.reservedPosition);

  const showParty =
    partyRows.length > 0 || hasStage(annotation, rows, "party");
  const composition = compositionLabel(annotation, rows, partyCollapsed);

  const renderRow = (row: TailRow): ReactElement => (
    <TailRowCard
      key={row.row.id}
      row={row}
      annotation={annotation}
      ui={ui}
      actions={actions}
      onVariant={onVariant}
      variantGate={variantGate}
      onStop={onStop}
      memberNameFor={memberNameFor}
      reasoningFor={reasoningFor}
      mediaFor={mediaFor}
    />
  );

  const stopControl =
    annotation?.pending === true && onStop ? (
      <Tooltip label="Stop generation">
        <ActionIcon
          aria-label="Stop generation"
          data-stream-stop
          variant="subtle"
          size="sm"
          onClick={onStop}
        >
          <IconPlayerStop size={16} aria-hidden />
        </ActionIcon>
      </Tooltip>
    ) : null;

  return (
    <Stack gap="sm" data-ui-surface="chat-tail" style={ROOT_STYLE}>
      <Group gap="xs" justify="space-between" wrap="nowrap" style={HEADER_STYLE}>
        <Group gap="xs" wrap="nowrap" style={HEADER_STYLE}>
          <Text data-stream-tail-title style={TITLE_STYLE}>
            Turn {item.ordinal}
          </Text>
          <Text data-stream-composition style={LABEL_STYLE}>
            {composition}
          </Text>
        </Group>
        <Group gap="xs" wrap="nowrap">
          {stopControl}
          {systemRows.length > 0 ? (
            // The details sheet is sized against the viewport, not a fixed 320px:
            // at 320px wide, 92vw is narrower than the old fixed width.
            <Popover withinPortal position="bottom-end" shadow="md" width="min(320px, 92vw)">
              <Popover.Target>
                <ActionIcon aria-label="Details" variant="subtle" size="sm">
                  <IconInfoCircle size={16} aria-hidden />
                </ActionIcon>
              </Popover.Target>
              <Popover.Dropdown style={{ maxWidth: "92vw" }}>
                <Stack gap="xs" data-stream-details-panel>
                  {systemRows.map((row) => (
                    <Stack
                      key={row.id}
                      gap={0}
                      data-system-row={row.id}
                      style={DETAIL_ROW_STYLE}
                    >
                      <Text size="xs" fw={600}>
                        {row.role} · origin {row.origin ?? "unknown"}
                      </Text>
                      <Text size="xs">position {row.position}</Text>
                      <Text size="xs" lineClamp={1}>
                        {row.text}
                      </Text>
                    </Stack>
                  ))}
                </Stack>
              </Popover.Dropdown>
            </Popover>
          ) : null}
          {actionBar !== undefined ? (
            actionBar
          ) : groupActions.length > 0 ? (
            <Menu withinPortal position="bottom-end" shadow="md">
              <Menu.Target>
                <ActionIcon aria-label="Tail actions" variant="subtle" size="sm">
                  <IconDotsVertical size={16} aria-hidden />
                </ActionIcon>
              </Menu.Target>
              <Menu.Dropdown>
                {renderMenuItems(groupActions, item)}
              </Menu.Dropdown>
            </Menu>
          ) : null}
        </Group>
      </Group>

      <Stack gap="sm" data-stream-connector style={connectorStyle(annotation !== null)}>
        {primaryRows.map(renderRow)}
        {showParty ? (
          <Stack gap="sm" data-stream-party style={ROOT_STYLE}>
            <button
              type="button"
              data-stream-party-toggle
              aria-expanded={!partyCollapsed}
              aria-controls={partyId}
              onClick={() => setPartyCollapsed((value) => !value)}
              style={DISCLOSURE_STYLE}
            >
              {partyCollapsed
                ? `Party: ${partyCount(annotation, rows)} replies`
                : "Party"}
              {partyCollapsed ? (
                <IconChevronDown size={14} aria-hidden />
              ) : (
                <IconChevronUp size={14} aria-hidden />
              )}
            </button>
            {/* The controlled body stays mounted (hidden while collapsed) so the
                toggle's `aria-controls` always resolves to a live element. */}
            <div id={partyId} data-stream-party-rows hidden={partyCollapsed}>
              {partyCollapsed ? null : partyRows.map(renderRow)}
            </div>
          </Stack>
        ) : null}
        {followupRows.map(renderRow)}

        {liveEntries.map((entry) => (
          <StageLive
            key={entry.key}
            stage={entry.stage}
            stageKey={stageKeyOf(entry.stage)}
            hasPlaceholder={entry.placeholder !== null}
            memberName={
              memberNameFor && entry.stage.stage === "party"
                ? memberNameFor(entry.stage.member)
                : null
            }
            stageText={stageText}
            onGrowth={onGrowth}
            onText={onText}
          />
        ))}

        {reserved.map((placeholder) => (
          <LiveSlot
            key={`${placeholder.stage}:${placeholder.member ?? "x"}:${placeholder.afterRowId}:${placeholder.reservedPosition}`}
            stage={{
              stage: placeholder.stage,
              member: placeholder.member,
              candidates: [],
              index: 0,
              pending: true,
            }}
            text=""
            onGrowth={onGrowth}
          />
        ))}
      </Stack>
    </Stack>
  );
}
