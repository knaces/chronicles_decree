// Notifications rail panel (ui-remaining-surfaces.md 9.4, Phase 2 P5.2b). A host
// frame, one header/badge, and P3B's `JobFeed` as the body: P5 renders no job card
// of its own, owns no filter, and adds no second "clear completed".
//
// Poller/lease ownership: `shell/job-surfaces.tsx` is the app's single
// `useJobPolling` + `useJobStreamLease` mount, and the chat host owns the
// snapshot feed. `JobFeed` is a pure store reader, so this panel can render it
// without starting a poller or a stream lease. (The shell mount is not yet wired
// into the production router; this body deliberately does not become a second
// owner to cover that gap -- reported as open.)
//
// Loading/error/offline cells live inside P3B `JobFeed` over the job-store
// transport signal, so this host adds no state vocabulary of its own.
//
// Open: a job with a target turn opens the `turn-detail` window; otherwise the
// `history` window. P3A's "scroll the stream to this turn" seam does not exist
// for a non-hosted rail body, so the panel never manipulates stream state.

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { IconBell } from "@tabler/icons-react";
import { jobStore } from "../../jobs/job-store";
import type { JobStoreState } from "../../jobs/job-store";
import { selectCounts } from "../../jobs/job-selectors";
import { JobFeed } from "../../jobs/job-feed";
import { regenerateJob } from "../../jobs/job-regenerate";
import { EmptyStateBlock } from "../../panels/state-blocks";
import { RailPanelBody, RailPanelHeader } from "../../shell/rail";
import { numericChatOf } from "../chat-scope";
import { openSurface } from "../open";
import type { SurfaceProps } from "../types";
import { cancelJob, dismissJob } from "../job-actions";

const subscribeJobs = (listener: () => void): (() => void) => jobStore.subscribe(listener);

export default function NotificationsPanel({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "notifications");
  const state: JobStoreState = useSyncExternalStore(subscribeJobs, () => jobStore.getState());
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  const counts = useMemo(
    () => (chatId === null ? { active: 0, completed: 0, total: 0 } : selectCounts(state, { chatId })),
    [state, chatId],
  );

  const openJob = useCallback(
    (id: string): void => {
      if (chatId === null) return;
      const record = jobStore.getState().byId[id];
      const turnId = record?.targetTurnId;
      if (turnId !== undefined) {
        void openSurface({ kind: "turn-detail", chatId, turnId }, "window");
        return;
      }
      void openSurface({ kind: "history", chatId }, "window");
    },
    [chatId],
  );

  return (
    <div
      data-ui-surface="notifications"
      data-ui-ready={ready ? "surface" : undefined}
      style={{ minHeight: 0 }}
    >
      <div
        data-ui-notifications-header="true"
        style={{ position: "sticky", top: 0, zIndex: 1, background: "var(--ui-panel)" }}
      >
        <RailPanelHeader
          title="Notifications"
          icon={<IconBell size={14} />}
          count={counts.total}
        />
      </div>

      <RailPanelBody>
        {chatId === null ? (
          <EmptyStateBlock
            icon={<IconBell size={28} />}
            title="No chat selected"
            description="Open a chat to see its jobs."
          />
        ) : (
          <div style={{ padding: "6px 8px" }}>
            <JobFeed
              chatId={chatId}
              onOpenJob={openJob}
              onDismiss={dismissJob}
              onCancel={cancelJob}
              onRegenerate={regenerateJob}
            />
          </div>
        )}
      </RailPanelBody>
    </div>
  );
}
