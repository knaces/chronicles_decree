// Chat lorebook attachments (ui-collections-guided.md 6.5, 8.1). The chat's
// `lorebook_refs` is one full-array `PATCH /chats/{id}` command -- never a
// draft. Chips render optimistically from the pending array and revert to the
// last server state when the patch fails, so a failure restores the strip.
//
// The chat context is whatever `HostContext.chatId` carries: a library route
// opened without a chat has none, and the strip is absent (not disabled).

import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import { ActionIcon, Badge, Button, Group, Text } from "@mantine/core";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { IconPaperclip, IconX } from "@tabler/icons-react";
import { apiJSON } from "../../../api/http";
import type { LorebookBook } from "../../../api/entities";
import { bookLabel } from "./rows";

/** The chat fields the attachment strip owns; everything else is ignored. */
export interface ChatLorebookInfo {
  lorebook_refs?: string[];
}

/** The host's chat id as a number; anything unparseable is no chat context. */
export function chatIdOf(value: string | null): number | null {
  if (value === null) return null;
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

/** The attached canonical book names, de-duplicated. */
export function attachmentRefs(info: ChatLorebookInfo | undefined): string[] {
  const raw = info?.lorebook_refs;
  if (!Array.isArray(raw)) return [];
  return [...new Set(raw.filter((value): value is string => typeof value === "string"))];
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "The attachment change failed.";
}

export interface ChatLorebookAttachments {
  refs: string[];
  busy: boolean;
  error: string | null;
  /** One full-array replace; a failure keeps the previous chips. */
  setRefs(next: readonly string[]): Promise<void>;
}

/** The chat's attachments: query, optimistic replace, and revert on failure. */
export function useChatLorebookAttachments(chatId: number | null): ChatLorebookAttachments {
  const queryClient = useQueryClient();
  const key = ["lorebook", "chat-refs", chatId] as const;
  const query = useQuery({
    queryKey: key,
    enabled: chatId !== null,
    queryFn: async () => apiJSON<ChatLorebookInfo>(`/chats/${chatId}`),
  });
  const [pending, setPending] = useState<string[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPending(null);
    setError(null);
  }, [chatId]);

  // Memoized so a re-render of the surface does not churn the view's rows.
  const refs = useMemo(
    () => pending ?? attachmentRefs(query.data),
    [pending, query.data],
  );

  const setRefs = async (next: readonly string[]): Promise<void> => {
    if (chatId === null || busy) return;
    setBusy(true);
    setError(null);
    setPending([...next]);
    try {
      const info = await apiJSON<ChatLorebookInfo>(`/chats/${chatId}`, {
        method: "PATCH",
        body: { lorebook_refs: [...next] },
      });
      queryClient.setQueryData(key, {
        lorebook_refs: attachmentRefs(info).length > 0 ? attachmentRefs(info) : [...next],
      });
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setPending(null);
      setBusy(false);
    }
  };

  return { refs, busy, error, setRefs };
}

/** The attachment strip's refs, options, and one-shot commands. */
export interface LorebookAttachmentsProps {
  refs: readonly string[];
  /** Attachable books: the user books this chat does not reference yet. */
  options: readonly LorebookBook[];
  busy: boolean;
  error: string | null;
  onAttach(name: string): void;
  onDetach(name: string): void;
}

/**
 * The books-pane attachment strip: one attach control per unattached user book,
 * one chip per attached book with a detach control, and the inline failure line.
 * One full-array PATCH per action; the chips restore on failure.
 */
export function LorebookAttachments({
  refs,
  options,
  busy,
  error,
  onAttach,
  onDetach,
}: LorebookAttachmentsProps): ReactElement {
  const attachable = options.filter((book) => !refs.includes(book.name));

  return (
    <div
      data-ui-lorebook-attachments
      style={{
        display: "flex",
        flexDirection: "column",
        gap: 4,
        padding: "4px var(--ui-space-2)",
        borderBottom: "1px solid var(--ui-border)",
      }}
    >
      {attachable.length === 0 ? (
        <Text size="xs" c="dimmed" data-ui-lorebook-attach-empty>
          {refs.length === 0 ? "No user books yet." : "All user books are attached."}
        </Text>
      ) : (
        <Group gap={4} wrap="wrap" data-ui-lorebook-attach-options>
          {attachable.map((book) => (
            <Button
              key={book.name}
              size="compact-xs"
              variant="subtle"
              leftSection={<IconPaperclip size={12} aria-hidden />}
              disabled={busy}
              onClick={() => onAttach(book.name)}
              data-ui-lorebook-attach={book.name}
            >
              {bookLabel(book)}
            </Button>
          ))}
        </Group>
      )}
      {refs.length === 0 ? (
        <Text size="xs" c="dimmed" data-ui-lorebook-attachments-empty>
          No user books attached.
        </Text>
      ) : (
        <Group gap={4} wrap="wrap" data-ui-lorebook-attachment-list>
          {refs.map((name) => (
            <Badge
              key={name}
              size="sm"
              variant="light"
              data-ui-lorebook-attachment={name}
              rightSection={
                <ActionIcon
                  size={14}
                  variant="transparent"
                  aria-label={`Detach ${name}`}
                  disabled={busy}
                  onClick={() => onDetach(name)}
                  data-ui-lorebook-detach={name}
                >
                  <IconX size={10} aria-hidden />
                </ActionIcon>
              }
            >
              {name}
            </Badge>
          ))}
        </Group>
      )}
      {error === null ? null : (
        <Text size="xs" c="red" role="alert" data-ui-lorebook-attachments-error>
          {error}
        </Text>
      )}
    </div>
  );
}
