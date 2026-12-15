// The boundary card (ui-chat-stream.md 8, 8.1, 9 A2.2). It renders the DB
// `role=user` row and nothing else (M-1): the card is a hard delimiter, never a
// bubble, so it spans the stream width with `min-width:0` and no prose measure
// cap (design spec 1.2, O-07).

import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ActionIcon, Badge, Group, Paper, Text, Tooltip } from "@mantine/core";
import { IconDotsVertical } from "@tabler/icons-react";
import { CardMenu } from "./message-card";
import { MarkdownStream } from "./markdown-stream";
import type { MenuAction } from "../../shell/menu";
import type { ChatTurn } from "./types";

export interface BoundaryCardProps {
  row: ChatTurn;
  ordinal: number;
  actions?: MenuAction[];
  /** Replaces the internal kebab when supplied (P2-10); absent renders today's DOM. */
  actionBar?: ReactNode;
}

const CARD_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  minWidth: 0,
  borderLeftWidth: 3,
  borderLeftStyle: "solid",
  borderLeftColor: "var(--ui-border-strong)",
  background: "var(--ui-panel-raised)",
};

const HEADER_STYLE: CSSProperties = { minWidth: 0 };

const META_STYLE: CSSProperties = {
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  color: "var(--ui-muted)",
  whiteSpace: "nowrap",
};

const BODY_STYLE: CSSProperties = { marginTop: "var(--ui-space-2)", minWidth: 0 };

export function BoundaryCard({
  row,
  ordinal,
  actions = [],
  actionBar,
}: BoundaryCardProps): ReactElement {
  return (
    <CardMenu actions={actions} target={row}>
      {(openMenu) => (
        <Paper
          data-ui-surface="chat-boundary"
          data-role="boundary"
          data-stream-row={row.id}
          p="sm"
          radius="sm"
          style={CARD_STYLE}
        >
          <Group gap="xs" justify="space-between" wrap="nowrap" style={HEADER_STYLE}>
            <Group gap="xs" wrap="nowrap" style={HEADER_STYLE}>
              <Badge size="xs" variant="light">
                You
              </Badge>
              <Text style={META_STYLE}>#{row.id}</Text>
              <Text style={META_STYLE}>Turn {ordinal}</Text>
            </Group>
            {actionBar !== undefined ? (
              actionBar
            ) : actions.length > 0 ? (
              <Tooltip label="Message actions">
                <ActionIcon
                  aria-label="Message actions"
                  variant="subtle"
                  size="sm"
                  onClick={openMenu}
                >
                  <IconDotsVertical size={16} aria-hidden />
                </ActionIcon>
              </Tooltip>
            ) : null}
          </Group>
          <div style={BODY_STYLE}>
            <MarkdownStream text={row.text} />
          </div>
        </Paper>
      )}
    </CardMenu>
  );
}
