// The chat page: the `/chat/<id>` mount point P3A/P3B deferred to P5
// (ui-remaining-surfaces.md Phase 2c). It composes the landed chat stack once,
// in the shell's centre slot, and owns nothing itself:
//
// - `ChatStreamHost` is the stream projection/scroll owner; `ChatComposer` is
//   the draft/send owner; `JobSurfaces` is the only job poller and stream-lease
//   holder, so the page never polls, leases, or starts a generation.
// - Both chat components are keyed by the resolved id. `useChatStream` keeps
//   unkeyed `useState(createStreamUi)` stream state, so a chat switch must
//   remount them; without the key the previous chat's expansion/scroll state
//   leaks into the next one.
// - The route/shell id is a string (`isChatId` accepts alphanumerics, and
//   `/chat/a-b` is a pinned valid route) while the data stack is numeric only.
//   A non-numeric id renders the unavailable state in place: no redirect, no
//   throw, and the shell, rails, and URL stay intact.
//
// Layout mirrors what the landed components assume: `ChatStream` is a
// `height:100%` flex column and the composer is `position:relative`, so the page
// is one flex column, the stream the only region that grows, and there is no
// second scrolling container and no fixed region (the job dock/feed keep the
// `position:fixed` they own in `shell/job-surfaces.tsx`).

import type { CSSProperties, ReactElement } from "react";
import { IconMessageOff } from "@tabler/icons-react";
import { EmptyStateBlock } from "../../panels/state-blocks";
import { JobSurfaces } from "../../shell/job-surfaces";
import { openSurface } from "../../surfaces/open";
import { ChatComposer } from "../composer/composer";
import { ChatStreamHost } from "./chat-stream-host";

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minHeight: 0,
  minWidth: 0,
};

const STREAM_STYLE: CSSProperties = {
  flex: "1 1 auto",
  display: "flex",
  flexDirection: "column",
  minHeight: 0,
  minWidth: 0,
};

const UNAVAILABLE_STYLE: CSSProperties = {
  flex: "1 1 auto",
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  minHeight: 0,
  minWidth: 0,
  padding: "var(--ui-space-4)",
};

const NUMERIC_ID = /^\d{1,9}$/;

/**
 * The number the chat stack accepts for a route segment, or null. Mirrors the
 * router grammar's decoded string (`isChatId`) and the data stack's
 * positive-integer ids; anything else is a valid route with no chat behind it.
 */
export function numericChatId(value: string): number | null {
  if (!NUMERIC_ID.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

export interface ChatPageProps {
  /** The decoded `chat/$chatId` route param. */
  chatId: string;
}

export function ChatPage({ chatId }: ChatPageProps): ReactElement {
  const id = numericChatId(chatId);
  const openStarred = (): void => {
    if (id !== null) void openSurface({ kind: "starred", chatId: id }, "window");
  };

  return (
    <div data-ui-surface="chat-page" data-ui-chat-id={chatId} style={ROOT_STYLE}>
      {id === null ? (
        <div style={UNAVAILABLE_STYLE}>
          <EmptyStateBlock
            icon={<IconMessageOff size={28} stroke={1.5} />}
            title="This chat cannot be opened"
            description="The address is a valid chat route but does not name a chat this app can load. The URL is kept; open a chat from the workspace or edit the address."
          />
        </div>
      ) : (
        <>
          <div style={STREAM_STYLE}>
            <ChatStreamHost key={id} chatId={id} />
          </div>
          <ChatComposer key={id} chatId={id} onOpenStarred={openStarred} />
          <JobSurfaces chatId={id} />
        </>
      )}
    </div>
  );
}
