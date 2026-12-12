// The `renderTurn` implementation (ui-chat-stream.md 9 A2.2, A2.3). The opener
// card comes from `item.kind`; the live tail mounts only while this turn has an
// annotation and the stream is pending or streaming, so a finished ring is
// never visible. Ordinals come from `item.ordinal` only.

import type { CSSProperties, ReactElement } from "react";
import { Stack, Text } from "@mantine/core";
import { BoundaryCard } from "./boundary-card";
import { GreetingCard } from "./greeting-card";
import { LiveTail } from "./live-tail";
import { MessageCard } from "./message-card";
import { TailGroup } from "./tail-group";
import type { StreamTurnContext } from "./chat-stream";
import type { MediaItem } from "./media-block";
import type { StageTextStore } from "./stage-text";
import type { StreamUiStore } from "../state/stream-ui";
import type { MenuAction } from "../../shell/menu";
import type { VariantControlProps } from "./variant-control";
import type { ChatTurn, Stage, StreamModel, TailRow, TurnItem } from "./types";

export interface StreamTurnProps {
  model: StreamModel;
  item: TurnItem;
  ctx: StreamTurnContext;
  ui: StreamUiStore;
  stageText: StageTextStore;
  systemRows?: ChatTurn[];
  actions?: (row: TailRow) => MenuAction[];
  groupActions?: MenuAction[];
  openerActions?: MenuAction[];
  openerVariants?: VariantControlProps | null;
  onVariant?(row: TailRow, delta: -1 | 1): void;
  /** Party member id -> display name; absent keeps the badge-only card. */
  memberNameFor?(member: number | null): string | null;
  /** Reasoning text per row; `ChatTurn` carries none (8). */
  reasoningFor?(row: TailRow): string | null;
  /** Media for an anchored row; the host filters cancelled items (8). */
  mediaFor?(row: TailRow): MediaItem[] | null;
}

const ROOT_STYLE: CSSProperties = { minWidth: 0 };

const TITLE_STYLE: CSSProperties = {
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-body)",
  fontWeight: 600,
  color: "var(--ui-text)",
};

const ORPHAN_CONNECTOR_STYLE: CSSProperties = {
  minWidth: 0,
  borderLeft: "2px solid var(--ui-border)",
  paddingLeft: "var(--ui-space-3)",
};

function orphanStage(row: ChatTurn): Stage {
  const slot = row.meta?.slot ?? "";
  if (slot.startsWith("party")) return "party";
  if (slot.startsWith("universe")) return "followup";
  return "primary";
}

export function StreamTurn({
  model,
  item,
  ctx,
  ui,
  stageText,
  systemRows,
  actions,
  groupActions,
  openerActions = [],
  openerVariants = null,
  onVariant,
  memberNameFor,
  reasoningFor,
  mediaFor,
}: StreamTurnProps): ReactElement {
  if (item.kind === "orphan") {
    return (
      <OrphanTail
        rows={item.tail.map((row) => row.row)}
        ui={ui}
        stageText={stageText}
        memberNameFor={memberNameFor}
      />
    );
  }

  const hasTail =
    item.tail.length > 0 || item.annotation !== null || ctx.placeholders.length > 0;
  const tail = hasTail ? (
    <TailGroup
      item={item}
      rows={item.tail}
      placeholders={ctx.placeholders}
      annotation={item.annotation}
      stageText={stageText}
      ui={ui}
      systemRows={systemRows}
      actions={actions}
      groupActions={groupActions}
      onGrowth={ctx.onGrowth}
      onVariant={onVariant}
      memberNameFor={memberNameFor}
      reasoningFor={reasoningFor}
      mediaFor={mediaFor}
    />
  ) : null;

  const liveState =
    item.annotation !== null &&
    (model.status === "pending" || model.status === "streaming")
      ? model.status
      : null;
  const body =
    tail && liveState ? (
      <LiveTail state={liveState} progress={model.progress}>
        {tail}
      </LiveTail>
    ) : (
      tail
    );

  return (
    <Stack gap="sm" data-stream-turn-body style={ROOT_STYLE}>
      {item.kind === "greeting" && item.opener ? (
        <GreetingCard
          row={item.opener}
          ordinal={item.ordinal}
          variants={openerVariants}
          actions={openerActions}
        />
      ) : item.opener ? (
        <BoundaryCard
          row={item.opener}
          ordinal={item.ordinal}
          actions={openerActions}
        />
      ) : null}
      {body}
    </Stack>
  );
}

/**
 * Pre-boundary rows (autopilot strays). No boundary opens the list and no
 * annotation covers it, so `ui` and `stageText` are unused by contract.
 */
export function OrphanTail({
  rows,
  memberNameFor,
}: {
  rows: ChatTurn[];
  ui: StreamUiStore;
  stageText: StageTextStore;
  memberNameFor?(member: number | null): string | null;
}): ReactElement {
  return (
    <Stack gap="sm" data-ui-surface="chat-orphan" style={ROOT_STYLE}>
      <Text data-stream-tail-title style={TITLE_STYLE}>
        Ungrouped
      </Text>
      <Stack gap="sm" data-stream-connector style={ORPHAN_CONNECTOR_STYLE}>
        {rows.map((row) => (
          <MessageCard
            key={row.id}
            row={row}
            stage={orphanStage(row)}
            provisional={row.ts === 0}
            memberName={memberNameFor ? memberNameFor(row.member ?? null) : null}
          />
        ))}
      </Stack>
    </Stack>
  );
}
