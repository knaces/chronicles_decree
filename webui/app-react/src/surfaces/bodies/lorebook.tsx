// The `lorebook` window/popout body (ui-remaining-surfaces.md 9.10, 13 Phase 7,
// O-10). P4B owns the three-pane workspace; this module is the host adapter that
// lets it mount outside the library page: it pins the chat from the one instance
// key, builds the surface context, and hands both to `LibrarySurfaceHost`.
//
// The chat comes from `parseSurfaceInstance(windowKey)` only. A key with no
// numeric chat (`lorebook@chat:abc`, the router's alphanumeric alphabet) renders
// the empty state **in place** with the key intact: a window or popout never
// redirects and never pushes a route (section 8.1, and `canWriteHistory` is false
// in a popout).
//
// Identity (D-7-4): `surfaceId` is the instance key, so this window's draft and
// dirty predicate are separate from the page's `library:lorebook` and from every
// other chat's window. `WindowManager.close` reaches `TabRegistry.close`, which
// runs `assertCanLeave(key)`, so a dirty entry refuses the frame X, the window
// menu's Close, and Esc without a second close path; the shell's popout Close
// runs the same guard before `window.close()`.
//
// The context is built from values, not from the document host (C-28): a popout
// has `HostContext.chatId === null` by design, so the body supplies the pinned
// chat itself and reads no router beyond the document kind.

import { useEffect, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { IconBook } from "@tabler/icons-react";
import { surface as lorebookSurface } from "../../library/collections/lorebook/surface";
import type { LibrarySurfaceContext } from "../../library/surface";
import { LibrarySurfaceHost } from "../../library/surface-host";
import { EmptyStateBlock } from "../../panels/state-blocks";
import { useAuthStatus } from "../../settings/settings-page";
import { numericChatOf } from "../chat-scope";
import { isMasterDocument } from "../intents";
import type { SurfaceProps } from "../types";

const ROOT_STYLE: CSSProperties = {
  display: "flex",
  flexDirection: "column",
  height: "100%",
  minHeight: 0,
  minWidth: 0,
};

interface LorebookWindowBodyProps {
  chatId: number;
  /** The instance key: the tab id, the draft/guard id, and the popout name. */
  windowKey: string;
}

function LorebookWindowBody({ chatId, windowKey }: LorebookWindowBodyProps): ReactElement {
  // Fail closed: an absent or failed role read is "not admin", and it never
  // blocks the workspace (the auth key is the page host's own cached read).
  const auth = useAuthStatus(true);
  const ctx: LibrarySurfaceContext = {
    isAdmin: auth.data?.user?.role === "admin",
    kind: "lorebook",
    surfaceId: windowKey,
    chatId: String(chatId),
  };

  // `data-ui-ready` on the first frame; the workspace's own pane skeletons cover
  // the books read (the media-panel precedent, D-7-8).
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, []);

  return (
    <div
      data-ui-surface="lorebook"
      data-ui-chat-id={chatId}
      data-ui-ready={ready ? "surface" : undefined}
      style={ROOT_STYLE}
    >
      <LibrarySurfaceHost
        ctx={ctx}
        def={lorebookSurface}
        host={isMasterDocument() ? "window" : "popout"}
        scope="chat"
        title={lorebookSurface.title}
        onClose={() => window.close()}
      />
    </div>
  );
}

export default function LorebookSurfaceBody({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "lorebook");
  if (chatId === null) {
    return (
      <div data-ui-surface="lorebook" style={ROOT_STYLE}>
        <EmptyStateBlock
          icon={<IconBook size={28} aria-hidden />}
          title="No chat selected."
          description="Open a chat to read and edit its lorebook."
        />
      </div>
    );
  }
  return <LorebookWindowBody chatId={chatId} windowKey={windowKey} />;
}
