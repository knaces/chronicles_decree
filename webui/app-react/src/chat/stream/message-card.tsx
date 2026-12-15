// One assistant message card (ui-chat-stream.md 8, 8.1, 9 A2.2). The row is the
// render source (M-1): a live attempt without a committed row passes
// `row: null` and its text separately, so no synthetic row id ever leaks into
// scroll anchoring. Stage supplies the badge and the start-border colour;
// `provisional` hides the identity metadata. Kebab and right-click share one
// `Menu` and one `MenuAction[]` (P2 F-10). `CardMenu` is the shared menu shell;
// the boundary and greeting cards import it rather than forking the pattern.
// Footer copy is Mantine `CopyButton`: its own "Copied" flash and timer.

import { useCallback, useRef, useState } from "react";
import type {
  CSSProperties,
  KeyboardEvent as ReactKeyboardEvent,
  ReactElement,
  ReactNode,
} from "react";
import {
  ActionIcon,
  Badge,
  CopyButton,
  Group,
  Menu,
  Paper,
  Popover,
  Text,
  Tooltip,
} from "@mantine/core";
import { IconCheck, IconCopy, IconDots, IconDotsVertical } from "@tabler/icons-react";
import { MarkdownStream } from "./markdown-stream";
import { MediaBlock } from "./media-block";
import type { MediaBlockProps } from "./media-block";
import { ReasoningBlock } from "./reasoning-block";
import { VariantControl } from "./variant-control";
import type { VariantControlProps } from "./variant-control";
import { renderMenuItems } from "../../shell/menu";
import type { MenuAction } from "../../shell/menu";
import type { ChatTurn, Stage } from "./types";

export interface MessageCardProps {
  /** null = live attempt with no committed row. */
  row: ChatTurn | null;
  stage: Stage;
  provisional: boolean;
  /** Body text while `row` is null; a committed row always wins. */
  text?: string;
  memberName?: string | null;
  variants?: VariantControlProps | null;
  reasoning?: { text: string; expanded: boolean; onToggle(): void } | null;
  media?: MediaBlockProps | null;
  actions?: MenuAction[];
  /** Replaces the internal kebab when supplied (P2-10); absent renders today's DOM. */
  actionBar?: ReactNode;
  live?: boolean;
  edited?: boolean;
  compressed?: boolean;
  stale?: boolean;
  /** Caret follows this flag (only while `live`). */
  streaming?: boolean;
}

const STAGE_LABEL: Record<Stage, string> = {
  primary: "Universe",
  party: "Party",
  followup: "Follow-up",
};

const STAGE_COLOR: Record<Stage, string> = {
  primary: "var(--ui-accent)",
  party: "var(--ui-success)",
  followup: "var(--ui-accent)",
};

const CARD_STYLE: CSSProperties = {
  minWidth: 0,
  borderLeftWidth: 3,
  borderLeftStyle: "solid",
  background: "var(--ui-panel)",
};

const HEADER_STYLE: CSSProperties = { minWidth: 0 };

const SPEAKER_STYLE: CSSProperties = {
  minWidth: 0,
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-body)",
  fontWeight: 600,
  color: "var(--ui-text)",
};

const META_STYLE: CSSProperties = {
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
  color: "var(--ui-muted)",
  whiteSpace: "nowrap",
};

const BODY_STYLE: CSSProperties = { marginTop: "var(--ui-space-2)", minWidth: 0 };
const SECTION_STYLE: CSSProperties = { marginTop: "var(--ui-space-2)", minWidth: 0 };
const FOOTER_STYLE: CSSProperties = { marginTop: "var(--ui-space-2)" };
const MENU_ANCHOR_STYLE: CSSProperties = { minWidth: 0 };

/** `HH:MM` in the reader's zone; committed rows only. */
function formatTime(ts: number): string {
  if (!Number.isFinite(ts) || ts <= 0) return "";
  const date = new Date(ts * 1000);
  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  return `${hours}:${minutes}`;
}

export interface CardMenuProps {
  actions: MenuAction[];
  target: unknown;
  children(openMenu: () => void): ReactNode;
}

/**
 * One `Menu` per card: the kebab and the card context menu open the same
 * controlled dropdown, so both paths render the identical action list.
 */
export function CardMenu({ actions, target, children }: CardMenuProps): ReactElement {
  const [opened, setOpened] = useState(false);
  const anchorRef = useRef<HTMLDivElement | null>(null);
  const openMenu = useCallback(() => setOpened(true), []);

  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const isContextKey =
      event.key === "ContextMenu" || (event.key === "F10" && event.shiftKey);
    if (!isContextKey || actions.length === 0) return;
    event.preventDefault();
    setOpened(true);
  };

  return (
    <Menu opened={opened} onChange={setOpened} withinPortal position="bottom-end" shadow="md">
      <Menu.ContextMenu disabled={actions.length === 0}>
        <div ref={anchorRef} onKeyDown={onKeyDown} style={MENU_ANCHOR_STYLE}>
          {children(openMenu)}
        </div>
      </Menu.ContextMenu>
      <Menu.Dropdown>{renderMenuItems(actions, target)}</Menu.Dropdown>
    </Menu>
  );
}

