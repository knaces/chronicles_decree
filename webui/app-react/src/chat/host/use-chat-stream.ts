// Chat stream host data binding (ui-chat-stream.md 2.1, 6, 7, 9 Phase B2).
// One overlay, one projection, one virtualizer, one scroll owner: this hook
// only gathers the Query pages, the snapshot window, the overlay annotation,
// the roster names, the images, and the B2 actions into one view for
// `ChatStreamHost`. The stream root re-renders on a structural change only;
// `stage-text.ts` keeps tokens off this path (2.2).
//
// Load-bearing rules:
// - `reply-job.ts` is the only job input: the pending count, the generation
//   gate, the turn notice, and the R1-R6/Edit coverage all derive from it, and
//   no component reads `jobs/*` or a local `sync.jobs` mirror.
// - Rows are the Query pages; the snapshot's newest window is merged into them
//   by id (`paging.ts mergeTurnHistory`) instead of riding as a second page.
// - The snapshot feeds the job store through `use-job-feed.ts`, the one
//   producer.

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { notifications } from "@mantine/notifications";
import type { QueryClient } from "@tanstack/react-query";
import { ApiError } from "../../api/http";
import { createTurnPager, flattenImages, mergeTurnHistory } from "../data/paging";
import type { TurnPager } from "../data/paging";
import {
  useChatHealth,
  useChatImagePages,
  useChatOverlay,
  useChatSession,
  useChatSync,
  useChatTurnPages,
} from "../data/use-chat-queries";
import { useJobFeed } from "../data/use-job-feed";
import { invalidateChatQueries } from "../data/use-chat-sync";
import type { ChatTurn as WireChatTurn } from "../data/wire";
import { cancelReply, useJobCoverage, useReplyJob } from "../state/reply-job";
import type { ReplyJobState } from "../state/reply-job";
import type { OverlayHealth } from "../state/chat-overlay";
import { createStreamUi } from "../state/stream-ui";
import type { StreamUiStore } from "../state/stream-ui";
import { subscribeTurnJump, takeTurnJump } from "../state/turn-jump";
import { assertProjection, createProjectionCache } from "../stream/project-stream";
import type { StageTextStore } from "../stream/stage-text";
import type { MediaItem } from "../stream/media-block";
import type { ChatTurn, StreamModel, TailRow } from "../stream/types";
import { buildProjectionInput } from "../stream-model";
import { createChatActions, defaultChatHostClient } from "./actions";
import type { ChatActions, ChatHostClient, ChatToast } from "./actions";

const ACTIVE_PHASES = new Set(["queued", "running"]);

export interface ChatStreamOptions {
  chatId: number;
  /** HTTP seam for the B2 mutations; defaults to the real `apiJSON` client. */
  client?: ChatHostClient;
  /** Pager/action cache; queries still read the nearest provider. */
  queryClient?: QueryClient;
  pager?: TurnPager;
  /** Replaces the default actions (tests and future surfaces). */
  actions?: ChatActions;
  /** Host notice hook; the scroll notices also render inside the stream. */
  onNotice?(message: string): void;
}

export interface ChatStreamView {
  /** True once the snapshot seeded the overlay and the rows are loaded. */
  ready: boolean;
  failed: boolean;
  retry(): void;
  model: StreamModel;
  ui: StreamUiStore;
  stageText: StageTextStore;
  /** 1 while a text job is queued/running, else 0 (jump-to-latest). */
  pendingTurns: number;
  /** The one job projection: phase, error, request id. */
  replyJob: ReplyJobState;
  /** Overlay stream health; `gap`/`offline` drive the sync banner. */
  syncHealth: OverlayHealth;
  /** Rebuilds the view from the server (sync + turns). */
  resync(): void;
  anchorId: number | null;
  /** Non-greeting `meta.system` rows of the current turn (4.3). */
  systemRows: ChatTurn[];
  memberNameFor(member: number | null): string | null;
  reasoningFor(row: TailRow): string | null;
  mediaFor(row: TailRow): MediaItem[] | null;
  actions: ChatActions;
  /** Host loader for the scroll controller; true = a repaint is coming. */
  requestTurn(turnKey: string): boolean;
  /** Writes the host notice; the scroll controller's notices land here too. */
  notify(message: string): void;
  notice: string | null;
}

