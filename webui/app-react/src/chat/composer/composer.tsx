// Composer (ui-composer-jobs.md C-1..C-11, C-17, section 7).
// One composer that never loses input: the draft is the zustand store, reply
// state is `useReplyJob` and nothing else, and every commit goes through one
// `commitDecision`. It owns the key handler, the button, the mode reset, the
// inline alert (error + request id + recovery chip), and the `data-ui-*` hooks.
// The C-7 `composer.confirm_cancel` read/patch also lives here so both rows stay
// presentational and need no Query client of their own.
//
// Load-bearing rules:
// - Enter never stops: an empty draft inserts a newline, never a cancel.
// - A disabled commit inserts a newline instead of swallowing Enter.
// - Stop & Send is a distinct treatment and follows `confirm_cancel`.
// - Offline disables Send (and Stop & Send) with a one-line reason; the draft
//   stays and `data-ui-state` keeps its C-17 enum (no `offline` value).
// - The draft clears only in the send controller, only on a 2xx accept, and
//   only while the entry still holds the sent text.
// - No `ChatTurn`, id, or position is authored here (F19).

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, ReactElement } from "react";
import { ActionIcon, Alert, Button, Code, CopyButton, Group, Tooltip } from "@mantine/core";
import { useElementSize } from "@mantine/hooks";
import {
  IconAlertTriangle,
  IconCheck,
  IconCopy,
  IconInfoCircle,
  IconPlayerStop,
  IconSend,
} from "@tabler/icons-react";
import { useQueryClient } from "@tanstack/react-query";
import { ApiError } from "../../api/http";
import { confirm } from "../../shell/dialogs";
import { registerBindings } from "../../shell/key-scope";
import { useChatSession } from "../data/use-chat-queries";
import { invalidateChatQueries } from "../data/use-chat-sync";
import { cancelReply, useReplyJob } from "../state/reply-job";
import type { ReplyPhase } from "../state/reply-job";
import { ComposerRow1 } from "./composer-row-1";
import { ComposerRow2 } from "./composer-row-2";
import { commandRequest, parseCommand } from "./command-dispatch";
import type { ParsedCommand } from "./command-dispatch";
import { composerBindings } from "./composer-bindings";
import { buildSlashItems, findSlashToken, insertSuggestion, slashOptionId, SlashMenu } from "./slash-menu";
import type { SlashCommand, SlashItem, SlashToken } from "./slash-menu";
import { sendController } from "./send-controller";
import type { CommitResult, SendMode } from "./send-controller";
import { stopAndSend } from "./stop-and-send";
import { TokenMeter } from "./token-meter";
import { useDockOffset } from "./use-dock-offset";
import { useDraftStore } from "./draft-store";
import { useTransportUp } from "./use-transport-health";
import {
  useConnections,
  useConfirmCancel,
  useConfirmCancelWriter,
  useQuickReplies,
  useSendImmediately,
} from "./use-composer-data";
import type { QuickReplyOption } from "./use-composer-data";
import type { ComposerMode } from "./mode-menu";

export type CommitDecision = "send" | "stop-and-send" | "none";

export interface CommitInputs {
  text: string;
  phase: ReplyPhase;
  mode: ComposerMode;
  /** `SendAttempt.dispatch === "dispatching"` or the local pre-flight guard. */
  dispatching: boolean;
  connectionId: number | null;
  command: ParsedCommand | null;
  /** Transport down (5.9.1): no commit, no request, the draft stays. */
  offline?: boolean;
}

const DISPATCHABLE_COMMANDS = new Set(["image", "img", "party", "db"]);

/**
 * The one decision (C-3/C-10). `none` never swallows Enter (the textarea
 * inserts a newline). Enter never stops: only a text-bearing
 * `stop-and-send` may cancel, and that path confirms.
 */
export function commitDecision(input: CommitInputs): CommitDecision {
  if (input.dispatching) return "none";
  if (input.offline) return "none";
  if (input.text.trim() === "") return "none";
  if (input.connectionId === null) return "none";
  if (input.command && !DISPATCHABLE_COMMANDS.has(input.command.name)) return "none";
  if (input.phase === "queued") return "none";
  if (input.phase === "running") return "stop-and-send";
  return "send";
}

export interface ChatComposerProps {
  chatId: number;
  onOpenStarred?: () => void;
  onNotice?: (message: string) => void;
}

