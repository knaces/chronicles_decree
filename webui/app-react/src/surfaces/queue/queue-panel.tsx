// Queue rail panel (ui-remaining-surfaces.md 9.3, Phase 2 P5.2b). A thin
// projection of the one P3B job store: `selectQueued` (newest first) keeps the
// records waiting for the engine, plus the paused/offline ones, and renders each
// through the same `JobCard` in its `compact` variant (R-17). Running records
// stay in the dock and Notifications, so no record is shown three ways.
//
// Load-bearing rules:
// - No job store copy and no second phase: rows, counts, and labels are P3B
//   selectors; the only local state is the ready boundary and the cancel-all
//   busy flag.
// - Stop dispatches `jobStore.cancel`; "Cancel all queued" dispatches the existing
//   `cancelQueued` intent. There is no "clear completed" footer because the queue
//   never shows a terminal record.
// - Open reveals the record in Notifications (where it is already visible) rather
//   than inventing a second navigation seam.
// - Loading/error/offline cells come from P3B `jobs/job-state.tsx` over the
//   store transport signal; Retry runs the one mounted poller, offline keeps
//   rows and disables Stop/Cancel all with a visible reason.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { Button, Stack, Text } from "@mantine/core";
import { IconListCheck } from "@tabler/icons-react";
import { jobStore } from "../../jobs/job-store";
import type { JobStoreState } from "../../jobs/job-store";
import { selectQueued, selectTransport } from "../../jobs/job-selectors";
import { JobCard } from "../../jobs/job-card";
import { regenerateJob } from "../../jobs/job-regenerate";
import {
  JobLoadError,
  JobLoadingCell,
  JobOfflineNotice,
  JobStaleError,
  OFFLINE_JOB_REASON,
} from "../../jobs/job-state";
import { EmptyStateBlock, ContentBlock } from "../../panels/state-blocks";
import { RailPanelBody, RailPanelHeader } from "../../shell/rail";
import { numericChatOf } from "../chat-scope";
import { openSurface } from "../open";
import type { SurfaceProps } from "../types";
import { cancelJob, dismissJob } from "../job-actions";

const subscribeJobs = (listener: () => void): (() => void) => jobStore.subscribe(listener);

export default function QueuePanel({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "queue");
  const state: JobStoreState = useSyncExternalStore(subscribeJobs, () => jobStore.getState());
  const [ready, setReady] = useState(false);
  const [cancellingAll, setCancellingAll] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const rows = useMemo(
    () => (chatId === null ? [] : selectQueued(state, { chatId })),
    [state, chatId],
  );
  const transport = selectTransport(state);
  const offline = !transport.online;
  const hasRows = rows.length > 0;

  // The card's Open action means "show me this job"; the record is already in the
  // Notifications feed, so that is the one existing host. A turn jump is P3A's
  // seam and is not available to a rail-mounted body.
  const openJob = useCallback((): void => {
    if (chatId === null) return;
    void openSurface({ kind: "notifications", chatId }, "rail-right");
  }, [chatId]);

  const cancelAll = useCallback((): void => {
    if (chatId === null || cancellingAll || offline) return;
    setCancellingAll(true);
    void jobStore
      .cancelQueued(chatId)
      .catch((error: unknown) => {
        console.warn(`queue-panel: cancel all failed for chat ${chatId}`, error);
      })
      .finally(() => setCancellingAll(false));
  }, [chatId, cancellingAll, offline]);

  return (
    <div
      data-ui-surface="queue"
      data-ui-ready={ready ? "surface" : undefined}
      style={{ minHeight: 0 }}
    >
      <div
        data-ui-queue-header="true"
        style={{ position: "sticky", top: 0, zIndex: 1, background: "var(--ui-panel)" }}
      >
        <RailPanelHeader
          title="Queue"
          icon={<IconListCheck size={14} />}
          count={rows.length}
        />
      </div>

      <RailPanelBody>
        {chatId === null ? (
          <EmptyStateBlock
            icon={<IconListCheck size={28} />}
            title="No chat selected"
            description="Open a chat to see its queued work."
          />
        ) : transport.loading && !hasRows && transport.error === null ? (
          <JobLoadingCell scope="queue" />
        ) : transport.error !== null && !hasRows ? (
          <>
            {offline ? <JobOfflineNotice /> : null}
            <JobLoadError scope="queue" message={transport.error} />
          </>
        ) : (
          <>
            {transport.error !== null ? (
              <JobStaleError scope="queue" message={transport.error} />
            ) : null}
            {offline ? <JobOfflineNotice /> : null}
            {rows.length === 0 ? (
              <EmptyStateBlock
                icon={<IconListCheck size={28} />}
                title="No queued generations."
                description="Long-running work appears in the dock."
              />
            ) : (
              <ContentBlock>
                <Stack gap="xs" style={{ padding: "6px 8px" }} data-ui-queue-list="true">
                  {rows.map((record) => (
                    <div key={record.id} data-ui-queue-row={record.id}>
                      <JobCard
                        compact
                        record={record}
                        onOpen={openJob}
                        onCancel={cancelJob}
                        onDismiss={dismissJob}
                        onRegenerate={regenerateJob}
                        cancelDisabledReason={offline ? OFFLINE_JOB_REASON : undefined}
                      />
                    </div>
                  ))}
                </Stack>
              </ContentBlock>
            )}
          </>
        )}
      </RailPanelBody>

      {chatId !== null && rows.length > 0 ? (
        <div
          data-ui-queue-footer="true"
          style={{
            position: "sticky",
            bottom: 0,
            padding: "6px 8px",
            background: "var(--ui-panel)",
            borderTop: "1px solid var(--ui-border)",
          }}
        >
          <Button
            size="xs"
            fullWidth
            variant="light"
            color="red"
            loading={cancellingAll}
            disabled={offline}
            onClick={cancelAll}
            data-ui-queue-cancel-all="true"
          >
            Cancel all queued
          </Button>
          {offline ? (
            <Text size="xs" c="dimmed" mt={4} data-ui-queue-cancel-reason="true">
              {OFFLINE_JOB_REASON}
            </Text>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
