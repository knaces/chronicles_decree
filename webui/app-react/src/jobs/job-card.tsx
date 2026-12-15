// Job card (ui-composer-jobs.md C-14; ui-design-spec.md 3.7, C-17).
// One record in, one card out: the card keeps no state, no phase mirror, and no
// timer. `data-ui-state` is the presentation label from `jobStatusLabel`, never
// a component-local flag; `paused`/`failed` stay derived labels.
//
// Load-bearing rules:
// - Actions are Stop (live only) / Open / Regenerate (image kinds, terminal,
//   chat + image ids) / Dismiss (terminal only) plus a copy-id overflow. No
//   job-level Retry (A-3).
// - One action list, two renderings: non-compact is the inline button row,
//   `compact` (a narrow host: the 220-420 px rail) moves the same actions into
//   the kebab menu and renders no inline row. Same `data-job-action` ids both
//   ways, so callers and tests select one vocabulary.
// - `throttled` renders `Retry in Ns` from `retryAfter` as a label, not a
//   button: the server owns the retry.
// - Copy id is Mantine `CopyButton`; the "Copied" flash is its own state and
//   timer, never a card-local flag (ui-design-spec.md 0.4).
// - The leading thumbnail is the card's only image link and opens the shared
//   media facade (`src/media/media-facade.ts`); the card renders no viewer.
// - No `.css`: inline `CSSProperties` with `var(--ui-*)` tokens only.

import type { CSSProperties, ReactElement } from "react";
import {
  ActionIcon,
  Badge,
  Button,
  Card,
  CopyButton,
  Group,
  Image,
  Menu,
  Progress,
  Stack,
  Text,
  ThemeIcon,
  Tooltip,
} from "@mantine/core";
import {
  IconAlertCircle,
  IconAlertTriangle,
  IconBan,
  IconCheck,
  IconCircleCheck,
  IconClock,
  IconCopy,
  IconDots,
  IconExternalLink,
  IconLoader,
  IconPlayerStop,
  IconRefresh,
} from "@tabler/icons-react";
import { isTerminalPhase } from "./job-types";
import type { JobRecord } from "./job-types";
import { jobStatusLabel } from "./job-selectors";
import type { JobPresentationStatus } from "./job-selectors";
import { openMediaThumbnail } from "../media/media-facade";

export interface JobCardProps {
  record: JobRecord;
  onOpen: (id: string) => void;
  onCancel: (id: string) => void;
  onDismiss: (id: string) => void;
  /** Image kinds only; the existing image endpoint, never a blind resend. */
  onRegenerate?: (id: string) => void;
  /**
   * Compact row for the Queue rail (R-17): the same status vocabulary and
   * actions, with the leading thumbnail/icon, live draft, elapsed metadata, and
   * running progress hidden. The prompt subtitle stays so two queued replies
   * remain distinguishable. Every action lives in the kebab menu because an
   * inline row does not fit the 220 px rail; a wide compact host keeps the menu
   * rather than re-introducing a breakpoint. Never a second card component.
   */
  compact?: boolean;
  /** Offline/transport reason: disables Stop and renders the visible reason. */
  cancelDisabledReason?: string;
}

const CARD_STYLE: CSSProperties = { minWidth: 0 };

const LEADING_STYLE: CSSProperties = { flex: "0 0 40px", width: 40, height: 40 };

/** The thumbnail keeps the leading 40px slot and gains the facade click. */
const THUMB_BUTTON_STYLE: CSSProperties = {
  ...LEADING_STYLE,
  padding: 0,
  border: "none",
  background: "transparent",
  cursor: "zoom-in",
};

const BODY_STYLE: CSSProperties = { minWidth: 0, flex: 1 };

const STATUS_COLOR: Record<JobPresentationStatus, string> = {
  queued: "gray",
  running: "blue",
  paused: "yellow",
  done: "green",
  failed: "red",
  cancelled: "gray",
};

function statusIcon(status: JobPresentationStatus): ReactElement {
  switch (status) {
    case "queued":
      return <IconClock size={20} />;
    case "running":
      return <IconLoader size={20} />;
    case "paused":
      return <IconAlertCircle size={20} />;
    case "done":
      return <IconCircleCheck size={20} />;
    case "failed":
      return <IconAlertTriangle size={20} />;
    case "cancelled":
      return <IconBan size={20} />;
  }
}

function isLive(record: JobRecord): boolean {
  return record.phase === "queued" || record.phase === "running";
}

function isImageKind(record: JobRecord): boolean {
  return record.kind === "image" || record.kind === "entity_image";
}