/** Rows after the anchor boundary, up to the next boundary, that are details. */
function systemRowsFor(
  rows: readonly WireChatTurn[],
  anchorId: number | null,
): WireChatTurn[] {
  if (anchorId === null) return [];
  const ordered = [...rows].sort((a, b) => a.position - b.position || a.id - b.id);
  const start = ordered.findIndex((row) => row.id === anchorId);
  if (start < 0) return [];
  const out: WireChatTurn[] = [];
  for (const row of ordered.slice(start + 1)) {
    const boundary = row.role === "user" || row.meta?.owner_kind === "greeting";
    if (boundary) break;
    if (row.meta?.system === true) out.push(row);
  }
  return out;
}

/** `meta.extra.reasoning` is the stored variant reasoning (server chat/variants.go). */
function reasoningOf(row: WireChatTurn | undefined): string | null {
  const value = row?.meta?.extra?.reasoning;
  return typeof value === "string" && value.trim() !== "" ? value : null;
}

export function useChatStream({
  chatId,
  client = defaultChatHostClient,
  queryClient,
  pager,
  actions: injectedActions,
  onNotice,
}: ChatStreamOptions): ChatStreamView {
  const contextClient = useQueryClient();
  const queryCache = queryClient ?? contextClient;

  const session = useChatSession(chatId);
  const images = useChatImagePages(chatId);
  const overlay = useChatOverlay(chatId);
  const turnPages = useChatTurnPages(chatId);
  // Same query key as `useChatOverlay`'s seed read: one snapshot per chat.
  const sync = useChatSync(chatId);
  // The snapshot is the one producer of the job store for this chat.
  useJobFeed(chatId, sync.data);

  const overlayState = useSyncExternalStore(overlay.subscribe, overlay.getState);
  const replyJob = useReplyJob(chatId);
  const syncHealth = useChatHealth(chatId);
  const [ui] = useState(createStreamUi);
  const [notice, setNotice] = useState<string | null>(null);
  const showNotice = useCallback(
    (message: string) => {
      setNotice(message);
      onNotice?.(message);
    },
    [onNotice],
  );
  const showToast = useCallback((toast: ChatToast) => {
    notifications.show({
      title: toast.title,
      message: toast.message,
      color: "green",
      autoClose: 5000,
    });
  }, []);

  // The newest window belongs to the pages: the snapshot refresh updates rows
  // in place, and the infinite query keeps owning page 0's cursor.
  const pages = turnPages.data?.pages ?? [];
  useEffect(() => {
    if (sync.data) mergeTurnHistory(queryCache, chatId, sync.data.history);
  }, [sync.data, queryCache, chatId]);

  // D-B: a jump request ("Open turn", an APP_INTENT jump) becomes this stream's
  // pending scroll target while its chat is mounted. A request for another chat
  // stays in the one-shot store until that chat's stream drains it. The drain
  // lands before subscribing, so a target written before this mount is not lost.
  useEffect(() => {
    const drain = (): void => {
      const turnKey = takeTurnJump(chatId);
      if (turnKey === null) return;
      ui.setPendingScroll({ turnKey, highlightUntil: Date.now() });
    };
    drain();
    return subscribeTurnJump(drain);
  }, [chatId, ui]);

  const generationPending = ACTIVE_PHASES.has(replyJob.phase);

  const project = useRef(createProjectionCache()).current;
  const model = useMemo(() => {
    const input = buildProjectionInput({
      pages,
      overlay: overlayState,
      structureRev: overlayState.structureRev,
      generationPending,
    });
    const next = project(input);
    if (import.meta.env.DEV) assertProjection(next, overlayState.anchorId);
    return next;
  }, [pages, overlayState, project, generationPending]);

  const wireRows = useMemo<WireChatTurn[]>(
    () => pages.flatMap((page) => page.turns),
    [pages],
  );
  const wireById = useMemo(
    () => new Map(wireRows.map((row) => [row.id, row])),
    [wireRows],
  );

  const positionOf = useCallback(
    (turnId: number): number | null => wireById.get(turnId)?.position ?? null,
    [wireById],
  );

  const coverageOptions = useMemo(
    () => ({ boundaryPosition: overlayState.anchorPosition, positionOf }),
    [overlayState.anchorPosition, positionOf],
  );
  const coverage = useJobCoverage(chatId, coverageOptions);

  const imagesByTurn = useMemo(() => {
    const map = new Map<number, MediaItem[]>();
    const ordered = [...flattenImages(images.data)].sort(
      (a, b) => a.position - b.position || a.id - b.id,
    );
    for (const image of ordered) {
      // A cancelled image is absent (8); an unanchored image opens no turn.
      if (image.status === "cancelled" || !image.anchor_turn_id || !image.url) continue;
      const list = map.get(image.anchor_turn_id) ?? [];
      list.push({
        id: String(image.id),
        url: image.url,
        alt: image.prompt ?? "Image",
        width: image.width,
        height: image.height,
        image,
        chatId,
      });
      map.set(image.anchor_turn_id, list);
    }
    return map;
  }, [images.data, chatId]);

  const systemRows = useMemo(
    () => systemRowsFor(wireRows, overlayState.anchorId),
    [wireRows, overlayState.anchorId],
  );

  const memberNameFor = useCallback(
    (member: number | null): string | null => {
      if (member === null) return null;
      if (member === 0) return "You";
      return session.data?.partyNames[member] ?? `#${member}`;
    },
    [session.data],
  );

  const reasoningFor = useCallback(
    (row: TailRow): string | null => reasoningOf(wireById.get(row.row.id)),
    [wireById],
  );

  const mediaFor = useCallback(
    (row: TailRow): MediaItem[] | null => imagesByTurn.get(row.row.id) ?? null,
    [imagesByTurn],
  );

  const candidateIdMap = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const slot of sync.data?.current_turn.slots ?? []) {
      map.set(slot.key, (slot.candidates ?? []).map((candidate) => candidate.id));
    }
    return map;
  }, [sync.data]);

  const candidateIds = useCallback(
    (slotKey: string): readonly string[] => candidateIdMap.get(slotKey) ?? [],
    [candidateIdMap],
  );

  const stop = useCallback(() => {
    void cancelReply(chatId).then(
      () => {
        invalidateChatQueries(queryCache, chatId);
      },
      (error: unknown) => {
        // `jobStore.cancel` already treats a 404 as "the job moved on".
        if (error instanceof ApiError && error.status === 404) return;
        showNotice("Stop failed");
      },
    );
  }, [chatId, queryCache, showNotice]);

  const resync = useCallback(() => {
    invalidateChatQueries(queryCache, chatId);
  }, [queryCache, chatId]);

  const greetings = session.data?.greetings ?? [];
  const greetingArg =
    greetings.length > 1
      ? { index: session.data?.greeting_index ?? 0, total: greetings.length }
      : undefined;

  const defaultActions = useMemo(
    () =>
      createChatActions({
        chatId,
        client,
        overlay,
        queryClient: queryCache,
        coverage,
        positionOf,
        turns: model.items,
        anchorId: overlayState.anchorId,
        memberNameFor,
        ...(greetingArg ? { greeting: greetingArg } : {}),
        candidateIds,
        notify: showNotice,
        toast: showToast,
        stop,
      }),
    [
      chatId,
      client,
      overlay,
      queryCache,
      coverage,
      positionOf,
      model.items,
      overlayState.anchorId,
      memberNameFor,
      greetingArg,
      candidateIds,
      showNotice,
      showToast,
      stop,
    ],
  );

  const turnPager = useMemo(
    () => pager ?? createTurnPager({ queryClient: queryCache, chatId }),
    [pager, queryCache, chatId],
  );

  const requestTurn = useCallback(
    (turnKey: string): boolean => {
      // Accept first and let the pager's resolved boolean own the miss notice:
      // the scroll hook stays silent on an accepted request (6.2, 6.4), so the
      // host is the one writer of "Turn not loaded" and clears it on success.
      void turnPager.requestTurn(turnKey).then((found) => {
        if (found) {
          setNotice(null);
          return;
        }
        showNotice("Turn not loaded");
      });
      return true;
    },
    [turnPager, showNotice],
  );

  const ready =
    sync.data !== undefined && turnPages.data !== undefined && syncHealth !== "unknown";

  return {
    ready,
    failed: sync.isError && sync.data === undefined,
    retry: () => {
      void sync.refetch();
    },
    model,
    ui,
    stageText: overlayState.stageText,
    pendingTurns: generationPending ? 1 : 0,
    replyJob,
    syncHealth,
    resync,
    anchorId: overlayState.anchorId,
    systemRows,
    memberNameFor,
    reasoningFor,
    mediaFor,
    actions: injectedActions ?? defaultActions,
    requestTurn,
    notify: showNotice,
    notice,
  };
}
