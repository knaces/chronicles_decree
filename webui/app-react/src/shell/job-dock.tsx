// Job dock shell (ui-foundation.md 13.4): layout, focus order, and the
// `aria-live` announcement hook only. P3B owns the store, cards, toasts,
// thumbnails, filters, and retry; this component receives the already-built
// nodes and never reads a row.
//
// `Ctrl+J` toggling is the caller's binding (one hotkey owner: `KeyScope`);
// Escape deliberately does nothing here because it belongs to `overlay-stack`.

import type { CSSProperties, ReactElement, ReactNode } from "react";
import { ActionIcon, Badge, Button, Card, Group, Stack, Text } from "@mantine/core";
import { IconChevronDown, IconChevronUp } from "@tabler/icons-react";

export type JobStatus = "queued" | "running" | "failed" | "done";

export interface JobDockShellProps {
  activeCount: number;
  worstStatus: JobStatus;
  /** Cards supplied by P3B; the shell renders at most three. */
  items: ReactNode[];
  total: number;
  collapsed: boolean;
  onToggle?: () => void;
  onOpenFeed: () => void;
}

const MAX_VISIBLE = 3;

const STATUS_COLOR: Record<JobStatus, string> = {
  queued: "gray",
  running: "blue",
  failed: "red",
  done: "green",
};

const DOCK_STYLE: CSSProperties = {
  position: "fixed",
  right: "var(--ui-space-3)",
  bottom: "calc(var(--ui-dock-offset) + 12px)",
  width: "clamp(18rem, 24vw, 24rem)",
  zIndex: "var(--ui-dock-z)",
};

const VISUALLY_HIDDEN: CSSProperties = {
  position: "absolute",
  width: 1,
  height: 1,
  overflow: "hidden",
  clip: "rect(0 0 0 0)",
  whiteSpace: "nowrap",
};

export function JobDockShell({
  activeCount,
  worstStatus,
  items,
  total,
  collapsed,
  onToggle,
  onOpenFeed,
}: JobDockShellProps): ReactElement {
  const visible = items.slice(0, MAX_VISIBLE);
  const hidden = Math.max(0, total - visible.length);
  const summary = `${activeCount} active ${activeCount === 1 ? "job" : "jobs"}, worst status ${worstStatus}`;

  return (
    <section data-ui-surface="job-dock" data-job-dock={collapsed ? "collapsed" : "expanded"} style={DOCK_STYLE}>
      <Card withBorder padding="sm" radius={collapsed ? "xl" : "md"} shadow="sm">
        <Group justify="space-between" wrap="nowrap" gap="xs">
          <Group gap="xs" wrap="nowrap">
            <Text size="sm" fw={600}>
              Jobs
            </Text>
            <Badge color={STATUS_COLOR[worstStatus]} variant="light" size="sm" data-job-status={worstStatus}>
              {worstStatus}
            </Badge>
            {collapsed ? (
              <Badge variant="default" size="sm" data-job-pill>
                {activeCount}
              </Badge>
            ) : null}
          </Group>
          {onToggle ? (
            <ActionIcon
              aria-label="Toggle job dock"
              variant="subtle"
              size="sm"
              onClick={onToggle}
            >
              {collapsed ? <IconChevronUp size={16} /> : <IconChevronDown size={16} />}
            </ActionIcon>
          ) : null}
        </Group>

        <span aria-live="polite" role="status" style={VISUALLY_HIDDEN} data-job-announcement>
          {summary}
        </span>

        {collapsed ? null : (
          <>
            <Stack gap="xs" mt="xs">
              {visible.length === 0 ? (
                <Text size="xs" c="dimmed">
                  No active jobs
                </Text>
              ) : (
                visible.map((item, index) => (
                  <div key={index} data-job-card>
                    {item}
                  </div>
                ))
              )}
            </Stack>
            <Group justify="space-between" wrap="nowrap" gap="xs" mt="xs">
              {hidden > 0 ? (
                <Button variant="subtle" size="compact-xs" onClick={onOpenFeed} data-job-more>
                  +{hidden}
                </Button>
              ) : (
                <span />
              )}
              <Button variant="light" size="compact-xs" onClick={onOpenFeed}>
                Open job feed
              </Button>
            </Group>
          </>
        )}
      </Card>
    </section>
  );
}
