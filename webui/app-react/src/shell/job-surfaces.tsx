// Job surfaces mount (ui-composer-jobs.md P2-8, C-12, C-14, C-15).
// The one shell-level job wiring that survives the chat host being absent:
// `useJobPolling` (the single 5 s poller), one refcounted job-stream lease, the
// dock's collapsed state, the terminal-toast bridge, and the dock/feed mounts.
//
// Load-bearing rules:
// - No job state here: every number and node comes from `job-store` selectors
//   (`useJobDock`) or the toast bridge. Local state is the collapsed flag and
//   the standalone feed flag only; neither is persisted.
// - The dock is its own fixed surface (`data-ui-surface="job-dock"` lives in
//   `JobDockShell`), so this component renders a fragment and composes with no
//   `AppShell` (XOR: it must render standalone).
// - A failed Stop or Regenerate is a background intent: the record stays, the
//   SSE event or the snapshot is the authority, and the failure is logged,
//   never swallowed. One shared handler pair feeds the dock and floating feed.
// - The chat host may already hold the stream lease; `useJobStreamLease` makes
//   this second holder a refcount increment, not a second producer.
// - `useJobPolling` also tracks navigator online/offline into the store's
//   transport signal; it stays the one poller and the one retry target.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { useJobStreamLease } from "../chat/data/use-job-feed";
import { useJobDock } from "../jobs/job-dock-items";
import type { JobDockHandlers } from "../jobs/job-dock-items";
import { jobBindings } from "../jobs/job-bindings";
import { useJobAnnouncements } from "../jobs/job-announcements";
import { JobFeed } from "../jobs/job-feed";
import { useJobPolling } from "../jobs/job-polling";
import { regenerateJob } from "../jobs/job-regenerate";
import { useJobToasts } from "../jobs/job-toasts";
import { cancelJob, dismissJob } from "../surfaces/job-actions";
import { JobDockShell } from "./job-dock";
import { registerBindings } from "./key-scope";

export interface JobSurfacesProps {
  chatId: number | null;
  /** Present when the host routes the feed to a rail tab; absent -> mount it. */
  onOpenFeed?: () => void;
  /** Present when the host can scroll to a job's turn; absent -> open the feed. */
  onOpenJob?: (id: string) => void;
}

// The floating feed's width lives here, not in `JobFeed`: the feed fills its
// host (`100%`), so the rail body and this fixed stage share one body and the
// stage alone reproduces the old 18-26 rem dock width. Exported because
// happy-dom drops `clamp()` from `element.style.width`, so the width is
// asserted on the style the stage applies.
export const FEED_STAGE_STYLE: CSSProperties = {
  position: "fixed",
  right: "var(--ui-space-3)",
  top: "calc(var(--ui-main-bar-h) + var(--ui-space-3))",
  width: "clamp(18rem, 26vw, 26rem)",
  zIndex: "var(--ui-dock-z)",
};

export function JobSurfaces({ chatId, onOpenFeed, onOpenJob }: JobSurfacesProps): ReactElement {
  const [collapsed, setCollapsed] = useState(false);
  const [feedOpen, setFeedOpen] = useState(false);

  useJobPolling(chatId);
  useJobStreamLease();

  // C-15: Ctrl/Cmd+J toggles this document's dock through the one registry. The
  // dock's collapsed flag lives here, so the binding is registered here and
  // lives exactly as long as the dock does.
  const toggleDock = useCallback(() => setCollapsed((current) => !current), []);
  useEffect(() => registerBindings(jobBindings(toggleDock)), [toggleDock]);

  const openJob = useCallback(
    (id: string) => {
      if (onOpenJob !== undefined) {
        onOpenJob(id);
        return;
      }
      // No turn-navigation seam here: reveal the job in the feed rather than
      // render an Open control that does nothing.
      setFeedOpen(true);
    },
    [onOpenJob],
  );

  const openFeed = useCallback(() => {
    if (onOpenFeed !== undefined) {
      onOpenFeed();
      return;
    }
    setFeedOpen(true);
  }, [onOpenFeed]);

  const handlers = useMemo<JobDockHandlers>(
    () => ({
      onOpen: openJob,
      onCancel: cancelJob,
      onDismiss: dismissJob,
      onRegenerate: regenerateJob,
    }),
    [openJob],
  );

  const dock = useJobDock(chatId, handlers);
  const dockExpanded = !collapsed;
  useJobToasts({ dockExpanded });
  useJobAnnouncements();

  return (
    <>
      {feedOpen ? (
        <div style={FEED_STAGE_STYLE} data-job-feed-stage>
          <JobFeed
            chatId={chatId}
            onOpenJob={openJob}
            onDismiss={dismissJob}
            onCancel={cancelJob}
            onRegenerate={regenerateJob}
          />
        </div>
      ) : null}
      {dock.total > 0 ? (
        <JobDockShell
          activeCount={dock.activeCount}
          worstStatus={dock.worstStatus}
          items={dock.items}
          total={dock.total}
          collapsed={collapsed}
          onToggle={() => setCollapsed((current) => !current)}
          onOpenFeed={openFeed}
        />
      ) : null}
    </>
  );
}
