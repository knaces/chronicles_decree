// Shared P3B job state cells (ui-remaining-surfaces.md 9.3/9.4, 12 state
// matrix; ui-composer-jobs.md C-11/C-12). One vocabulary for the queue and
// Notifications feed, driven only by the job-store transport signal:
// loading -> SkeletonBlock, transport error -> ErrorBlock + Retry, stale rows
// -> non-blocking "out of date" ErrorBlock, offline -> notice plus a disabled
// Stop reason. Retry calls the one active poller (`refreshActiveJobs`); this
// module never creates a second poller, feed, or optimistic phase.

import type { ReactElement } from "react";
import { Alert, Text } from "@mantine/core";
import { IconAlertCircle } from "@tabler/icons-react";
import { ErrorBlock, SkeletonBlock } from "../panels/state-blocks";
import { refreshActiveJobs } from "./job-polling";

export type JobStateScope = "queue" | "jobs";

/** Visible reason attached to a disabled Stop while the browser is offline. */
export const OFFLINE_JOB_REASON = "Offline: Stop is disabled until you reconnect.";

/** ErrorBlock Retry adapter: runs the mounted poller once, never a new one. */
export function retryActiveJobs(): void {
  void refreshActiveJobs();
}

export function JobOfflineNotice(): ReactElement {
  return (
    <Alert
      color="yellow"
      variant="light"
      icon={<IconAlertCircle size={16} />}
      title="You are offline"
      data-ui-offline="true"
    >
      <Text size="sm">
        Jobs keep their last known state. Stop is disabled until you reconnect.
      </Text>
    </Alert>
  );
}

export function JobLoadingCell({ scope }: { scope: JobStateScope }): ReactElement {
  return (
    <SkeletonBlock
      variant="rows"
      label={scope === "queue" ? "Loading queue" : "Loading jobs"}
    />
  );
}

export function JobLoadError({
  scope,
  message,
}: {
  scope: JobStateScope;
  message: string;
}): ReactElement {
  return (
    <ErrorBlock
      title={scope === "queue" ? "The queue could not be loaded" : "Jobs could not be loaded"}
      message={message}
      retry={retryActiveJobs}
    />
  );
}

export function JobStaleError({
  scope,
  message,
}: {
  scope: JobStateScope;
  message: string;
}): ReactElement {
  return (
    <ErrorBlock
      title={scope === "queue" ? "The queue is out of date" : "Jobs are out of date"}
      message={message}
      retry={retryActiveJobs}
    />
  );
}