interface ComposerAlertState {
  kind: "error" | "notice" | "recovery";
  message: string;
  requestId?: string;
  recoveryText?: string;
}

const IS_COARSE_QUERY = "(pointer: coarse)";
const SLASH_BLUR_DELAY_MS = 100;
const SLASH_LIST_ID = "composer-slash-menu";

/** Coarse pointer means Enter must be a newline (spec 2.6/4.2). */
function isCoarsePointer(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  return window.matchMedia(IS_COARSE_QUERY).matches === true;
}

function reasonLabel(reason: string): string {
  switch (reason) {
    case "empty":
      return "Type a message first.";
    case "no-connection":
      return "Choose a connection before sending.";
    case "offline":
      return "Reconnecting to the server...";
    case "busy":
      return "Generation in progress. Your text is saved.";
    default:
      return "The message could not be sent.";
  }
}

const TOOLTIP_TARGET: CSSProperties = { display: "inline-flex" };

const ROOT_STYLE: CSSProperties = {
  position: "relative",
  display: "flex",
  flexDirection: "column",
  gap: "var(--ui-space-1)",
  minWidth: 0,
  padding: "var(--ui-space-2) var(--ui-space-3)",
  borderTop: "1px solid var(--ui-border)",
  background: "var(--ui-panel-raised)",
  zIndex: "var(--ui-chrome-z)",
  fontFamily: "var(--ui-font)",
};

const SEND_ROW_STYLE: CSSProperties = {
  display: "inline-flex",
  alignItems: "center",
  gap: "var(--ui-space-1)",
};

function useDraftHydrated(): boolean {
  const [hydrated, setHydrated] = useState(() => useDraftStore.persist.hasHydrated());
  useEffect(() => {
    if (hydrated) return undefined;
    return useDraftStore.persist.onFinishHydration(() => setHydrated(true));
  }, [hydrated]);
  return hydrated;
}

interface SendControlProps {
  phase: ReplyPhase;
  hasText: boolean;
  dispatching: boolean;
  disabledReason: string | null;
  onCommit(): void;
  onStop(): void;
}

function SendControl({
  phase,
  hasText,
  dispatching,
  disabledReason,
  onCommit,
  onStop,
}: SendControlProps): ReactElement {
  if (phase === "running") {
    const stopAndSend = hasText;
    const blocked = stopAndSend ? disabledReason : null;
    return (
      <Group gap="xs" wrap="nowrap" style={SEND_ROW_STYLE}>
        <Tooltip
          label={
            blocked ??
            (stopAndSend ? "Stop the current reply, then send your message" : "Stop generation")
          }
          withArrow
        >
          <span style={TOOLTIP_TARGET}>
            <Button
              data-composer-send
              data-composer-send-reason={blocked ?? undefined}
              variant="outline"
              color="red"
              disabled={blocked !== null}
              leftSection={<IconPlayerStop size={16} stroke={1.5} />}
              onClick={stopAndSend ? onCommit : onStop}
            >
              {stopAndSend ? "Stop & Send" : "Stop"}
            </Button>
          </span>
        </Tooltip>
      </Group>
    );
  }
  return (
    <Group gap="xs" wrap="nowrap" style={SEND_ROW_STYLE}>
      <Tooltip label={dispatching ? "Sending..." : (disabledReason ?? "Send")} withArrow>
        <span style={TOOLTIP_TARGET}>
          <Button
            data-composer-send
            data-composer-send-reason={disabledReason ?? undefined}
            variant="filled"
            disabled={dispatching || disabledReason !== null}
            leftSection={<IconSend size={16} stroke={1.5} />}
            onClick={onCommit}
          >
            {dispatching ? "Sending" : "Send"}
          </Button>
        </span>
      </Tooltip>
      {phase === "queued" ? (
        <Tooltip label="Stop generation" withArrow>
          <span style={TOOLTIP_TARGET}>
            <ActionIcon
              data-composer-stop
              aria-label="Stop generation"
              variant="subtle"
              color="red"
              onClick={onStop}
            >
              <IconPlayerStop size={16} stroke={1.5} />
            </ActionIcon>
          </span>
        </Tooltip>
      ) : null}
    </Group>
  );
}

