// The `renderTurn` implementation (ui-chat-stream.md 9 A2.2, A2.3). The opener
// card comes from `item.kind`; the live tail mounts only while this turn has an
// annotation and the stream is pending or streaming, so a finished ring is
// never visible. Ordinals come from `item.ordinal` only.

import type { CSSProperties, ReactElement, ReactNode } from "react";
import { Badge, Button, Group, Stack, Text } from "@mantine/core";
import { IconMessagePlus } from "@tabler/icons-react";
import { BoundaryCard } from "./boundary-card";
import { GreetingCard } from "./greeting-card";
import { LiveTail } from "./live-tail";
import { MessageCard } from "./message-card";
import { TailGroup } from "./tail-group";
import { EmptyStateBlock } from "../../panels/state-blocks";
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
  /** Rendered above the opener card (a generation error or cancel notice). */
  notice?: ReactNode;
  /** Stops the current generation from the live-tail header or empty tail. */
  onStop?(): void;
  /** Broken tail (R5): generate the missing reply for this turn's opener. */
  onGenerate?(): void;
  generateDisabled?: boolean;
  generateReason?: string;
  /** Live-generation gate for a row's variant stepper. */
  variantGate?(row: TailRow): { disabled: boolean; reason?: string };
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
  notice,
  onStop,
  onGenerate,
  generateDisabled = false,
  generateReason,
  variantGate,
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
      onStop={onStop}
      variantGate={variantGate}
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

  const lastItem = model.items[model.items.length - 1];
  const brokenTail =
    model.status === "broken" &&
    item.kind === "turn" &&
    item.opener !== null &&
    lastItem?.key === item.key;

  return (
    <Stack gap="sm" data-stream-turn-body style={ROOT_STYLE}>
      {notice}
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
      {brokenTail ? (
        <Stack gap="xs" data-ui-surface="chat-empty-tail" data-ui-state="broken" style={ROOT_STYLE}>
          <Group justify="center">
            <Badge size="xs" variant="light" color="gray" data-empty-tail-label>
              No reply yet
            </Badge>
          </Group>
          <EmptyStateBlock
            icon={<IconMessagePlus size={28} />}
            title="This chat ends with your message"
            description="No response has been generated for this turn."
            action={
              <Group gap="xs">
                <Button
                  data-ui-action="generate-reply"
                  size="compact-sm"
                  disabled={generateDisabled}
                  title={generateReason}
                  onClick={onGenerate}
                >
                  Generate reply
                </Button>
                {onStop && generateDisabled ? (
                  <Button
                    data-ui-action="stop-generation"
                    size="compact-sm"
                    variant="light"
                    onClick={onStop}
                  >
                    Stop generation
                  </Button>
                ) : null}
              </Group>
            }
          />
        </Stack>
      ) : null}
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
