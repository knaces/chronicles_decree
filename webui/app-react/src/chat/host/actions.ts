// Chat menu actions for the stream host (ui-chat-stream.md 8, 9 Phase B2).
// One `MenuAction[]` vocabulary per surface (ui-foundation.md F-10): the turn
// opener, the greeting, the tail group, and every message row resolve their
// entries here and both the kebab and the pointer context menu render that same
// array.
//
// Load-bearing rules:
// - `coverage` (from `state/reply-job.ts`, which re-exports `selectCoverage`) is
//   the one R1-R6/Edit gate. A blocked entry keeps its label, turns `disabled`
//   with `disabledReason`, and the menu then carries one `Stop generation`
//   entry; nothing is hidden and no retry entry exists.
// - Every destructive success awaits the response, then awaits BOTH refetches
//   of `['chat',id,'turns']` and `['chat',id,'sync']` (C-16,
//   `refetchChatQueries`): no optimistic list edit, no local candidate or
//   placeholder patch. A 409 refetches only.
// - Regenerate always sends `{after_turn_id, stages?}`, never `turn_id`.
// - A destructive turn confirm captures the accounting its body names and
//   recomputes it from the cached projection on confirm: a turn that changed
//   while the dialog was open is never submitted with a stale count (section 8).
// - R6 delete is the bounded server delete (`chat/turns.go DeleteTurn`); its
//   reply delete and every `Delete variant N` are flat siblings, so the kebab
//   and the pointer menu resolve one identical list with no submenu.
// - The repair menu that the turn notice renders is the same vocabulary: R1
//   (`r1.prev`/`r1.next`), R2 (`r2`), R3, R4 (`r4`), and R6 over the turn, each
//   with a unique id, so R2 and R4 never collide inside one menu.

import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import { ApiError, apiJSON } from "../../api/http";
import { chatKeys } from "../data/keys";
import { invalidateChatQueries, refetchChatQueries } from "../data/use-chat-sync";
import type { TurnWindowPage } from "../data/wire";
import type { ChatOverlayStore, OverlayStage } from "../state/chat-overlay";
import type { Coverage } from "../state/reply-job";
import type { MenuAction } from "../../shell/menu";
import { confirm, prompt } from "../../shell/dialogs";
import type { ConfirmOptions } from "../../shell/dialogs";
import type { TailRow, TurnItem } from "../stream/types";
import type { VariantControlProps } from "../stream/variant-control";
import { projectStream } from "../stream/project-stream";
import { buildProjectionInput, stageFromSlotKey } from "../stream-model";

/** Stage mask scope for one regenerate; the server default mask covers all. */
export type RegenerateStage = "primary" | "party" | "followup";

/** Why a destructive entry is greyed: a text job owns the turn. */
const LIVE_REASON = "Generation in progress";

/** Narrow HTTP seam for the B2 mutations; tests inject a fake server. */
export interface ChatHostClient {
  selectCandidate(chatId: number, slotKey: string, candidateId: string): Promise<unknown>;
  deleteCandidate(
    chatId: number,
    slotKey: string,
    candidateId: string,
  ): Promise<{ index: number; total: number }>;
  editTurn(chatId: number, turnId: number, text: string): Promise<unknown>;
  deleteTurn(chatId: number, turnId: number): Promise<unknown>;
  regenerate(
    chatId: number,
    afterTurnId: number,
    stages?: RegenerateStage[],
  ): Promise<unknown>;
  generateParty(chatId: number): Promise<unknown>;
  setGreetingIndex(chatId: number, index: number): Promise<unknown>;
}

