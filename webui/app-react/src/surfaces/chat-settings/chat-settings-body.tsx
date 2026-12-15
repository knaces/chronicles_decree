// The chat-settings window/popout body (ui-remaining-surfaces.md 13 P5.5 D-5a-2,
// contract row 9). One `EditorShell`, one draft, and one channel per tab for all
// six rows: General, Party, Images, History, Regex, Compression.
//
// Host split (D-5a-2, C-12): the master window host renders body + footer only,
// because the P2 window title bar already draws the title and the transfers; a
// popout renders the compact shell header and its guarded Close. `sections` is
// the six-tab strip the shell already supports (never `nav`, which is the
// settings page list), and `activeSection`/`onSectionChange` are the instance tab
// store -- switching a tab is session state, not a close path, so it never
// prompts and never writes.
//
// Identity (D-5a-3): the draft/guard id is the instance key, because the tab
// model, the window menu, and the popout gate all address that one id
// (`isTabDirty(key)`, `assertCanLeave(key)`). `useDraft` is the only registrar --
// a manual `registerDirtyPredicate` would double-register and let the guard id
// drift from the draft id. R-6 needs no `EditorSurfaceId` widening: `useDraft`,
// `ActionRegion` and `EditorShell.surfaceId` all take `string`.
//
// Readiness is per tab, not per build: the active row paints as soon as its own
// channel has a value, so one slow channel cannot blank the other five tabs. The
// `data-ui-ready` marker still waits for every channel, because it answers "the
// whole host is loaded", not "the active tab is".
//
// The chat comes from the key only: a popout document has `host.chatId === null`
// and this module never reads `location.search` (surfaces/AGENTS.md).

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import type { ReactElement } from "react";
import { IconAdjustments } from "@tabler/icons-react";
import { useDraft } from "../../editor/draft-controller";
import { EditorShell } from "../../editor/editor-shell";
import type { EditorSection } from "../../editor/editor-shell";
import type { EditorHost } from "../../editor/types";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import { actionRegionProps } from "../../settings/page-kit";
import { numericChatOf } from "../chat-scope";
import { setTab, subscribeTab, tabFor } from "../instance-tab";
import { isMasterDocument } from "../intents";
import { surfaceFor } from "../registry";
import type { SurfaceProps } from "../types";
import { DEFAULT_CHAT_TAB, chatTabFor, renderedChatTabs } from "./chat-tab-map";
import { compressionChannel } from "./channels/compression";
import { generalChannel } from "./channels/general";
import { historyChannel } from "./channels/history";
import { imagesChannel } from "./channels/images";
import { partyChannel } from "./channels/party";
import { regexChannel } from "./channels/regex";

const FALLBACK_TITLE = "Chat settings";

const ROOT_STYLE = {
  height: "100%",
  minHeight: 0,
  minWidth: 0,
  display: "flex",
  flexDirection: "column",
} as const;

/** The def's title, so the header and the action region never restate a table fact. */
function surfaceTitle(): string {
  const def = surfaceFor("chat-settings");
  return typeof def?.title === "string" && def.title !== "" ? def.title : FALLBACK_TITLE;
}

function sectionsFor(): EditorSection[] {
  return renderedChatTabs().map((row) => ({ id: row.id, label: row.label }));
}

interface ChatSettingsSurfaceProps {
  chatId: number;
  /** The instance key: the tab id, the draft id, and the guard id. */
  surfaceId: string;
}

function ChatSettingsSurface({ chatId, surfaceId }: ChatSettingsSurfaceProps): ReactElement {
  const title = surfaceTitle();
  // One channel list per chat: the closure's baseline belongs to that chat.
  const channels = useMemo(
    () => [
      generalChannel(chatId),
      partyChannel(chatId),
      imagesChannel(chatId),
      historyChannel(chatId),
      regexChannel(chatId),
      compressionChannel(chatId),
    ],
    [chatId],
  );
  const draft = useDraft(surfaceId, channels, { title });
  const subscribe = useCallback(
    (listener: () => void) => subscribeTab(surfaceId, listener),
    [surfaceId],
  );
  const stored = useSyncExternalStore(subscribe, () =>
    tabFor(surfaceId, DEFAULT_CHAT_TAB),
  );
  const row = chatTabFor(stored);
  const sections = useMemo(sectionsFor, []);
  // A row id is its channel id (chat-tab-map.ts): the active tab gates on that
  // one channel, while the ready marker waits for the whole set.
  const loaded = channels.every((channel) => draft.values[channel.id] !== undefined);
  const activeLoaded = draft.values[row.id] !== undefined;
  const loadError = draft.loadError;
  // The controller exposes the first load message; the channel status covers a
  // second channel failing behind it, so the active tab never shows an endless
  // skeleton for a request that already failed.
  const activeError =
    !activeLoaded && draft.channelStatus(row.id) === "error"
      ? loadError !== null && loadError.channelId === row.id
        ? loadError.message
        : "The settings request failed."
      : null;

  // `data-ui-ready` after the first content frame, exactly like the P5 readers.
  const [ready, setReady] = useState(false);
  useEffect(() => {
    if (!loaded) {
      setReady(false);
      return undefined;
    }
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [loaded]);

  const host: EditorHost = isMasterDocument() ? "window" : "popout";

  return (
    <div
      data-ui-surface="chat-settings"
      data-ui-chat-id={chatId}
      data-ui-ready={ready ? "surface" : undefined}
      style={ROOT_STYLE}
    >
      <EditorShell
        host={host}
        title={title}
        scope="chat"
        bounds="form"
        sections={sections}
        activeSection={row.id}
        onSectionChange={(id) => {
          if (id !== row.id) setTab(surfaceId, id);
        }}
        surfaceId={surfaceId}
        actions={actionRegionProps(surfaceId, draft, { saveModel: "draft", title })}
        transfer={host === "popout" ? { onClose: () => window.close() } : undefined}
        scroll="body"
      >
        {!activeLoaded && activeError !== null ? (
          <ErrorBlock
            title="Chat settings could not be loaded"
            message={activeError}
            retry={() => void draft.reload(row.id)}
          />
        ) : null}
        {!activeLoaded && activeError === null ? (
          <SkeletonBlock variant="panel" label="Loading chat settings" />
        ) : null}
        {activeLoaded ? row.render({ chatId, draft }) : null}
      </EditorShell>
    </div>
  );
}

/**
 * No chat means no settings: the key carries the only chat id this document has,
 * so a key without a numeric chat renders the empty state instead of an editor
 * over nothing.
 */
export default function ChatSettingsBody({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "chat-settings");
  if (chatId === null) {
    return (
      <div data-ui-surface="chat-settings" style={ROOT_STYLE}>
        <EmptyStateBlock
          icon={<IconAdjustments size={28} />}
          title="No chat selected."
          description="Open a chat to change its settings."
        />
      </div>
    );
  }
  return <ChatSettingsSurface chatId={chatId} surfaceId={windowKey} />;
}
