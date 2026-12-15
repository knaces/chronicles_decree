// One gallery tile (ui-remaining-surfaces.md 13 P5.3b row 5, 9.5). The frame
// reserves its aspect from the row's `width`/`height` (1:1 when either is
// missing) before the image loads, so the grid never reflows; the image itself is
// lazy and cover-cropped.
//
// Read-only except a missing/404 tile: a ready row opens the shared lightbox
// through the embedding callback, every status offers the inspector
// (regenerate/delete live there), and a non-ready row opens no viewer. A
// missing row (empty URL, `status: "missing"`, or an image load error) shows a
// tile error box with Retry (local nonce + cache-bust + panel gallery refetch)
// and Remove (confirm -> DELETE -> invalidate the one images key through the
// document Query singleton). No local viewer, no scroll, and no `data-media-*`
// name: those belong to the stream's `media-block.tsx`.

import { useEffect, useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import { Button, Group, Image, Text } from "@mantine/core";
import { IconInfoCircle } from "@tabler/icons-react";
import { apiJSON } from "../../api/http";
import { chatKeys } from "../../chat/data/keys";
import { getChatQueryClient } from "../../chat/data/query-client";
import { useTransportUp } from "../../chat/composer/use-transport-health";
import type { ChatImage } from "../../chat/data/wire";
import { FALLBACK_ALT } from "../../media/media-slides";
import { confirm } from "../../shell/dialogs";

export interface MediaTileProps {
  chatId: number;
  image: ChatImage;
  /** Rows in this row's variant family (`variant_of ?? id`) among the loaded rows. */
  variantCount: number;
  onOpen(image: ChatImage): void;
  onInspect(image: ChatImage): void;
  /** Panel callback: refetches the one gallery query after a tile retry. */
  onRetry(image: ChatImage): void;
}

const SQUARE_RATIO = "1 / 1";

/** The four non-terminated statuses that earn an overlay; `ready` opens instead. */
const OVERLAY_STATUS: Record<string, string> = {
  queued: "Queued",
  generating: "Generating...",
  error: "Error",
  cancelled: "Cancelled",
};

const FRAME_STYLE: CSSProperties = {
  position: "relative",
  minWidth: 0,
  borderRadius: "var(--ui-radius-md)",
  border: "1px solid var(--ui-border)",
  background: "var(--ui-panel)",
  overflow: "hidden",
};

const IMAGE_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  height: "100%",
  objectFit: "cover",
};

const OPEN_STYLE: CSSProperties = {
  display: "block",
  width: "100%",
  height: "100%",
  padding: 0,
  border: "none",
  background: "transparent",
  cursor: "zoom-in",
};

const MISSING_STYLE: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  flexDirection: "column",
  alignItems: "center",
  justifyContent: "center",
  gap: "var(--ui-space-1)",
  padding: "var(--ui-space-1)",
  background: "var(--ui-panel)",
  textAlign: "center",
};

const STATUS_STYLE: CSSProperties = {
  position: "absolute",
  inset: 0,
  display: "flex",
  alignItems: "center",
  justifyContent: "center",
  padding: "var(--ui-space-1)",
  background: "var(--ui-overlay, rgba(0, 0, 0, 0.45))",
  color: "var(--ui-on-overlay, #fff)",
  fontSize: "var(--ui-font-label)",
  textAlign: "center",
};

const BADGE_STYLE: CSSProperties = {
  position: "absolute",
  bottom: "var(--ui-space-1)",
  left: "var(--ui-space-1)",
  padding: "0 6px",
  borderRadius: "var(--ui-radius-sm)",
  background: "var(--ui-panel)",
  border: "1px solid var(--ui-border)",
  color: "var(--ui-muted)",
  fontFamily: "var(--ui-font)",
  fontSize: "var(--ui-font-label)",
};

const INSPECT_STYLE: CSSProperties = {
  position: "absolute",
  top: "var(--ui-space-1)",
  right: "var(--ui-space-1)",
  display: "inline-flex",
  alignItems: "center",
  justifyContent: "center",
  padding: 4,
  border: "1px solid var(--ui-border)",
  borderRadius: "var(--ui-radius-sm)",
  background: "var(--ui-panel)",
  color: "var(--ui-muted)",
  cursor: "pointer",
};

function ratioOf(image: ChatImage): string {
  const { width, height } = image;
  if (width && height && width > 0 && height > 0) return `${width} / ${height}`;
  return SQUARE_RATIO;
}

function altOf(image: ChatImage): string {
  return image.prompt !== undefined && image.prompt !== "" ? image.prompt : FALLBACK_ALT;
}