export function MessageCard({
  row,
  stage,
  provisional,
  text,
  memberName,
  variants,
  reasoning,
  media,
  actions = [],
  actionBar,
  live = false,
  edited = false,
  compressed = false,
  stale = false,
  streaming = false,
}: MessageCardProps): ReactElement {
  const bodyText = row ? row.text : (text ?? "");
  const time = row && !provisional ? formatTime(row.ts) : "";
  const showMeta = row !== null && !provisional;

  const badges: ReactElement[] = [
    <Badge key="stage" size="xs" variant="light">
      {STAGE_LABEL[stage]}
    </Badge>,
  ];
  if (row?.meta?.phase === "continue") {
    badges.push(
      <Badge key="continue" size="xs" variant="outline">
        Continue
      </Badge>,
    );
  }
  if (edited) {
    badges.push(
      <Badge key="edited" size="xs" variant="outline" color="gray">
        Edited
      </Badge>,
    );
  }
  if (compressed) {
    badges.push(
      <Badge key="compressed" size="xs" variant="outline" color="gray">
        Compressed
      </Badge>,
    );
  }
  if (stale) {
    badges.push(
      <Badge key="stale" size="xs" variant="outline" color="yellow">
        Stale
      </Badge>,
    );
  }
  const visibleBadges = badges.slice(0, 3);
  const overflowBadges = badges.slice(3);

  return (
    <CardMenu actions={actions} target={row}>
      {(openMenu) => (
        <Paper
          data-ui-surface="chat-message"
          data-role="message"
          data-stream-stage={stage}
          data-stream-row={row ? row.id : undefined}
          data-stream-live={live ? "true" : undefined}
          p="sm"
          radius="sm"
          style={{ ...CARD_STYLE, borderLeftColor: STAGE_COLOR[stage] }}
        >
          <Group gap="xs" justify="space-between" wrap="nowrap" style={HEADER_STYLE}>
            <Group gap="xs" wrap="nowrap" style={HEADER_STYLE}>
              {visibleBadges}
              {memberName ? (
                <Text lineClamp={1} style={SPEAKER_STYLE}>
                  {memberName}
                </Text>
              ) : null}
              {overflowBadges.length > 0 ? (
                <Popover withinPortal position="bottom-start" shadow="md">
                  <Popover.Target>
                    <ActionIcon aria-label="More badges" variant="subtle" size="sm">
                      <IconDots size={14} aria-hidden />
                    </ActionIcon>
                  </Popover.Target>
                  <Popover.Dropdown>
                    <Group gap={4} wrap="wrap">
                      {overflowBadges}
                    </Group>
                  </Popover.Dropdown>
                </Popover>
              ) : null}
              {showMeta ? <Text style={META_STYLE}>#{row.id}</Text> : null}
            </Group>
            {time !== "" ? <Text style={META_STYLE}>{time}</Text> : null}
          </Group>

          <div style={BODY_STYLE}>
            <MarkdownStream
              text={bodyText}
              streaming={streaming}
              caret={live && streaming}
            />
          </div>

          {reasoning ? (
            <div data-stream-section="reasoning" style={SECTION_STYLE}>
              <ReasoningBlock
                text={reasoning.text}
                expanded={reasoning.expanded}
                onToggle={reasoning.onToggle}
              />
            </div>
          ) : null}

          {media ? (
            <div data-stream-section="media" style={SECTION_STYLE}>
              <MediaBlock {...media} />
            </div>
          ) : null}

          <Group gap="xs" justify="space-between" wrap="nowrap" style={FOOTER_STYLE}>
            <Group gap="xs" wrap="nowrap">
              <CopyButton value={bodyText}>
                {({ copied, copy }) => (
                  <Tooltip label={copied ? "Copied" : "Copy"}>
                    <ActionIcon
                      aria-label="Copy text"
                      variant="subtle"
                      size="sm"
                      onClick={copy}
                      data-ui-copy={copied ? "copied" : "idle"}
                    >
                      {copied ? (
                        <IconCheck size={14} aria-hidden />
                      ) : (
                        <IconCopy size={14} aria-hidden />
                      )}
                    </ActionIcon>
                  </Tooltip>
                )}
              </CopyButton>
              {variants ? <VariantControl {...variants} /> : null}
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
        </Paper>
      )}
    </CardMenu>
  );
}