/** Seconds from `startedAt` (or creation) to `finishedAt` (or now). */
function elapsedLabel(record: JobRecord): string {
  const start = record.startedAt ?? record.createdAt;
  if (!(start > 0)) return "";
  const end = record.finishedAt ?? Math.floor(Date.now() / 1000);
  const seconds = Math.max(0, end - start);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${minutes % 60}m`;
}

/** `phaseLabel` only when it says more than the presentation label. */
function extraLabel(record: JobRecord, status: JobPresentationStatus): string | null {
  const label = record.phaseLabel;
  if (label === undefined || label === "" || label === status) return null;
  return label;
}

function Leading({ record, status }: { record: JobRecord; status: JobPresentationStatus }): ReactElement {
  const thumbnail = record.thumbnailUrl;
  if (thumbnail !== undefined && thumbnail !== "") {
    // The thumbnail is the card's one image link, so it opens the shared media
    // facade and the card renders no viewer of its own.
    return (
      <button
        type="button"
        style={THUMB_BUTTON_STYLE}
        aria-label={`Open ${record.title} image`}
        data-job-thumbnail-open
        onClick={() => openMediaThumbnail(thumbnail)}
      >
        <Image
          src={thumbnail}
          alt={`${record.title} thumbnail`}
          w={40}
          h={40}
          radius="sm"
          fit="cover"
          data-job-thumbnail
        />
      </button>
    );
  }
  return (
    <ThemeIcon size={40} radius="sm" variant="light" color={STATUS_COLOR[status]} data-job-icon>
      {statusIcon(status)}
    </ThemeIcon>
  );
}

/** One card action: the inline row renders it as a Button, `compact` as a Menu.Item. */
interface CardAction {
  id: "stop" | "regenerate" | "open" | "dismiss";
  label: string;
  icon?: ReactElement;
  variant: "light" | "default" | "subtle";
  color?: string;
  /** Set when the control must name the record (Stop); doubles as the tooltip. */
  ariaLabel?: string;
  disabled?: boolean;
  onClick: () => void;
}

function InlineAction({ action }: { action: CardAction }): ReactElement {
  const button = (
    <Button
      size="compact-xs"
      variant={action.variant}
      color={action.color}
      leftSection={action.icon}
      aria-label={action.ariaLabel}
      disabled={action.disabled}
      onClick={action.onClick}
      data-job-action={action.id}
    >
      {action.label}
    </Button>
  );
  if (action.ariaLabel === undefined) return button;
  return <Tooltip label={action.ariaLabel}>{button}</Tooltip>;
}

function MenuAction({ action }: { action: CardAction }): ReactElement {
  return (
    <Menu.Item
      leftSection={action.icon}
      aria-label={action.ariaLabel}
      disabled={action.disabled}
      onClick={action.onClick}
      data-job-action={action.id}
    >
      {action.label}
    </Menu.Item>
  );
}

export function JobCard({
  record,
  onOpen,
  onCancel,
  onDismiss,
  onRegenerate,
  compact = false,
  cancelDisabledReason,
}: JobCardProps): ReactElement {
  const status = jobStatusLabel(record);
  const live = isLive(record);
  const terminal = isTerminalPhase(record.phase);
  const extra = extraLabel(record, status);
  const elapsed = elapsedLabel(record);
  const pausedByNetwork = live && record.networkIssue === true;
  const retryAfter = record.retryAfter ?? 0;
  const stopDisabled = cancelDisabledReason !== undefined && cancelDisabledReason !== "";

  // The one action list: order is Stop, Regenerate, Open, Dismiss. Both the
  // inline row and the compact kebab read it, so neither can drift.
  const actions: CardAction[] = [];
  if (live) {
    actions.push({
      id: "stop",
      label: "Stop",
      icon: <IconPlayerStop size={14} />,
      variant: "light",
      color: "red",
      ariaLabel: `Stop ${record.title}`,
      disabled: stopDisabled,
      onClick: () => {
        if (!stopDisabled) onCancel(record.id);
      },
    });
  }
  const regenerate = onRegenerate;
  const canRegenerate =
    isImageKind(record) &&
    terminal &&
    record.chatId !== null &&
    record.chatId > 0 &&
    record.imageId !== undefined &&
    record.imageId > 0;
  if (canRegenerate && regenerate !== undefined) {
    actions.push({
      id: "regenerate",
      label: "Regenerate",
      icon: <IconRefresh size={14} />,
      variant: "default",
      onClick: () => regenerate(record.id),
    });
  }
  actions.push({
    id: "open",
    label: "Open",
    icon: <IconExternalLink size={14} />,
    variant: "subtle",
    onClick: () => onOpen(record.id),
  });
  if (terminal) {
    actions.push({
      id: "dismiss",
      label: "Dismiss",
      variant: "subtle",
      color: "gray",
      onClick: () => onDismiss(record.id),
    });
  }

  // One menu: the compact action surface, and the copy-id overflow elsewhere.
  const overflowMenu = (
    <Menu withinPortal position="bottom-end">
      <Menu.Target>
        <ActionIcon
          size="sm"
          variant="subtle"
          aria-label={`More actions for ${record.title}`}
          data-job-action="overflow"
        >
          <IconDots size={14} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        {compact
          ? actions.map((action) => <MenuAction key={action.id} action={action} />)
          : null}
        {compact ? <Menu.Divider /> : null}
        <CopyButton value={record.id}>
          {({ copied, copy }) => (
            <Menu.Item
              leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
              onClick={copy}
              aria-label="Copy job id"
              data-ui-copy={copied ? "copied" : "idle"}
              data-job-action="copy-id"
            >
              {copied ? "Copied" : "Copy job id"}
            </Menu.Item>
          )}
        </CopyButton>
      </Menu.Dropdown>
    </Menu>
  );

  return (
    <Card
      withBorder
      padding="xs"
      radius="md"
      style={CARD_STYLE}
      data-ui-surface="job-card"
      data-ui-state={status}
      data-ui-compact={compact ? "true" : undefined}
      data-job-id={record.id}
    >
      <Group align="flex-start" gap="xs" wrap="nowrap">
        {compact ? null : <Leading record={record} status={status} />}

        <Stack gap={2} style={BODY_STYLE}>
          <Group gap={6} wrap="nowrap">
            <Text size="sm" fw={600} truncate>
              {record.title}
            </Text>
            <Badge size="xs" variant="light" color={STATUS_COLOR[status]} data-job-status={status}>
              {status}
            </Badge>
            {extra !== null ? (
              <Badge size="xs" variant="outline" color="gray" data-job-phase-label>
                {extra}
              </Badge>
            ) : null}
          </Group>

          {record.subtitle !== "" ? (
            <Text size="xs" c="dimmed" truncate data-job-subtitle>
              {record.subtitle}
            </Text>
          ) : null}

          {!compact && record.liveText !== undefined && record.liveText !== "" ? (
            <Text size="xs" c="dimmed" truncate data-job-excerpt>
              {record.liveText}
            </Text>
          ) : null}

          {record.phase === "error" && record.error !== undefined ? (
            <Text size="xs" c="red" truncate data-job-error>
              {record.error}
            </Text>
          ) : null}

          {pausedByNetwork ? (
            <Text size="xs" c="yellow" data-job-paused>
              Waiting for connection
            </Text>
          ) : null}

          {live && stopDisabled ? (
            <Text size="xs" c="dimmed" data-job-cancel-reason>
              {cancelDisabledReason}
            </Text>
          ) : null}

          <Group gap={8} wrap="wrap">
            {record.phase === "queued" ? (
              <Text size="xs" c="dimmed" data-job-queue>
                {record.queuePosition !== undefined ? `Queued #${record.queuePosition}` : "Queued"}
              </Text>
            ) : null}
            {!compact && live && record.liveText !== undefined ? (
              <Text size="xs" c="dimmed" data-job-chars>
                {record.liveText.length} chars
              </Text>
            ) : null}
            {!compact && elapsed !== "" ? (
              <Text size="xs" c="dimmed" data-job-elapsed>
                {elapsed}
              </Text>
            ) : null}
            {!compact && record.attempt !== undefined && record.attempt > 1 ? (
              <Text size="xs" c="dimmed" data-job-attempt>
                Attempt {record.attempt}
                {record.maxAttempts !== undefined ? `/${record.maxAttempts}` : ""}
              </Text>
            ) : null}
            {retryAfter > 0 && live ? (
              <Text size="xs" c="yellow" data-job-retry-in>
                Retry in {retryAfter}s
              </Text>
            ) : null}
          </Group>

          {!compact && record.phase === "running" ? (
            <Progress
              value={100}
              animated
              striped
              size="xs"
              aria-label={`${record.title} progress`}
              data-job-progress
            />
          ) : null}
        </Stack>

        {compact ? (
          overflowMenu
        ) : (
          <Group gap={4} wrap="nowrap">
            {actions.map((action) => (
              <InlineAction key={action.id} action={action} />
            ))}
            {overflowMenu}
          </Group>
        )}
      </Group>
    </Card>
  );
}