function ComposerAlertView({
  alert,
  onInsert,
  onReplace,
  onDismiss,
}: {
  alert: ComposerAlertState;
  onInsert(): void;
  onReplace(): void;
  onDismiss(): void;
}): ReactElement {
  const color = alert.kind === "error" ? "red" : alert.kind === "recovery" ? "yellow" : "blue";
  const icon =
    alert.kind === "error" ? <IconAlertTriangle size={16} /> : <IconInfoCircle size={16} />;
  return (
    <Alert
      color={color}
      variant="light"
      icon={icon}
      data-ui-surface="composer-alert"
      data-alert-kind={alert.kind}
      withCloseButton
      onClose={onDismiss}
    >
      <Group gap="xs" wrap="wrap" align="center">
        <span>{alert.message}</span>
        {alert.requestId ? (
          <Group gap={4} wrap="nowrap">
            <Code data-ui-request-id>{alert.requestId}</Code>
            <CopyButton value={alert.requestId}>
              {({ copied, copy }) => (
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color={color}
                  aria-label="Copy request id"
                  leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                  onClick={copy}
                >
                  {copied ? "Copied" : "Copy"}
                </Button>
              )}
            </CopyButton>
          </Group>
        ) : null}
        {alert.kind === "recovery" ? (
          <Group gap="xs" wrap="nowrap">
            <Button size="compact-xs" variant="light" onClick={onInsert} data-recovery-insert>
              Insert
            </Button>
            <Button size="compact-xs" variant="light" onClick={onReplace} data-recovery-replace>
              Replace
            </Button>
          </Group>
        ) : null}
      </Group>
    </Alert>
  );
}

