// The greeting card (ui-chat-stream.md 8, 8.1, 9 A2.2; M-19). A greeting is a
// turn opener with prefilled content: same card anatomy and ordinal as a turn,
// but no regenerate entries because there is nothing to generate. The start
// border uses `--ui-dialogue` for the spec's violet accent.

import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ActionIcon, Badge, Group, Paper, Text, Tooltip } from "@mantine/core";
import { IconDotsVertical } from "@tabler/icons-react";
import { CardMenu } from "./message-card";
import { MarkdownStream } from "./markdown-stream";
import { VariantControl } from "./variant-control";
import type { VariantControlProps } from "./variant-control";
import type { MenuAction } from "../../shell/menu";
import type { ChatTurn } from "./types";

export interface GreetingCardProps {
  row: ChatTurn;
  ordinal: number;
  variants?: VariantControlProps | null;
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
  borderLeftColor: "var(--ui-dialogue)",
  background: "var(--ui-panel)",
};

const HEADER_STYLE: CSSProperties = { minWidth: 0 };

const META_STYLE: CSSProperties = {
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  color: "var(--ui-muted)",
  whiteSpace: "nowrap",
};

const BODY_STYLE: CSSProperties = { marginTop: "var(--ui-space-2)", minWidth: 0 };
const FOOTER_STYLE: CSSProperties = { marginTop: "var(--ui-space-2)" };

export function GreetingCard({
  row,
  ordinal,
  variants,
  actions = [],
  actionBar,
}: GreetingCardProps): ReactElement {
  return (
    <CardMenu actions={actions} target={row}>
      {(openMenu) => (
        <Paper
          data-ui-surface="chat-greeting"
          data-stream-row={row.id}
          p="sm"
          radius="sm"
          style={CARD_STYLE}
        >
          <Group gap="xs" justify="space-between" wrap="nowrap" style={HEADER_STYLE}>
            <Group gap="xs" wrap="nowrap" style={HEADER_STYLE}>
              <Text style={META_STYLE}>Turn {ordinal}</Text>
              <Badge size="xs" variant="light" color="violet">
                Greeting
              </Badge>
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
          {variants ? (
            <Group gap="xs" justify="space-between" wrap="nowrap" style={FOOTER_STYLE}>
              <Group gap="xs" wrap="nowrap">
                <VariantControl {...variants} />
              </Group>
            </Group>
          ) : null}
        </Paper>
      )}
    </CardMenu>
  );
}
