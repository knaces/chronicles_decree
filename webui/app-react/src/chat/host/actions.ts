// Chat menu actions for the stream host (ui-chat-stream.md 8, 9 Phase B1).
// One `MenuAction[]` vocabulary per surface (ui-foundation.md F-10): the turn
// opener, the tail group, and every message row resolve their entries here and
// both the kebab and the pointer context menu render that same array.
//
// B1 scope: copy, edit (sealed rows only: boundary + assistant), delete
// (non-boundary rows) and the swipe prev/next. Regenerate entries (R2-R5) are
// B2 and are never faked. A row covered by an active generation hides edit and
// delete; when the generation is undeterminable the entries stay available.

import type { QueryClient } from "@tanstack/react-query";
import { apiJSON } from "../../api/http";
import { invalidateChatTurns } from "../data/use-chat-sync";
import type { ChatOverlayStore } from "../state/chat-overlay";
import type { MenuAction } from "../../shell/menu";
import { confirm, prompt } from "../../shell/dialogs";
import type { TailRow, TurnItem } from "../stream/types";
import { stageFromSlotKey } from "../stream-model";

/** Narrow HTTP seam for the four B1 mutations; tests inject a fake server. */
export interface ChatHostClient {
  selectCandidate(chatId: number, slotKey: string, candidateId: string): Promise<unknown>;
  editTurn(chatId: number, turnId: number, text: string): Promise<unknown>;
  deleteTurn(chatId: number, turnId: number): Promise<unknown>;
}

/** `POST /chats/{id}/sync/slots/{slot}/select`, `PATCH/DELETE /chats/{id}/turns/{id}`. */
export function createChatHostClient(): ChatHostClient {
  return {
    selectCandidate: (chatId, slotKey, candidateId) =>
      apiJSON(`/chats/${chatId}/sync/slots/${encodeURIComponent(slotKey)}/select`, {
        method: "POST",
        body: { candidate_id: candidateId },
      }),
    editTurn: (chatId, turnId, text) =>
      apiJSON(`/chats/${chatId}/turns/${turnId}`, { method: "PATCH", body: { text } }),
    deleteTurn: (chatId, turnId) =>
      apiJSON(`/chats/${chatId}/turns/${turnId}`, { method: "DELETE" }),
  };
}

export const defaultChatHostClient: ChatHostClient = createChatHostClient();

export interface ChatActionsContext {
  chatId: number;
  client: ChatHostClient;
  overlay: ChatOverlayStore;
  queryClient: QueryClient;
  /** Row ids of sealed turns; edit is only offered there. */
  sealedRowIds: ReadonlySet<number>;
  /** Row ids covered by an active generation; edit/delete are hidden. */
  coveredRowIds: ReadonlySet<number>;
  /** Candidate ids per canonical slot key, from the sync snapshot. */
  candidateIds(slotKey: string): readonly string[];
  notify(message: string): void;
}

export interface ChatActions {
  rowActions(row: TailRow): MenuAction[];
  openerActions(item: TurnItem): MenuAction[];
  groupActions(item: TurnItem): MenuAction[];
  onVariant(row: TailRow, delta: -1 | 1): void;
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

function editAction(ctx: ChatActionsContext, rowId: number, text: string): MenuAction {
  return {
    id: "edit",
    label: "Edit",
    run: () => {
      prompt({
        title: "Edit message",
        label: "Message",
        initial: text,
        validate: (value) => (value.trim() === "" ? "Message cannot be empty" : null),
        onSubmit: (value) => {
          void ctx.client
            .editTurn(ctx.chatId, rowId, value)
            .then(() => {
              invalidateChatTurns(ctx.queryClient, ctx.chatId);
            })
            .catch(() => {
              ctx.notify("Edit failed");
            });
        },
      });
    },
  };
}

function deleteAction(ctx: ChatActionsContext, rowId: number): MenuAction {
  return {
    id: "delete",
    label: "Delete",
    danger: true,
    run: () => {
      confirm({
        title: "Delete message",
        body: "This deletes the message and it is removed from the conversation.",
        confirmLabel: "Delete",
        destructive: true,
        onConfirm: () => {
          void ctx.client
            .deleteTurn(ctx.chatId, rowId)
            .then(() => {
              invalidateChatTurns(ctx.queryClient, ctx.chatId);
            })
            .catch(() => {
              ctx.notify("Delete failed");
            });
        },
      });
    },
  };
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
  const onVariant = (row: TailRow, delta: -1 | 1): void => {
    const slotKey = slotKeyForRow(row, ctx.overlay);
    if (!slotKey) return;
    const stage = ctx.overlay.getState().stages.find((entry) => entry.slotKey === slotKey);
    if (!stage || stage.candidates.length <= 1) return;
    const total = stage.candidates.length;
    const next = ((stage.index + delta) % total + total) % total;
    const candidateId = ctx.candidateIds(slotKey)[next];
    // No invented candidate id: a server-added candidate that is not in the
    // snapshot yet simply does not move the control.
    if (!candidateId) return;
    const previous = stage.index;
    ctx.overlay.selectStage(slotKey, next);
    void ctx.client
      .selectCandidate(ctx.chatId, slotKey, candidateId)
      .catch(() => {
        ctx.overlay.selectStage(slotKey, previous);
        ctx.notify("Variant selection failed");
      });
  };

  const rowActions = (row: TailRow): MenuAction[] => {
    const id = row.row.id;
    const actions: MenuAction[] = [copyAction(row.row.text)];
    if (
      row.row.role === "assistant" &&
      !row.provisional &&
      ctx.sealedRowIds.has(id) &&
      !ctx.coveredRowIds.has(id)
    ) {
      actions.push(editAction(ctx, id, row.row.text));
    }
    if (!ctx.coveredRowIds.has(id)) {
      actions.push(deleteAction(ctx, id));
    }
    return actions;
  };

  const openerActions = (item: TurnItem): MenuAction[] => {
    // The greeting's swipe (R1 over `chat_info.greetings`) is M-19/B2.
    if (!item.opener || item.kind !== "turn") return [];
    const actions: MenuAction[] = [copyAction(item.opener.text)];
    // Boundary delete is the S3 bounded delete (B2).
    if (item.annotation === null) actions.push(editAction(ctx, item.opener.id, item.opener.text));
    return actions;
  };

  const groupActions = (item: TurnItem): MenuAction[] => {
    const text = item.tail
      .map((row) => row.row.text)
      .filter((value) => value !== "")
      .join("\n\n");
    if (text === "") return [];
    return [copyAction(text)];
  };

  return { rowActions, openerActions, groupActions, onVariant };
}