export function ChatComposer({ chatId, onOpenStarred, onNotice }: ChatComposerProps): ReactElement {
  const text = useDraftStore((state) => state.byChat[String(chatId)]?.text ?? "");
  const queryClient = useQueryClient();
  const replyJob = useReplyJob(chatId);
  const session = useChatSession(chatId);
  const connectionsQuery = useConnections();
  const quickRepliesQuery = useQuickReplies();
  const confirmCancel = useConfirmCancel();
  const setConfirmCancel = useConfirmCancelWriter();
  const sendImmediately = useSendImmediately();
  const connections = useMemo(() => connectionsQuery.data ?? [], [connectionsQuery.data]);
  const quickReplies = useMemo(() => quickRepliesQuery.data ?? [], [quickRepliesQuery.data]);
  const hydrated = useDraftHydrated();
  const transportUp = useTransportUp(chatId);

  const [mode, setMode] = useState<ComposerMode>("chat");
  const [dispatching, setDispatching] = useState(false);
  const [alertState, setAlertState] = useState<ComposerAlertState | null>(null);
  const [slash, setSlash] = useState<SlashToken | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const dispatchingRef = useRef(false);
  const caretRef = useRef<number | null>(null);
  const blurTimer = useRef<number | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const rootRef = useRef<HTMLDivElement>(null);
  const { ref: sizeRef, width } = useElementSize<HTMLDivElement>();
  const attachRoot = useCallback(
    (element: HTMLDivElement | null) => {
      rootRef.current = element;
      sizeRef(element);
    },
    [sizeRef],
  );
  useDockOffset(rootRef);

  const connectionId = useMemo(() => {
    const raw = session.data?.connection_id;
    return typeof raw === "number" && Number.isFinite(raw) && raw > 0 ? raw : null;
  }, [session.data]);
  const connectable = connections.some((option) => option.id === connectionId);

  const command = useMemo(() => parseCommand(text), [text]);
  const commandBlocked = command !== null && commandRequest(chatId, command) === null;
  const items = useMemo(
    () => (slash ? buildSlashItems(slash.query, quickReplies) : []),
    [slash, quickReplies],
  );
  const decision = commitDecision({
    text,
    phase: replyJob.phase,
    mode,
    dispatching: dispatching || dispatchingRef.current,
    connectionId: connectable ? connectionId : null,
    command,
    offline: !transportUp,
  });

  const compact = width > 0 && width < 640;
  const iconOnly = width > 0 && width < 400;

  const setDraft = useCallback(
    (next: string) => {
      useDraftStore.getState().setText(chatId, next);
    },
    [chatId],
  );

  const insertAtCaret = useCallback(
    (insert: string) => {
      const element = textareaRef.current;
      const start = element?.selectionStart ?? text.length;
      const end = element?.selectionEnd ?? start;
      const next = `${text.slice(0, start)}${insert}${text.slice(end)}`;
      caretRef.current = start + insert.length;
      setDraft(next);
    },
    [text, setDraft],
  );

  useLayoutEffect(() => {
    const caret = caretRef.current;
    if (caret === null) return;
    caretRef.current = null;
    const element = textareaRef.current;
    if (!element) return;
    element.focus();
    element.setSelectionRange(caret, caret);
  }, [text]);

  // Chat switch: swap to that chat's entry and reset the one-shot mode (C-6).
  useEffect(() => {
    useDraftStore.getState().setActive(chatId);
    setMode("chat");
    setAlertState(null);
    setSlash(null);
    setActiveIndex(0);
  }, [chatId]);

  useEffect(
    () => () => {
      if (blurTimer.current !== null && typeof window !== "undefined") {
        window.clearTimeout(blurTimer.current);
      }
    },
    [],
  );

  // Settle observations: a pre-seal failure/cancel restores the text when the
  // entry was empty; a draft typed in the meantime becomes Insert/Replace.
  useEffect(() => {
    return sendController.onSettle((result) => {
      if (result.chatId !== chatId) return;
      if (result.recovery?.text !== undefined) {
        setAlertState({
          kind: "recovery",
          message: result.notice ?? "Text available",
          requestId: result.requestId,
          recoveryText: result.recovery.text,
        });
        return;
      }
      if (result.outcome === "cancelled-pre-seal" || result.outcome === "error-pre-seal") {
        const message =
          result.outcome === "cancelled-pre-seal"
            ? "Stopped before the message was saved; text restored."
            : "The send failed before the message was saved; text restored.";
        onNotice?.(message);
        setAlertState({ kind: "notice", message });
      }
    });
  }, [chatId, onNotice]);

  const sendOnce = useCallback(
    async (overrideText?: string): Promise<CommitResult> => {
      const draft = overrideText ?? text;
      if (dispatchingRef.current) {
        return { ok: false, reason: "dispatching", dispatch: "dispatching" };
      }
      dispatchingRef.current = true;
      setDispatching(true);
      const nextCommand = parseCommand(draft);
      const nextMode: SendMode = nextCommand ? "command" : mode === "image" ? "image" : "chat";
      try {
        return await sendController.commit({
          chatId,
          text: draft,
          connectionId,
          mode: nextMode,
          transportUp,
        });
      } finally {
        dispatchingRef.current = false;
        setDispatching(false);
      }
    },
    [chatId, text, connectionId, mode, transportUp],
  );

  const handleResult = useCallback(
    (result: CommitResult): void => {
      if (!result.ok && result.reason === "dispatching") return;
      if (result.ok) {
        setAlertState(null);
        if (mode === "image") setMode("chat");
        return;
      }
      if (result.reason === "empty") return;
      // Offline is already announced by the disabled Send reason (5.9.1); a
      // second alert would duplicate it.
      if (result.reason === "offline") return;
      const message = result.error ?? reasonLabel(result.reason);
      const notice = message.includes("not available yet") || message.startsWith("Write a prompt");
      const next: ComposerAlertState = { kind: notice ? "notice" : "error", message };
      if (result.requestId !== undefined) next.requestId = result.requestId;
      setAlertState(next);
      textareaRef.current?.focus();
    },
    [mode],
  );

  const runSend = useCallback(
    (overrideText?: string): void => {
      void sendOnce(overrideText).then(handleResult);
    },
    [sendOnce, handleResult],
  );

  const requestStop = useCallback((): void => {
    const run = (): void => {
      // Fire-and-forget after the cancel resolves, matching the host stop
      // path: the committed prefix arrives through the refetched turn pages.
      void cancelReply(chatId).then(
        () => {
          invalidateChatQueries(queryClient, chatId);
        },
        (error: unknown) => {
          // 404 means the job already moved on: the snapshot is the authority.
          if (error instanceof ApiError && error.status === 404) return;
          onNotice?.("Stop failed");
        },
      );
    };
    if (!confirmCancel) {
      run();
      return;
    }
    confirm({
      title: "Stop generation?",
      body: "The current reply stops where it is and is kept as written.",
      confirmLabel: "Stop",
      cancelLabel: "Keep writing",
      destructive: true,
      onConfirm: run,
    });
  }, [chatId, confirmCancel, queryClient, onNotice]);

  const stopThenSend = useCallback(
    (overrideText?: string): void => {
      const dispatch = async (): Promise<CommitResult> => {
        const result = await sendOnce(overrideText);
        // `busy` is surfaced as "still stopping" below, not as a generic error.
        if (result.ok || result.reason !== "busy") handleResult(result);
        return result;
      };
      void stopAndSend(chatId, {
        dispatch,
        afterCancel: (id) => invalidateChatQueries(queryClient, id),
      }).then((result) => {
        if (result.ok) return;
        if (result.reason === "still-stopping") {
          setAlertState({
            kind: "error",
            message: "The current reply is still stopping. Your text is saved.",
          });
          return;
        }
        setAlertState({
          kind: "error",
          message: result.error ?? "The message could not be sent.",
        });
        textareaRef.current?.focus();
      });
    },
    [chatId, queryClient, sendOnce, handleResult],
  );

  const commitWithText = useCallback(
    (nextText: string): void => {
      const nextCommand = parseCommand(nextText);
      const action = commitDecision({
        text: nextText,
        phase: replyJob.phase,
        mode,
        dispatching: dispatching || dispatchingRef.current,
        connectionId: connectable ? connectionId : null,
        command: nextCommand,
        offline: !transportUp,
      });
      if (action === "none") {
        if (nextCommand && commandRequest(chatId, nextCommand) === null) {
          setAlertState({
            kind: "notice",
            message: `${nextCommand.token} is not available yet.`,
          });
        }
        return;
      }
      if (action === "stop-and-send") {
        if (!confirmCancel) {
          stopThenSend(nextText);
          return;
        }
        confirm({
          title: "Stop and send?",
          body: "The current reply stops where it is and is kept as written. Your new message starts a new turn.",
          confirmLabel: "Stop and send",
          cancelLabel: "Cancel",
          destructive: true,
          onConfirm: () => stopThenSend(nextText),
        });
        return;
      }
      runSend(nextText);
    },
    [
      replyJob.phase,
      mode,
      dispatching,
      connectionId,
      connectable,
      chatId,
      confirmCancel,
      stopThenSend,
      runSend,
      transportUp,
    ],
  );

  const commit = useCallback((): void => {
    commitWithText(text);
  }, [commitWithText, text]);

  // C-3/P2-14: Ctrl/Cmd+Enter joins the one document registry here, because the
  // commit it runs lives here. The textarea keeps its own Enter/Ctrl+Enter
  // handling and cancels the default first, so the document binding only fires
  // when the composer is not focused and never double-sends.
  useEffect(() => registerBindings(composerBindings(commit)), [commit]);

  const pickSlashItem = useCallback(
    (item: SlashItem): void => {
      if (!slash) return;
      const result = insertSuggestion(text, slash, item.insert);
      caretRef.current = result.caret;
      setDraft(result.text);
      setSlash(null);
      setActiveIndex(0);
    },
    [slash, text, setDraft],
  );

  const handleChange = useCallback(
    (value: string, caret: number): void => {
      setDraft(value);
      setSlash(findSlashToken(value, caret));
      setActiveIndex(0);
    },
    [setDraft],
  );

  const handleSelect = useCallback(
    (range: { start: number; end: number }): void => {
      if (range.start !== range.end) return;
      setSlash(findSlashToken(text, range.start));
    },
    [text],
  );

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>): void => {
    const native = event.nativeEvent;
    // IME guard first: the candidate window must never move or send.
    if (native.isComposing || native.keyCode === 229) return;
    if (event.repeat) return;

    if (slash) {
      if (event.key === "ArrowDown") {
        if (items.length === 0) return;
        event.preventDefault();
        setActiveIndex((index) => (index + 1) % items.length);
        return;
      }
      if (event.key === "ArrowUp") {
        if (items.length === 0) return;
        event.preventDefault();
        setActiveIndex((index) => (index - 1 + items.length) % items.length);
        return;
      }
      if (event.key === "Enter" || event.key === "Tab") {
        if (items.length === 0) return;
        event.preventDefault();
        const item = items[Math.min(activeIndex, items.length - 1)];
        if (item) pickSlashItem(item);
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        setSlash(null);
        return;
      }
    }

    if (event.key === "Escape") {
      setSlash(null);
      event.currentTarget.blur();
      return;
    }
    if (event.key !== "Enter") return;
    if (event.ctrlKey || event.metaKey) {
      event.preventDefault();
      commit();
      return;
    }
    if (event.shiftKey) return;
    if (isCoarsePointer()) return;
    if (decision === "none") return;
    event.preventDefault();
    commit();
  };

  const insertQuickReply = useCallback(
    (reply: QuickReplyOption): void => {
      insertAtCaret(reply.text);
    },
    [insertAtCaret],
  );

  const sendQuickReply = useCallback(
    (reply: QuickReplyOption): void => {
      if (dispatching || dispatchingRef.current) return;
      const element = textareaRef.current;
      const start = element?.selectionStart ?? text.length;
      const end = element?.selectionEnd ?? start;
      const next = `${text.slice(0, start)}${reply.text}${text.slice(end)}`;
      caretRef.current = start + reply.text.length;
      setDraft(next);
      commitWithText(next);
    },
    [text, dispatching, setDraft, commitWithText],
  );

  const insertCommand = useCallback(
    (insert: SlashCommand): void => {
      insertAtCaret(insert.insert);
    },
    [insertAtCaret],
  );

  const onConnectionError = useCallback(
    (message: string): void => {
      setAlertState({ kind: "error", message });
      onNotice?.(message);
    },
    [onNotice],
  );

  const uiState = dispatching ? "dispatching" : replyJob.phase;
  const ready = hydrated && session.isFetched;
  const hasText = text.trim() !== "";
  const disabledReason = dispatching
    ? "Sending..."
    : !transportUp
      ? reasonLabel("offline")
      : !hasText
        ? "Type a message"
        : connectionId === null || !connectable
          ? "Choose a connection"
          : commandBlocked
            ? `${command?.token ?? "This command"} is not available yet`
            : null;

  return (
    <div
      ref={attachRoot}
      data-ui-surface="composer"
      data-ui-state={uiState}
      data-ui-ready={ready ? "surface" : undefined}
      data-composer-mode={mode}
      role="form"
      aria-label="Composer"
      style={ROOT_STYLE}
    >
      {alertState ? (
        <ComposerAlertView
          alert={alertState}
          onInsert={() => {
            if (alertState.recoveryText !== undefined) insertAtCaret(alertState.recoveryText);
            setAlertState(null);
          }}
          onReplace={() => {
            if (alertState.recoveryText !== undefined) setDraft(alertState.recoveryText);
            setAlertState(null);
          }}
          onDismiss={() => setAlertState(null)}
        />
      ) : null}
      <ComposerRow1
        meter={
          <TokenMeter text={text} connectionId={connectionId} compact={compact} iconOnly={iconOnly} />
        }
        send={
          <SendControl
            phase={replyJob.phase}
            hasText={hasText}
            dispatching={dispatching}
            disabledReason={disabledReason}
            onCommit={commit}
            onStop={requestStop}
          />
        }
        textareaRef={textareaRef}
        text={text}
        placeholder="Write a message. / for commands, Shift+Enter for a new line."
        onChange={handleChange}
        onKeyDown={onKeyDown}
        onSelect={handleSelect}
        onFocus={() => {
          if (blurTimer.current !== null && typeof window !== "undefined") {
            window.clearTimeout(blurTimer.current);
            blurTimer.current = null;
          }
        }}
        onBlur={() => {
          if (typeof window === "undefined") {
            setSlash(null);
            return;
          }
          blurTimer.current = window.setTimeout(() => {
            blurTimer.current = null;
            setSlash(null);
          }, SLASH_BLUR_DELAY_MS);
        }}
        slashOpen={slash !== null && items.length > 0}
        activeDescendant={
          slash !== null && items.length > 0
            ? slashOptionId(items[Math.min(activeIndex, items.length - 1)])
            : undefined
        }
        slashListId={SLASH_LIST_ID}
      />
      <ComposerRow2
        chatId={chatId}
        mode={mode}
        command={command}
        connections={connections}
        selectedConnectionId={connectionId}
        connectionDisabled={replyJob.phase === "queued" || replyJob.phase === "running"}
        onModeChange={setMode}
        onConnectionError={onConnectionError}
        quickReplies={quickReplies}
        sendImmediately={sendImmediately}
        confirmCancel={confirmCancel}
        onConfirmCancelChange={setConfirmCancel}
        onInsertQuickReply={insertQuickReply}
        onSendQuickReply={sendQuickReply}
        onInsertCommand={insertCommand}
        onOpenStarred={onOpenStarred}
        compact={compact}
      />
      <SlashMenu
        items={items}
        activeIndex={activeIndex}
        onPick={pickSlashItem}
        onHover={setActiveIndex}
      />
    </div>
  );
}
