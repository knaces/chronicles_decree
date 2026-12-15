// Media rail/window/popout body (ui-remaining-surfaces.md 13 P5.3b row 7). One
// infinite `chatKeys.images` gallery grouped by turn, session-memory collapsed
// groups, and "Open turn" - which only names a target; the stream stays the only
// scroll owner (`surfaces/intents.ts` -> `chat/state/turn-jump.ts`).
//
// Read-only apart from a missing/404 tile's Remove command: a tile opens the
// shared lightbox and the shared inspector (`src/media/media-facade.ts`), a
// group requests a turn jump, and a missing tile retries through the panel's
// gallery refetch (removal DELETEs and invalidates the one images key). No
// second viewer, second image query, or second scroller exists here. The rail
// body is the one scroll owner; "Load older images" is a button, not an
// `IntersectionObserver`, because a second observer would need a second scroller.
//
// Group labels read `turnOrdinals` over the loaded turn pages (the same ordinal
// rule `projectStream` applies), never a locally re-derived sort.

import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { Button } from "@mantine/core";
import { IconPhoto } from "@tabler/icons-react";
import type { ChatImage } from "../../chat/data/wire";
import { useChatTurnPages } from "../../chat/data/use-chat-queries";
import { turnOrdinals } from "../../chat/stream/project-stream";
import { openMediaInspector, openMediaLightbox } from "../../media/media-facade";
import { ContentBlock, EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import { RailPanelBody, RailPanelHeader } from "../../shell/rail";
import { numericChatOf } from "../chat-scope";
import { openTurn } from "../intents";
import type { SurfaceProps } from "../types";
import { toggleGroup, useCollapsedTurns } from "./media-collapse";
import { mediaGroups, useMediaGallery, variantCounts } from "./media-queries";
import { MediaTurnGroup } from "./media-turn-group";

export const MEDIA_CSS_ID = "ui-media-css";

/**
 * The panel's single injected block. Tile columns are a container query on the
 * surface root, so a narrow rail and a wide window share one rule; the 1:1 tile
 * frame comes from `aspectRatio`, never a fixed pixel box.
 */
export const MEDIA_CSS = `[data-ui-surface="media"] {
  container-type: inline-size;
  container-name: media;
}
[data-ui-media-list] {
  display: flex;
  flex-direction: column;
  gap: var(--ui-space-3);
  padding: var(--ui-space-2);
}
[data-ui-media-grid] {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(140px, 1fr));
  gap: var(--ui-space-2);
}
[data-ui-media-grid][hidden] { display: none; }
@container media (width < 480px) {
  [data-ui-media-grid] { grid-template-columns: repeat(auto-fill, minmax(110px, 1fr)); }
}
`;

/** Writes `<style id="ui-media-css">` once; repeated mounts are no-ops. */
export function ensureMediaCss(
  doc: Document | undefined = typeof document === "undefined" ? undefined : document,
): void {
  if (!doc) return;
  if (doc.getElementById(MEDIA_CSS_ID)) return;
  const style = doc.createElement("style");
  style.id = MEDIA_CSS_ID;
  style.textContent = MEDIA_CSS;
  doc.head.appendChild(style);
}

const HEADER_STYLE = {
  position: "sticky",
  top: 0,
  zIndex: 1,
  background: "var(--ui-panel)",
} as const;

function MediaBody({ chatId }: { chatId: number }): ReactElement {
  const { query, images } = useMediaGallery(chatId);
  const turnPages = useChatTurnPages(chatId);
  const collapsedTurns = useCollapsedTurns(chatId);
  const [ready, setReady] = useState(false);

  const ordinals = useMemo(
    () => turnOrdinals(turnPages.data?.pages.flatMap((page) => page.turns) ?? []),
    [turnPages.data],
  );
  const groups = useMemo(() => mediaGroups(images, ordinals), [images, ordinals]);
  const variants = useMemo(() => variantCounts(images), [images]);

  const hasFrame = query.data !== undefined;
  useEffect(() => {
    if (!hasFrame) return undefined;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [hasFrame]);

  useEffect(() => {
    ensureMediaCss();
  }, []);

  const open = (image: ChatImage): void => openMediaLightbox(images, image.id);
  const inspect = (image: ChatImage): void => openMediaInspector(image, chatId);
  const retry = (_image: ChatImage): void => {
    void query.refetch();
  };

  return (
    <div
      data-ui-surface="media"
      data-ui-ready={ready ? "surface" : undefined}
      style={{ minHeight: 0 }}
    >
      {/* Header is sticky inside the tile list's one scroll owner, `RailPanelBody`. */}
      <div data-ui-media-header="true" style={HEADER_STYLE}>
        <RailPanelHeader
          title="Media"
          icon={<IconPhoto size={14} />}
          count={images.length}
          onRefresh={() => void query.refetch()}
        />
      </div>
      <RailPanelBody>
        {query.isPending && query.data === undefined ? (
          <SkeletonBlock variant="media" label="Loading media" />
        ) : null}
        {query.isError && query.data === undefined ? (
          <ErrorBlock
            title="Media could not be loaded"
            message="The image request failed. Retry, or check the connection."
            retry={() => void query.refetch()}
          />
        ) : null}
        {query.data === undefined ? null : (
          <>
            {query.isError ? (
              <ErrorBlock
                title="The gallery is out of date"
                message="Showing the last known images."
                retry={() => void query.refetch()}
              />
            ) : null}
            {images.length === 0 ? (
              <EmptyStateBlock
                icon={<IconPhoto size={28} />}
                title="Images generated in this chat will appear here."
              />
            ) : (
              <ContentBlock>
                <div data-ui-media-list="true">
                  {groups.map((group) => (
                    <MediaTurnGroup
                      key={group.turnId}
                      chatId={chatId}
                      group={group}
                      collapsed={collapsedTurns.has(group.turnId)}
                      onToggle={() => toggleGroup(chatId, group.turnId)}
                      onOpenTurn={() => openTurn(chatId, group.turnId)}
                      onOpen={open}
                      onInspect={inspect}
                      onRetry={retry}
                      variants={variants}
                    />
                  ))}
                  {query.hasNextPage ? (
                    <Button
                      size="xs"
                      variant="light"
                      fullWidth
                      data-ui-media-older="true"
                      loading={query.isFetchingNextPage}
                      disabled={query.isFetchingNextPage}
                      onClick={() => void query.fetchNextPage()}
                    >
                      Load older images
                    </Button>
                  ) : null}
                </div>
              </ContentBlock>
            )}
          </>
        )}
      </RailPanelBody>
    </div>
  );
}

export default function MediaPanel({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "media");

  if (chatId === null) {
    return (
      <div data-ui-surface="media">
        <RailPanelHeader title="Media" icon={<IconPhoto size={14} />} />
        <RailPanelBody>
          <EmptyStateBlock
            icon={<IconPhoto size={28} />}
            title="No chat selected"
            description="Open a chat to see its media."
          />
        </RailPanelBody>
      </div>
    );
  }

  return <MediaBody chatId={chatId} />;
}
