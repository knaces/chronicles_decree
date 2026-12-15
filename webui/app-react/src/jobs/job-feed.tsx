// Job feed (ui-composer-jobs.md C-14; ui-design-spec.md 3.10, C-17).
// The right-rail Notifications feed in its standalone form: header count,
// Active then Completed groups, All / Chat / Images filters, Clear completed,
// at most `MAX_FEED` cards. Everything is read from the one store through
// `selectFeed`/`selectCounts`; the filter and the expanded state are the only
// local state and neither is a job phase.
//
// Load-bearing rules:
// - A card reads one record; this module never caches or re-phases one.
// - Filters and Clear completed act on dismissal only: they never cancel a job
//   and never clear the turn's error notice (C-11).
// - No `.css`, no nested scroller: inline `CSSProperties` with `var(--ui-*)`.
// - The host owns width: this root fills (`100%` + `minWidth: 0`) and declares
//   no clamp, so a rail body at 220 px gets the same feed as the floating
//   stage, which carries the width in `shell/job-surfaces.tsx`.
// - Loading/error/offline cells come from `jobs/job-state.tsx` driven by the
//   job-store transport signal; Retry runs the one mounted poller, never a
//   second one, and offline disables Stop with a visible reason.

import { useCallback, useMemo, useState, useSyncExternalStore } from "react";
import type { CSSProperties, ReactElement } from "react";
import { Badge, Button, Group, Paper, Stack, Text } from "@mantine/core";
import { IconInbox } from "@tabler/icons-react";
import { EmptyStateBlock } from "../panels/state-blocks";
import { jobStore } from "./job-store";
import type { JobStoreState } from "./job-store";
import { MAX_FEED, selectCounts, selectFeed, selectTransport } from "./job-selectors";
import { isTextKind } from "./job-types";
import type { JobRecord } from "./job-types";
import { JobCard } from "./job-card";
import {
  JobLoadError,
  JobLoadingCell,
  JobOfflineNotice,
  JobStaleError,
  OFFLINE_JOB_REASON,
} from "./job-state";

export interface JobFeedProps {
  chatId: number | null;
  onOpenJob: (id: string) => void;
  onDismiss: (id: string) => void;
  onCancel: (id: string) => void;
  /** Terminal image cards only; the host supplies the shared adapter. */
  onRegenerate?: (id: string) => void;
}

type FeedFilter = "all" | "chat" | "images";

const FEED_STYLE: CSSProperties = { width: "100%", minWidth: 0 };

const FILTERS: readonly { id: FeedFilter; label: string }[] = [
  { id: "all", label: "All" },
  { id: "chat", label: "Chat" },
  { id: "images", label: "Images" },
];

const subscribeJobs = (listener: () => void): (() => void) => jobStore.subscribe(listener);

function isLive(record: JobRecord): boolean {
  return record.phase === "queued" || record.phase === "running";
}

function matchesFilter(record: JobRecord, filter: FeedFilter): boolean {
  if (filter === "all") return true;
  const text = isTextKind(record.kind);
  return filter === "chat" ? text : !text;
}

export function JobFeed({
  chatId,
  onOpenJob,
  onDismiss,
  onCancel,
  onRegenerate,
}: JobFeedProps): ReactElement {
  const state: JobStoreState = useSyncExternalStore(subscribeJobs, () => jobStore.getState());
  const [filter, setFilter] = useState<FeedFilter>("all");

  const scope = useMemo(() => ({ chatId }), [chatId]);
  const feed = useMemo(() => selectFeed(state, scope), [state, scope]);
  const counts = useMemo(() => selectCounts(state, scope), [state, scope]);
  const transport = selectTransport(state);
  const offline = !transport.online;
  const hasFeed = feed.length > 0;

  const shown = useMemo(() => feed.filter((record) => matchesFilter(record, filter)), [feed, filter]);
  const active = shown.filter(isLive);
  const completed = shown.filter((record) => !isLive(record));

  // Global scope clears through the store seam; a chat-scoped panel dismisses
  // only its own records so another chat's cards survive.
  const clearCompleted = useCallback(() => {
    if (chatId === null) {
      jobStore.clearCompleted();
      return;
    }
    for (const record of feed) {
      if (!isLive(record) && !record.dismissed) jobStore.dismiss(record.id);
    }
  }, [chatId, feed]);

  const card = (record: JobRecord): ReactElement => (
    <JobCard
      key={record.id}
      record={record}
      onOpen={onOpenJob}
      onCancel={onCancel}
      onDismiss={onDismiss}
      onRegenerate={onRegenerate}
      cancelDisabledReason={offline ? OFFLINE_JOB_REASON : undefined}
    />
  );

  return (
    <Paper withBorder p="xs" radius="md" style={FEED_STYLE} data-ui-surface="job-feed">
      <Stack gap="xs">
        <Group justify="space-between" gap="xs" wrap="nowrap">
          <Group gap={6} wrap="nowrap">
            <Text size="sm" fw={600}>
              Jobs
            </Text>
            <Badge size="sm" variant="light" data-job-count aria-label={`${counts.total} jobs`}>
              {counts.total}
            </Badge>
          </Group>
          <Button
            size="compact-xs"
            variant="subtle"
            onClick={clearCompleted}
            disabled={counts.completed === 0}
            data-job-clear
          >
            Clear completed
          </Button>
        </Group>

        <Group gap={4} wrap="nowrap" data-job-filters>
          {FILTERS.map((item) => (
            <Button
              key={item.id}
              size="compact-xs"
              radius="xl"
              variant={filter === item.id ? "light" : "subtle"}
              aria-pressed={filter === item.id}
              onClick={() => setFilter(item.id)}
              data-job-filter={item.id}
            >
              {item.label}
            </Button>
          ))}
        </Group>

        {transport.loading && !hasFeed && transport.error === null ? (
          <JobLoadingCell scope="jobs" />
        ) : transport.error !== null && !hasFeed ? (
          <>
            {offline ? <JobOfflineNotice /> : null}
            <JobLoadError scope="jobs" message={transport.error} />
          </>
        ) : (
          <>
            {transport.error !== null ? (
              <JobStaleError scope="jobs" message={transport.error} />
            ) : null}
            {offline ? <JobOfflineNotice /> : null}
            {shown.length === 0 ? (
              <EmptyStateBlock
                icon={<IconInbox size={20} />}
                title="No active jobs"
                description="Long-running generations appear here."
                action={
                  counts.completed > 0 ? (
                    <Button size="compact-sm" variant="default" onClick={clearCompleted}>
                      Clear completed
                    </Button>
                  ) : undefined
                }
              />
            ) : (
              <>
                {active.length > 0 ? (
                  <Stack gap="xs" data-job-group="active">
                    <Text size="xs" fw={600} c="dimmed">
                      Active
                    </Text>
                    {active.map(card)}
                  </Stack>
                ) : null}
                {completed.length > 0 ? (
                  <Stack gap="xs" data-job-group="completed">
                    <Text size="xs" fw={600} c="dimmed">
                      Completed
                    </Text>
                    {completed.map(card)}
                  </Stack>
                ) : null}
              </>
            )}
          </>
        )}

        {feed.length >= MAX_FEED ? (
          <Text size="xs" c="dimmed" data-job-cap>
            Showing the newest {MAX_FEED} jobs.
          </Text>
        ) : null}
      </Stack>
    </Paper>
  );
}
