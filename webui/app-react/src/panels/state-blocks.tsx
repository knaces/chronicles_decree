// The one state kit (ui-foundation.md 13.1, F-13, 6.8). Every root carries
// `data-ui-state` for P6 and the same default height, so a surface swapping
// loading -> error -> empty -> content never jumps vertically.
//
// Icons come from `@tabler/icons-react` only; there is no second spinner,
// illustration, or copy style.

import type { ReactElement, ReactNode } from "react";
import { Alert, Button, Code, CopyButton, EmptyState, Group, Skeleton, Stack, Text } from "@mantine/core";
import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
} from "@tabler/icons-react";

export const STATE_BLOCK_MIN_HEIGHT = 180;

const SKELETON_MIN_ROWS = 3;
const SKELETON_MAX_ROWS = 5;

export interface EmptyStateBlockProps {
  icon: ReactNode;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  minHeight?: number;
}

export function EmptyStateBlock({
  icon,
  title,
  description,
  action,
  minHeight = STATE_BLOCK_MIN_HEIGHT,
}: EmptyStateBlockProps): ReactElement {
  return (
    <div
      data-ui-state="empty"
      style={{
        minHeight,
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
      }}
    >
      <EmptyState icon={icon} title={title} description={description}>
        {action ? <EmptyState.Actions>{action}</EmptyState.Actions> : null}
      </EmptyState>
    </div>
  );
}

export interface ErrorBlockProps {
  title: ReactNode;
  message: ReactNode;
  retry?: () => void;
  /** Label of the retry action; a stream resync says "Resync". */
  retryLabel?: string;
  requestId?: string;
  minHeight?: number;
  /** Extra actions below the message (a repair menu, a resync entry). */
  children?: ReactNode;
}

export function ErrorBlock({
  title,
  message,
  retry,
  retryLabel = "Retry",
  requestId,
  minHeight = STATE_BLOCK_MIN_HEIGHT,
  children,
}: ErrorBlockProps): ReactElement {
  return (
    <Alert
      color="red"
      variant="light"
      title={title}
      icon={<IconAlertTriangle size={18} />}
      data-ui-state="error"
      style={{ minHeight }}
    >
      <Stack gap="xs">
        <Text size="sm">{message}</Text>
        {requestId ? (
          <Group gap={4} wrap="nowrap">
            <Code data-ui-request-id>{requestId}</Code>
            <CopyButton value={requestId}>
              {({ copied, copy }) => (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color="red"
                  aria-label="Copy request id"
                  leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                  onClick={copy}
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              )}
            </CopyButton>
          </Group>
        ) : null}
        {retry ? (
          <Group justify="flex-end">
            <Button size="compact-sm" color="red" variant="light" onClick={retry}>
              {retryLabel}
            </Button>
          </Group>
        ) : null}
        {children}
      </Stack>
    </Alert>
  );
}

export interface SkeletonBlockProps {
  variant: "rows" | "panel" | "media";
  rows?: number;
  minHeight?: number;
  label?: string;
}

export function SkeletonBlock({
  variant,
  rows = SKELETON_MIN_ROWS,
  minHeight = STATE_BLOCK_MIN_HEIGHT,
  label,
}: SkeletonBlockProps): ReactElement {
  const count = Math.min(SKELETON_MAX_ROWS, Math.max(SKELETON_MIN_ROWS, Math.trunc(rows)));
  const leadingHeight = variant === "media" ? 96 : variant === "panel" ? 32 : 16;

  return (
    <div
      data-ui-state="loading"
      aria-busy="true"
      aria-label={label ?? "Loading"}
      style={{
        minHeight,
        display: "flex",
        flexDirection: "column",
        gap: "var(--ui-space-2)",
        padding: "var(--ui-space-2)",
      }}
    >
      {Array.from({ length: count }, (_, index) => (
        <Skeleton
          key={index}
          data-skeleton-row
          height={index === 0 ? leadingHeight : 16}
          width={index === count - 1 ? "60%" : "100%"}
          radius="sm"
        />
      ))}
    </div>
  );
}

export interface ContentBlockProps {
  children?: ReactNode;
  minHeight?: number;
}

export function ContentBlock({
  children,
  minHeight = STATE_BLOCK_MIN_HEIGHT,
}: ContentBlockProps): ReactElement {
  return (
    <div data-ui-state="content" style={{ minHeight }}>
      {children}
    </div>
  );
}