/** One client request id; the server dedupes a text job by it. */
function newRequestId(): string {
  const cryptoObject = (globalThis as { crypto?: Crypto }).crypto;
  if (cryptoObject && typeof cryptoObject.randomUUID === "function") {
    return cryptoObject.randomUUID();
  }
  return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/**
 * `POST /chats/{id}/sync/slots/{slot}/select` (candidate), the candidate delete,
 * `PATCH/DELETE /chats/{id}/turns/{id}` (edit/delete), `POST /chats/{id}`
 * regenerate with `after_turn_id`, `POST /chats/{id}/party/generate`, and
 * `PATCH /chats/{id}` greeting index.
 */
export function createChatHostClient(): ChatHostClient {
  return {
    selectCandidate: (chatId, slotKey, candidateId) =>
      apiJSON(`/chats/${chatId}/sync/slots/${encodeURIComponent(slotKey)}/select`, {
        method: "POST",
        body: { candidate_id: candidateId },
      }),
    deleteCandidate: (chatId, slotKey, candidateId) =>
      apiJSON<{ index: number; total: number }>(
        `/chats/${chatId}/sync/slots/${encodeURIComponent(slotKey)}/candidates/${encodeURIComponent(candidateId)}`,
        { method: "DELETE" },
      ),
    editTurn: (chatId, turnId, text) =>
      apiJSON(`/chats/${chatId}/turns/${turnId}`, { method: "PATCH", body: { text } }),
    deleteTurn: (chatId, turnId) =>
      apiJSON(`/chats/${chatId}/turns/${turnId}`, { method: "DELETE" }),
    regenerate: (chatId, afterTurnId, stages) =>
      apiJSON(`/chats/${chatId}/regenerate`, {
        method: "POST",
        body: stages ? { after_turn_id: afterTurnId, stages } : { after_turn_id: afterTurnId },
      }),
    generateParty: (chatId) =>
      apiJSON(`/chats/${chatId}/party/generate`, {
        method: "POST",
        body: { request_id: newRequestId() },
      }),
    setGreetingIndex: (chatId, index) =>
      apiJSON(`/chats/${chatId}`, { method: "PATCH", body: { greeting_index: index } }),
  };
}

export const defaultChatHostClient: ChatHostClient = createChatHostClient();

/** Success toast payload; the host bridges it to Mantine notifications. */
export interface ChatToast {
  title: string;
  message: string;
}

export interface ChatActionsContext {
  chatId: number;
  client: ChatHostClient;
  overlay: ChatOverlayStore;
  queryClient: QueryClient;
  /** The R1-R6/Edit frontier for this chat. */
  coverage: Coverage;
  /** Server position of one wired row, or null when it is not loaded. */
  positionOf(turnId: number): number | null;
  /** Projected items, so an action can name its turn's rows and ordinals. */
  turns: readonly TurnItem[];
  anchorId: number | null;
  memberNameFor(member: number | null): string | null;
  /** Session greeting swiper; absent when the scenario ships one greeting. */
  greeting?: { index: number; total: number };
  /** Candidate ids per canonical slot key, from the sync snapshot. */
  candidateIds(slotKey: string): readonly string[];
  /** Error/live-refusal notice. */
  notify(message: string): void;
  /** Success toast for a completed destructive action. */
  toast(toast: ChatToast): void;
  /** Cancels the chat's live text job. */
  stop(): void;
}

export interface ChatActions {
  rowActions(row: TailRow): MenuAction[];
  openerActions(item: TurnItem): MenuAction[];
  groupActions(item: TurnItem): MenuAction[];
  onVariant(row: TailRow, delta: -1 | 1): void;
  onGreetingVariant(delta: -1 | 1): void;
  greetingVariants(item: TurnItem): VariantControlProps | null;
  variantGate(row: TailRow): { disabled: boolean; reason?: string };
  generateReplies(item: TurnItem): void;
  canGenerateReplies(item: TurnItem): boolean;
  generateReason(item: TurnItem): string | undefined;
  repairActions(item: TurnItem): MenuAction[];
  stop(): void;
}

/** One resolved entry plus whether the live frontier blocks it. */
interface MenuEntry {
  action: MenuAction;
  blocked?: boolean;
}

function copyAction(text: string): MenuAction {
  return {
    id: "copy",
    label: "Copy",
    run: () => {
      if (typeof navigator === "undefined" || !navigator.clipboard) return;
      void navigator.clipboard.writeText(text).catch(() => {});
    },
  };
}

/**
 * Renders the entries and, when any of them is blocked, appends the one
 * `Stop generation` entry the same menu offers instead.
 */
function buildMenu(ctx: ChatActionsContext, entries: MenuEntry[]): MenuAction[] {
  const blocked = entries.some((entry) => entry.blocked === true);
  const actions = entries.map((entry) =>
    entry.blocked === true
      ? { ...entry.action, disabled: true, disabledReason: LIVE_REASON }
      : entry.action,
  );
  if (blocked) actions.push({ id: "stop", label: "Stop generation", run: () => ctx.stop() });
  return actions;
}

/** What one destructive turn action removes, at and after its target. */
export interface TurnDeletionCount {
  /** Messages in the target's own tail. */
  tail: number;
  /** Party replies in that tail. */
  party: number;
  /** Follow-up replies in that tail. */
  followup: number;
  /** Messages in every later turn, its opener row included. */
  laterMessages: number;
  /** Turns after the target. */
  laterTurns: number;
}

/**
 * The one deletion accounting for R2/R3/R4/R6-turn: the target tail split by
 * stage plus every later turn's opener and tail. The confirm copy and the
 * confirm-time recheck both read it, so the two can never disagree.
 */
export function countTurnDeletion(
  turns: readonly TurnItem[],
  target: TurnItem,
): TurnDeletionCount {
  let party = 0;
  let followup = 0;
  for (const row of target.tail) {
    if (row.stage === "party") party += 1;
    else if (row.stage === "followup") followup += 1;
  }
  let laterMessages = 0;
  let laterTurns = 0;
  for (const turn of turns) {
    if (turn.ordinal <= target.ordinal) continue;
    laterTurns += 1;
    laterMessages += turn.tail.length + (turn.opener ? 1 : 0);
  }
  return { tail: target.tail.length, party, followup, laterMessages, laterTurns };
}

/** The stale-confirm notice: the dialog's counts no longer describe the turn. */
const STALE_CONFIRM =
  "The turn changed while the confirm was open. Nothing was deleted; run the action again.";

/** The bounded turn-delete success toast (design spec 3.10). */
const TURN_DELETED_TOAST: ChatToast = {
  title: "Turn deleted",
  message: "The turn and its replies were removed.",
};

/**
 * The projection as the query cache holds it now: the cached pages plus the
 * live overlay through the one stream projection. Only without a cached window
 * (the mounted host always has one) does the captured `turns` stand in.
 */
function liveTurns(ctx: ChatActionsContext): readonly TurnItem[] {
  const data = ctx.queryClient.getQueryData<InfiniteData<TurnWindowPage>>(
    chatKeys.turns(ctx.chatId),
  );
  if (!data || data.pages.length === 0) return ctx.turns;
  const overlay = ctx.overlay.getState();
  return projectStream(
    buildProjectionInput({ pages: data.pages, overlay, structureRev: overlay.structureRev }),
  ).items;
}

/** The same turn in a fresh projection, matched by its opener row. */
function findTurn(turns: readonly TurnItem[], target: TurnItem): TurnItem | null {
  const openerId = target.opener?.id;
  if (openerId === undefined) return null;
  return turns.find((turn) => turn.opener?.id === openerId) ?? null;
}

/** The accounting subset one confirm's copy names (the stale-count scope). */
type DeletionScope = "replies" | "older" | "turn";

/** The accounting plus the target's identity: the whole stale-count fingerprint. */
function deletionSignature(
  turns: readonly TurnItem[],
  target: TurnItem,
  scope: DeletionScope,
): string {
  const count = countTurnDeletion(turns, target);
  const parts = [target.opener?.id ?? "none"];
  if (scope === "older") {
    // The older copy names the ordinal, the rows, and the later turns it takes.
    parts.push(target.ordinal, count.tail, count.laterMessages, count.laterTurns);
  } else if (scope === "turn") {
    // The bounded turn delete never touches a later turn.
    parts.push(count.tail);
  } else {
    parts.push(count.party, count.followup);
  }
  return parts.join("|");
}

/**
 * New candidate index the server reports after removing one: the slot closes
 * up, and removing the selected entry clamps the selection to the new last.
 */
function expectedCandidateIndex(removed: number, selected: number, total: number): number {
  const nextTotal = Math.max(0, total - 1);
  if (removed < selected) return Math.max(0, selected - 1);
  if (removed === selected) return Math.min(selected, Math.max(0, nextTotal - 1));
  return selected;
}

/** Canonical `meta.slot` key for a tail row, or null when it cannot be named. */
export function slotKeyForRow(
  row: TailRow,
  overlay?: ChatOverlayStore,
): string | null {
  // The overlay's committed stage wins: a continuation row says
  // `meta.slot=main` but its candidates stream and select under `main:continue`.
  const committed = overlay
    ?.getState()
    .stages.find((stage) => stage.committedId > 0 && stage.committedId === row.row.id);
  if (committed) return committed.slotKey;
  const slot = row.row.meta?.slot;
  if (slot && stageFromSlotKey(slot) === row.stage) {
    if (slot === "party") return row.row.member === null ? null : `party:${row.row.member}`;
    return slot;
  }
  if (row.stage === "primary") return "main";
  if (row.stage === "party" && row.row.member !== null) return `party:${row.row.member}`;
  return null;
}

export function createChatActions(ctx: ChatActionsContext): ChatActions {
  const refresh = (): void => invalidateChatQueries(ctx.queryClient, ctx.chatId);

  const refetch = (): Promise<void> => refetchChatQueries(ctx.queryClient, ctx.chatId);

  const refreshSession = (): void => {
    refresh();
    void ctx.queryClient.invalidateQueries({ queryKey: chatKeys.session(ctx.chatId) });
  };

  /**
   * One mutation: a success awaits the response and then awaits the turns+sync
   * refetch (C-16), a 409 is the busy refusal and refetches only, and any other
   * failure surfaces the server message and changes nothing. No optimistic
   * list edit, no local candidate or placeholder patch.
   */
  const perform = (
    op: () => Promise<unknown>,
    onSuccess: () => void | Promise<void> = refetch,
  ): void => {
    void op().then(
      () => onSuccess(),
      (error: unknown) => {
        if (error instanceof ApiError && error.status === 409) {
          ctx.notify(LIVE_REASON);
          refresh();
          return;
        }
        ctx.notify(
          error instanceof ApiError && error.message !== "" ? error.message : "Request failed",
        );
      },
    );
  };

  const inRange = (position: number | null): boolean => {
    if (ctx.coverage.rangeStart === null) return true;
    if (position === null) return true;
    return position >= ctx.coverage.rangeStart;
  };

  /**
   * Opens one destructive turn confirm with the accounting its body names. On
   * confirm that accounting is recomputed from the live projection: a target
   * that lost or gained the rows its copy names refuses the mutation and
   * notifies instead, so a stale count is never submitted and the stream is
   * untouched.
   */
  const confirmDeletion = (
    target: TurnItem,
    scope: DeletionScope,
    dialog: Omit<ConfirmOptions, "onConfirm">,
    run: () => void,
  ): void => {
    const signature = deletionSignature(ctx.turns, target, scope);
    confirm({
      ...dialog,
      onConfirm: () => {
        const turns = liveTurns(ctx);
        const fresh = findTurn(turns, target);
        if (!fresh || deletionSignature(turns, fresh, scope) !== signature) {
          ctx.notify(STALE_CONFIRM);
          return;
        }
        run();
      },
    });
  };

  /** R6/Edit/R1: a live job blocks the turn it is rewriting or later. */
  const structuralBlocked = (position: number | null): boolean =>
    ctx.coverage.live && inRange(position);

  /** R2/R3/R4/R5: a live text job owns the whole reply path. */
  const generationBlocked = (): boolean => ctx.coverage.live;

  const itemFor = (row: TailRow): TurnItem | null =>
    ctx.turns.find(
      (item) =>
        item.opener?.id === row.row.id ||
        item.tail.some((tail) => tail.row.id === row.row.id),
    ) ?? null;

  /** The overlay stage one tail row's candidates stream and select under. */
  const stageFor = (row: TailRow): { slotKey: string; stage: OverlayStage } | null => {
    const slotKey = slotKeyForRow(row, ctx.overlay);
    if (!slotKey) return null;
    const stage = ctx.overlay.getState().stages.find((entry) => entry.slotKey === slotKey);
    return stage ? { slotKey, stage } : null;
  };

  const partyNames = (item: TurnItem): string => {
    const members = new Set<number>();
    for (const row of item.tail) {
      if (row.stage === "party" && row.row.member !== null) members.add(row.row.member);
    }
    if (members.size === 0) return "none";
    return [...members].map((member) => ctx.memberNameFor(member) ?? `#${member}`).join(", ");
  };

  const editEntry = (rowId: number, text: string, position: number | null): MenuEntry => ({
    action: {
      id: "edit",
      label: "Edit",
      run: () => {
        prompt({
          title: "Edit message",
          label: "Message",
          initial: text,
          validate: (value) => (value.trim() === "" ? "Message cannot be empty" : null),
          onSubmit: (value) => perform(() => ctx.client.editTurn(ctx.chatId, rowId, value)),
        });
      },
    },
    blocked: structuralBlocked(position),
  });

  const regenerateEntry = (
    item: TurnItem,
    scope: DeletionScope,
    id: string,
    afterTurnId: number,
    label: string,
    body: string,
    stages?: RegenerateStage[],
  ): MenuEntry => ({
    action: {
      id,
      label,
      run: () => {
        confirmDeletion(
          item,
          scope,
          { title: label, body, confirmLabel: "Regenerate", destructive: true },
          () => perform(() => ctx.client.regenerate(ctx.chatId, afterTurnId, stages)),
        );
      },
    },
    blocked: generationBlocked(),
  });

  /** R2 over one turn's opener: the universe reply plus its party/follow-up. */
  const regenerateReplyEntry = (item: TurnItem): MenuEntry | null => {
    if (!item.opener) return null;
    const { party, followup } = countTurnDeletion(ctx.turns, item);
    return regenerateEntry(
      item,
      "replies",
      "r2",
      item.opener.id,
      "Regenerate reply",
      `Regenerate the universe reply? Deletes 1 universe reply, ${party} party replies and ${followup} follow-up. ${1 + party + followup} messages, not recoverable.`,
    );
  };

  /** R3: the party block of the current turn. */
  const regeneratePartyEntry = (item: TurnItem): MenuEntry => {
    const { party, followup } = countTurnDeletion(ctx.turns, item);
    return {
      action: {
        id: "regenerate-party",
        label: "Regenerate party block",
        run: () => {
          confirmDeletion(
            item,
            "replies",
            {
              title: "Regenerate party block",
              body: `Regenerate the party block? Deletes ${party} party replies and ${followup} follow-up. Members: ${partyNames(item)}.`,
              confirmLabel: "Regenerate",
              destructive: true,
            },
            () => perform(() => ctx.client.generateParty(ctx.chatId)),
          );
        },
      },
      blocked: generationBlocked(),
    };
  };

  /** R4: this turn in place (current) or from Turn k (sealed, F23). */
  const regenerateTurnEntry = (item: TurnItem): MenuEntry | null => {
    if (!item.opener) return null;
    const count = countTurnDeletion(ctx.turns, item);
    if (item.annotation !== null) {
      return regenerateEntry(
        item,
        "replies",
        "r4",
        item.opener.id,
        "Regenerate this turn",
        `Regenerate this turn? Deletes 1 universe reply, ${count.party} party replies and ${count.followup} follow-up (${1 + count.party + count.followup} messages).`,
      );
    }
    return regenerateEntry(
      item,
      "older",
      "r4",
      item.opener.id,
      "Regenerate from this turn",
      `Regenerate from Turn ${item.ordinal}? Deletes ${count.tail + count.laterMessages} messages across ${count.laterTurns} turns, including everything after Turn ${item.ordinal}. Not recoverable.`,
    );
  };

  /** R6 on the opener: the bounded turn delete. */
  const deleteTurnEntry = (item: TurnItem, position: number | null): MenuEntry => ({
    action: {
      id: "r6",
      label: "Delete turn",
      danger: true,
      run: () => {
        const opener = item.opener;
        if (!opener) return;
        const { tail } = countTurnDeletion(ctx.turns, item);
        confirmDeletion(
          item,
          "turn",
          {
            title: "Delete turn",
            body: `Delete this turn? Removes the message and its ${tail} replies.`,
            confirmLabel: "Delete",
            destructive: true,
          },
          () =>
            perform(
              () => ctx.client.deleteTurn(ctx.chatId, opener.id),
              async () => {
                await refetch();
                ctx.toast(TURN_DELETED_TOAST);
              },
            ),
        );
      },
    },
    blocked: structuralBlocked(position),
  });

  /**
   * R6 on a message row: the reply delete plus one `Delete variant N` per
   * non-selected candidate of that row's slot. Flat siblings: the kebab and the
   * pointer menu resolve the identical list without a submenu.
   */
  const deleteEntries = (row: TailRow): MenuEntry[] => {
    const blocked = structuralBlocked(ctx.positionOf(row.row.id));
    const entries: MenuEntry[] = [
      {
        action: {
          id: "r6",
          label: "Delete reply",
          danger: true,
          run: () => {
            confirm({
              title: "Delete reply",
              body: "Delete this reply? Removes 1 message. The turn keeps its ordinal.",
              confirmLabel: "Delete",
              destructive: true,
              onConfirm: () => perform(() => ctx.client.deleteTurn(ctx.chatId, row.row.id)),
            });
          },
        },
        blocked,
      },
    ];
    const resolved = stageFor(row);
    if (!resolved || resolved.stage.candidates.length <= 1) return entries;
    const { slotKey, stage } = resolved;
    const ids = ctx.candidateIds(slotKey);
    const total = stage.candidates.length;
    for (let at = 0; at < total; at += 1) {
      if (at === stage.index) continue;
      const candidateId = ids[at];
      if (!candidateId) continue;
      entries.push({
        action: {
          id: `r6.candidate-${at}`,
          label: `Delete variant ${at + 1}`,
          danger: true,
          run: () => {
            void ctx.client.deleteCandidate(ctx.chatId, slotKey, candidateId).then(
              (result) => {
                const expected = expectedCandidateIndex(at, stage.index, total);
                if (result.index !== expected || result.total !== total - 1) {
                  // The overlay's index/count drifted from the server: drop the
                  // local annotation and let the snapshot refetch rebuild it.
                  ctx.overlay.markGap();
                }
                refresh();
              },
              (error: unknown) => {
                if (error instanceof ApiError && error.status === 409) {
                  ctx.notify(LIVE_REASON);
                  refresh();
                  return;
                }
                ctx.notify(
                  error instanceof ApiError && error.message !== ""
                    ? error.message
                    : "Delete failed",
                );
              },
            );
          },
        },
        blocked,
      });
    }
    return entries;
  };

  const variantGate = (row: TailRow): { disabled: boolean; reason?: string } =>
    structuralBlocked(ctx.positionOf(row.row.id))
      ? { disabled: true, reason: LIVE_REASON }
      : { disabled: false };

  const onVariant = (row: TailRow, delta: -1 | 1): void => {
    if (variantGate(row).disabled) return;
    const resolved = stageFor(row);
    if (!resolved) return;
    const { slotKey, stage } = resolved;
    if (stage.candidates.length <= 1) return;
    const total = stage.candidates.length;
    const next = ((stage.index + delta) % total + total) % total;
    const candidateId = ctx.candidateIds(slotKey)[next];
    // No invented candidate id: a server-added candidate that is not in the
    // snapshot yet simply does not move the control.
    if (!candidateId) return;
    const previous = stage.index;
    ctx.overlay.selectStage(slotKey, next);
    void ctx.client.selectCandidate(ctx.chatId, slotKey, candidateId).catch(() => {
      ctx.overlay.selectStage(slotKey, previous);
      ctx.notify("Variant selection failed");
    });
  };

  const onGreetingVariant = (delta: -1 | 1): void => {
    const greeting = ctx.greeting;
    if (!greeting || greeting.total <= 0) return;
    const next =
      ((greeting.index + delta + greeting.total) % greeting.total + greeting.total) %
      greeting.total;
    perform(() => ctx.client.setGreetingIndex(ctx.chatId, next), refreshSession);
  };

  const greetingVariants = (item: TurnItem): VariantControlProps | null => {
    const greeting = ctx.greeting;
    if (!greeting || item.kind !== "greeting" || greeting.total <= 1) return null;
    const index =
      greeting.index >= 0 && greeting.index < greeting.total ? greeting.index : 0;
    const blocked = structuralBlocked(
      item.opener ? ctx.positionOf(item.opener.id) : null,
    );
    return {
      index,
      total: greeting.total,
      onPrev: () => onGreetingVariant(-1),
      onNext: () => onGreetingVariant(1),
      disabled: blocked,
      disabledReason: blocked ? LIVE_REASON : undefined,
      onStop: ctx.stop,
    };
  };

  const generateReplies = (item: TurnItem): void => {
    const opener = item.opener;
    if (!opener || generationBlocked()) return;
    perform(() => ctx.client.regenerate(ctx.chatId, opener.id));
  };

  const canGenerateReplies = (item: TurnItem): boolean =>
    item.opener !== null && !generationBlocked();

  const generateReason = (item: TurnItem): string | undefined => {
    if (item.opener === null) return "This turn has no message to answer";
    return generationBlocked() ? LIVE_REASON : undefined;
  };

  /**
   * The repair set for the newest turn's notice: R1 (the variant stepper on the
   * primary row), R2 (boundary regenerate), R3 (the party block, current turn
   * only), R4 (the whole turn), and R6 (the bounded delete). Each entry keeps
   * the gate its row/boundary counterpart uses and carries a unique id, so R2
   * and R4 never collide inside one menu.
   */
  const repairActions = (item: TurnItem): MenuAction[] => {
    const opener = item.opener;
    if (!opener) return [];
    const primary = item.tail.find((row) => row.stage === "primary") ?? null;
    const entries: MenuEntry[] = [];
    if (primary) {
      const resolved = stageFor(primary);
      if (resolved && resolved.stage.candidates.length > 1) {
        const blocked = structuralBlocked(ctx.positionOf(primary.row.id));
        entries.push({
          action: {
            id: "r1.prev",
            label: "Previous variant",
            run: () => onVariant(primary, -1),
          },
          blocked,
        });
        entries.push({
          action: {
            id: "r1.next",
            label: "Next variant",
            run: () => onVariant(primary, 1),
          },
          blocked,
        });
      }
    }
    const reply = regenerateReplyEntry(item);
    if (reply) entries.push(reply);
    // R3 re-runs the live turn's party block: a sealed turn has none to redo.
    if (primary && item.annotation !== null) entries.push(regeneratePartyEntry(item));
    const turn = regenerateTurnEntry(item);
    if (turn) entries.push(turn);
    entries.push(deleteTurnEntry(item, ctx.positionOf(opener.id)));
    return buildMenu(ctx, entries);
  };

  const rowActions = (row: TailRow): MenuAction[] => {
    const item = itemFor(row);
    if (!item) return [copyAction(row.row.text)];
    const position = ctx.positionOf(row.row.id);
    const sealedAssistant = row.row.role === "assistant" && !row.provisional && item.annotation === null;
    const entries: MenuEntry[] = [{ action: copyAction(row.row.text) }];

    if (row.stage === "primary") {
      const reply = regenerateReplyEntry(item);
      if (reply) entries.push(reply);
      // R3 is a current-turn entry: it re-runs the block for the live scope.
      if (item.annotation !== null) entries.push(regeneratePartyEntry(item));
      entries.push(...deleteEntries(row));
      if (sealedAssistant) entries.push(editEntry(row.row.id, row.row.text, position));
    } else if (row.stage === "party") {
      entries.push(...deleteEntries(row));
      if (sealedAssistant) entries.push(editEntry(row.row.id, row.row.text, position));
    } else {
      // R2 follow-up anchors on the last party row: the mask keeps universe and
      // party rows, so the request names the row the follow-up follows.
      const lastParty = [...item.tail].reverse().find((tail) => tail.stage === "party");
      if (lastParty) {
        entries.push(
          regenerateEntry(
            item,
            "replies",
            "r2",
            lastParty.row.id,
            "Regenerate follow-up",
            "Regenerate the follow-up? Deletes 1 follow-up. The universe and party replies stay.",
            ["followup"],
          ),
        );
      }
      entries.push(...deleteEntries(row));
      if (sealedAssistant) entries.push(editEntry(row.row.id, row.row.text, position));
    }
    return buildMenu(ctx, entries);
  };

  const openerActions = (item: TurnItem): MenuAction[] => {
    const opener = item.opener;
    if (!opener) return [];
    const position = ctx.positionOf(opener.id);
    const entries: MenuEntry[] = [{ action: copyAction(opener.text) }];
    if (item.annotation === null) {
      entries.push(editEntry(opener.id, opener.text, position));
    }
    if (item.kind === "turn") {
      const reply = regenerateReplyEntry(item);
      if (reply) entries.push(reply);
    }
    entries.push(deleteTurnEntry(item, position));
    return buildMenu(ctx, entries);
  };

  const groupActions = (item: TurnItem): MenuAction[] => {
    const text = item.tail
      .map((row) => row.row.text)
      .filter((value) => value !== "")
      .join("\n\n");
    const entries: MenuEntry[] = [];
    if (text !== "") entries.push({ action: copyAction(text) });
    const turn = regenerateTurnEntry(item);
    if (turn) entries.push(turn);
    return buildMenu(ctx, entries);
  };

  return {
    rowActions,
    openerActions,
    groupActions,
    onVariant,
    onGreetingVariant,
    greetingVariants,
    variantGate,
    generateReplies,
    canGenerateReplies,
    generateReason,
    repairActions,
    stop: () => ctx.stop(),
  };
}