function retrySrc(url: string, attempt: number): string {
  if (attempt <= 0 || url === "") return url;
  return `${url}${url.includes("?") ? "&" : "?"}retry=${attempt}`;
}

function failureMessage(failure: unknown): string {
  return failure instanceof Error && failure.message !== "" ? failure.message : "The request failed.";
}

export function MediaTile({
  chatId,
  image,
  variantCount,
  onOpen,
  onInspect,
  onRetry,
}: MediaTileProps): ReactElement {
  const alt = altOf(image);
  const overlay = OVERLAY_STATUS[image.status];
  const online = useTransportUp(chatId);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [writeError, setWriteError] = useState<string | null>(null);

  useEffect(() => {
    setLoadError(false);
    setAttempt(0);
    setWriteError(null);
  }, [image.id, image.url, image.status]);

  const missing =
    overlay === undefined &&
    (image.status === "missing" || image.url === "" || loadError);
  const ready = image.status === "ready" && image.url !== "" && !missing;
  const showPicture = image.url !== "" && !missing;

  const picture = showPicture ? (
    <Image
      key={`${image.url}#${attempt}`}
      src={retrySrc(image.url, attempt)}
      alt={alt}
      fit="cover"
      loading="lazy"
      style={IMAGE_STYLE}
      onError={() => setLoadError(true)}
    />
  ) : null;

  const offlineReason = online ? undefined : "Offline: reconnect to retry or remove.";

  const retry = (): void => {
    if (busy || !online) return;
    setWriteError(null);
    setLoadError(false);
    setAttempt((current) => current + 1);
    onRetry(image);
  };

  const remove = async (): Promise<void> => {
    setBusy(true);
    setWriteError(null);
    try {
      await apiJSON<void>(`/chats/${chatId}/images/${image.id}`, { method: "DELETE" });
      await getChatQueryClient().invalidateQueries({ queryKey: chatKeys.images(chatId) });
    } catch (failure) {
      setWriteError(failureMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  const requestRemove = (): void => {
    if (busy || !online) return;
    confirm({
      title: "Remove image",
      body: `Remove image #${image.id}? The generated asset is removed and cannot be restored.`,
      confirmLabel: "Remove",
      destructive: true,
      onConfirm: () => {
        void remove();
      },
    });
  };

  return (
    <div data-ui-media-tile={image.id} style={{ ...FRAME_STYLE, aspectRatio: ratioOf(image) }}>
      {missing ? (
        <div
          data-ui-media-missing={image.id}
          role="group"
          aria-label={`Image ${image.id} missing`}
          style={MISSING_STYLE}
        >
          <Text size="xs" fw={500} c="dimmed" data-ui-media-missing-label="true">
            Image missing
          </Text>
          <Group gap={4} wrap="nowrap">
            <Button
              size="compact-xs"
              variant="default"
              data-ui-media-retry={image.id}
              disabled={busy || !online}
              title={offlineReason}
              onClick={retry}
            >
              Retry
            </Button>
            <Button
              size="compact-xs"
              variant="light"
              color="red"
              data-ui-media-remove={image.id}
              disabled={busy || !online}
              title={offlineReason}
              onClick={requestRemove}
            >
              Remove
            </Button>
          </Group>
          {online ? null : (
            <Text size="xs" c="dimmed" data-ui-media-offline-reason="true">
              {offlineReason}
            </Text>
          )}
          {writeError === null ? null : (
            <Text size="xs" c="red" role="alert" data-ui-media-error={image.id}>
              {writeError}
            </Text>
          )}
        </div>
      ) : ready ? (
        <button
          type="button"
          data-ui-media-open={image.id}
          aria-label={alt}
          onClick={() => onOpen(image)}
          style={OPEN_STYLE}
        >
          {picture}
        </button>
      ) : (
        picture
      )}
      {overlay === undefined ? null : (
        <div data-ui-media-status={image.status} style={STATUS_STYLE}>
          {overlay}
        </div>
      )}
      {variantCount > 1 ? (
        <span
          data-ui-media-variants={variantCount}
          aria-label={`${variantCount} variants`}
          style={BADGE_STYLE}
        >
          {variantCount}
        </span>
      ) : null}
      <button
        type="button"
        data-ui-media-inspect={image.id}
        aria-label={`Inspect image ${image.id}`}
        onClick={() => onInspect(image)}
        style={INSPECT_STYLE}
      >
        <IconInfoCircle size={14} aria-hidden />
      </button>
    </div>
  );
}
