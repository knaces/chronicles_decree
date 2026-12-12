// Chat stream host data binding (ui-chat-stream.md 2.1, 6, 7, 9 Phase B1).
// One overlay, one projection, one virtualizer, one scroll owner: this hook
// only gathers the Query pages, the snapshot window, the overlay annotation,
// the roster names, the images, and the B1 actions into one view for
// `ChatStreamHost`. The stream root re-renders on a structural change only;
// `stage-text.ts` keeps tokens off this path (2.2).
//
// Rows are the Query pages plus the snapshot history window (2.1 step 1). The
// snapshot window rides as one extra newest-first page, so there is exactly one
// projection input shape and no second row store.

import { useCallback, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { useQueryClient } from "@tanstack/react-query";
import type { QueryClient } from "@tanstack/react-query";
import { createTurnPager } from "../data/paging";
import type { TurnPager } from "../data/paging";
import {
  useChatImages,
  useChatOverlay,
  useChatSession,
  useChatSync,
  useChatTurnPages,
} from "../data/use-chat-queries";
import type { ChatSyncSnapshot, ChatTurn as WireChatTurn, TurnWindowPage } from "../data/wire";
import { createStreamUi } from "../state/stream-ui";
import type { StreamUiStore } from "../state/stream-ui";
import { assertProjection, createProjectionCache } from "../stream/project-stream";
import type { StageTextStore } from "../stream/stage-text";
import type { MediaItem } from "../stream/media-block";
import type { ChatTurn, StreamModel, TailRow } from "../stream/types";
import { buildProjectionInput } from "../stream-model";
import {
  createChatActions,
  defaultChatHostClient,
} from "./actions";
import type { ChatActions, ChatHostClient } from "./actions";

const EMPTY_ROW_IDS: ReadonlySet<number> = new Set<number>();
const ACTIVE_JOB_STATES = new Set(["queued", "running"]);

export interface ChatStreamOptions {
  chatId: number;
  /** HTTP seam for the B1 mutations; defaults to the real `apiJSON` client. */
  client?: ChatHostClient;
  /** Pager/action cache; queries still read the nearest provider. */
  queryClient?: QueryClient;
  pager?: TurnPager;
  /** Replaces the B1 default actions (tests and future surfaces). */
  actions?: ChatActions;
  /** Host notice hook; the scroll notices also render inside the stream. */
  onNotice?(message: string): void;
}

export interface ChatStreamView {
  /** True once the sync snapshot seeded the overlay. */
  ready: boolean;
  failed: boolean;
  retry(): void;
  model: StreamModel;
  ui: StreamUiStore;
  stageText: StageTextStore;
  pendingTurns: number;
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

function pageOf(history: readonly WireChatTurn[]): TurnWindowPage {
  return { turns: [...history], has_more: false, next_before: 0 };
}

function isActiveJob(snapshot: ChatSyncSnapshot | undefined): boolean {
  return (snapshot?.jobs ?? []).some((job) => ACTIVE_JOB_STATES.has(job.state));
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
  const images = useChatImages(chatId);
  const overlay = useChatOverlay(chatId);
  const turnPages = useChatTurnPages(chatId);
  // Same query key as `useChatOverlay`'s seed read: one snapshot per chat.
  const sync = useChatSync(chatId);

  const overlayState = useSyncExternalStore(overlay.subscribe, overlay.getState);
  const [ui] = useState(createStreamUi);
  const [notice, setNotice] = useState<string | null>(null);
  const showNotice = useCallback(
    (message: string) => {
      setNotice(message);
      onNotice?.(message);
    },
    [onNotice],
  );

  const pages = useMemo<TurnWindowPage[]>(() => {
    const list = [...(turnPages.data?.pages ?? [])];
    const history = sync.data?.history;
    if (history && history.length > 0) list.push(pageOf(history));
    return list;
  }, [turnPages.data, sync.data]);

  const project = useRef(createProjectionCache()).current;
  const model = useMemo(() => {
    const input = buildProjectionInput({
      pages,
      overlay: overlayState,
      structureRev: overlayState.structureRev,
    });
    const next = project(input);
    if (import.meta.env.DEV) assertProjection(next, overlayState.anchorId);
    return next;
  }, [pages, overlayState, project]);

  const wireRows = useMemo<WireChatTurn[]>(
    () => pages.flatMap((page) => page.turns),
    [pages],
  );
  const wireById = useMemo(
    () => new Map(wireRows.map((row) => [row.id, row])),
    [wireRows],
  );

  const imagesByTurn = useMemo(() => {
    const map = new Map<number, MediaItem[]>();
    const ordered = [...(images.data?.images ?? [])].sort(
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
      });
      map.set(image.anchor_turn_id, list);
    }
    return map;
  }, [images.data]);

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

  const sealedRowIds = useMemo(() => {
    const sealed = new Set<number>();
    const live = new Set<number>();
    for (const item of model.items) {
      const target = item.annotation === null ? sealed : live;
      if (item.opener) target.add(item.opener.id);
      for (const row of item.tail) target.add(row.row.id);
    }
    return { sealed, live };
  }, [model]);

  const activeGeneration =
    overlayState.stages.some((stage) => stage.pending) || isActiveJob(sync.data);

  const defaultActions = useMemo(
    () =>
      createChatActions({
        chatId,
        client,
        overlay,
        queryClient: queryCache,
        sealedRowIds: sealedRowIds.sealed,
        coveredRowIds: activeGeneration ? sealedRowIds.live : EMPTY_ROW_IDS,
        candidateIds,
        notify: showNotice,
      }),
    [
      chatId,
      client,
      overlay,
      queryCache,
      sealedRowIds,
      activeGeneration,
      candidateIds,
      showNotice,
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

  const ready = sync.data !== undefined && overlayState.health !== "unknown";

  return {
    ready,
    failed: sync.isError && sync.data === undefined,
    retry: () => {
      void sync.refetch();
    },
    model,
    ui,
    stageText: overlayState.stageText,
    pendingTurns: overlayState.stages.filter((stage) => stage.pending).length,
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
