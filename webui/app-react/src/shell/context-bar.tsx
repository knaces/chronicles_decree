// The shell context bar (design spec 2.4; P5/P2/P3A/P3B/P4A). One compact
// horizontal strip under the header; the chat-scoped openers go through the
// one `openSurface` opener, so every window renders through the shell's one
// `WindowLayer` and no local layer is created here.

import type { CSSProperties, ReactElement } from "react";
import { Button } from "@mantine/core";
import { IconBraces, IconHistory } from "@tabler/icons-react";
import { openSurface } from "../surfaces/open";

const BAR_STYLE: CSSProperties = {
  height: "var(--ui-context-bar-h)",
  flex: "0 0 auto",
  minWidth: 0,
  display: "flex",
  alignItems: "center",
  gap: "var(--ui-space-2)",
  padding: "0 var(--ui-space-2)",
  whiteSpace: "nowrap",
  overflow: "hidden",
  textOverflow: "ellipsis",
};

export interface ContextBarProps {
  chatId?: string | null;
}

export function ContextBar({ chatId }: ContextBarProps): ReactElement {
  const scopedChat = chatId !== undefined && chatId !== null && chatId !== "" ? chatId : null;

  const open = (kind: "history" | "context"): void => {
    if (scopedChat === null) return;
    void openSurface({ kind, chatId: scopedChat }, "window");
  };

  return (
    <div data-ui-surface="context-bar" style={BAR_STYLE}>
      {scopedChat !== null ? (
        <>
          <Button
            aria-label="History"
            size="compact-xs"
            variant="subtle"
            leftSection={<IconHistory size={14} stroke={1.5} />}
            onClick={() => open("history")}
          >
            History
          </Button>
          <Button
            aria-label="Context"
            size="compact-xs"
            variant="subtle"
            leftSection={<IconBraces size={14} stroke={1.5} />}
            onClick={() => open("context")}
          >
            Context
          </Button>
        </>
      ) : null}
    </div>
  );
}
