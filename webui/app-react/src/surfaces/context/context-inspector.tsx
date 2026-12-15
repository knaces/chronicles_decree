// Context window/popout body (ui-remaining-surfaces.md 13 P5.4b row 7, 9.8).
// One read-only payload view: `GET /chats/{id}/context` through `useChatContext`
// (D-4b-3), an "as of <time>" header with a single Refresh, and the identity,
// budget, warnings, lore, blocks, and main sections. No PATCH, no DELETE, no
// compression write, no focus refetch, no polling. The footer's only action opens
// the chat-settings window at `tab=compression` (9.8/D-5a-12): compression is a
// chat-scope draft there, and this inspector never becomes a second writer.
//
// "as of" is the successful read's local stamp (`dataUpdatedAt`): the payload has
// no server timestamp, and `budget.at` is the AT bucket in tokens
// (budget.go:58), not a time. The stamp is held per successful read, so a
// re-render never re-stamps it; a Refresh does.
//
// The sections render as rows of the one block list (payload-view.tsx), so the
// frame body starts at row zero and the one virtualizer can measure it.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { ActionIcon, Button, Text } from "@mantine/core";
import { IconRefresh, IconSitemap } from "@tabler/icons-react";
import { useChatContext } from "../../chat/data/context";
import type { ScrollPayload } from "../../chat/data/wire";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../panels/state-blocks";
import { numericChatOf } from "../chat-scope";
import { openSurface } from "../open";
import { SurfaceFrame } from "../surface-frame";
import type { SurfaceProps } from "../types";
import { BudgetMeter, formatTokenCount } from "./budget-meter";
import { PayloadView } from "./payload-view";
import type { ContextRow } from "./payload-view";

const SECTION_STYLE = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  padding: "6px 8px",
  borderBottom: "1px solid var(--ui-border)",
  minWidth: 0,
} as const;

const SECTION_TITLE_STYLE = {
  color: "var(--ui-muted)",
  fontSize: "var(--ui-font-hint)",
  textTransform: "uppercase",
  letterSpacing: "0.04em",
  fontWeight: 600,
} as const;

const FIELD_STYLE = {
  display: "flex",
  justifyContent: "space-between",
  gap: "var(--ui-space-2)",
  minWidth: 0,
} as const;

const LABEL_STYLE = { color: "var(--ui-muted)", flex: "0 0 auto" } as const;

const VALUE_STYLE = {
  color: "var(--ui-text)",
  minWidth: 0,
  overflowWrap: "anywhere",
  textAlign: "right",
} as const;

const LIST_STYLE = {
  margin: 0,
  paddingLeft: "1.25em",
  color: "var(--ui-text)",
} as const;

function Field({ name, children }: { name: string; children: ReactNode }): ReactElement {
  return (
    <div data-ui-context-field={name} style={FIELD_STYLE}>
      <span style={LABEL_STYLE}>{name}</span>
      <span style={VALUE_STYLE}>{children}</span>
    </div>
  );
}

function Section({
  id,
  title,
  children,
}: {
  id: string;
  title: string;
  children: ReactNode;
}): ReactElement {
  return (
    <section data-ui-context-section={id} style={SECTION_STYLE}>
      <div style={SECTION_TITLE_STYLE}>{title}</div>
      {children}
    </section>
  );
}

/** `dateUpdatedAt` millis -> local stamp; empty before the first successful read. */
function formatAsOf(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toLocaleString(undefined, {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/** The non-block sections, in prompt-independent display order. */
function contextHeader(payload: ScrollPayload): ContextRow[] {
  const warnings = payload.warnings ?? [];
  const dropped = payload.lore_dropped ?? [];
  return [
    {
      key: "section:identity",
      node: (
        <Section id="identity" title="Identity">
          <Field name="kind">{payload.kind ?? "-"}</Field>
          <Field name="prefix_hash">{payload.prefix_hash ?? "-"}</Field>
          <Field name="main_key">{payload.main_key ?? "-"}</Field>
          <Field name="rebuild_turns">{String(payload.rebuild_turns)}</Field>
          <Field name="turns_since_rebuild">{String(payload.turns_since_rebuild)}</Field>
        </Section>
      ),
    },
    {
      key: "section:budget",
      node: (
        <Section id="budget" title="Budget">
          <BudgetMeter
            totalTokens={payload.total_tokens}
            maxWindow={payload.max_window}
            budget={payload.budget}
          />
        </Section>
      ),
    },
    {
      key: "section:warnings",
      node: (
        <Section id="warnings" title="Warnings">
          {warnings.length === 0 ? (
            <Text size="sm" c="dimmed" data-ui-context-warnings="none">
              None
            </Text>
          ) : (
            <ul data-ui-context-warnings="list" style={LIST_STYLE}>
              {warnings.map((warning, index) => (
                <li key={`${index}:${warning}`} data-ui-context-warning={warning}>
                  {warning}
                </li>
              ))}
            </ul>
          )}
        </Section>
      ),
    },
    {
      key: "section:lore",
      node: (
        <Section id="lore" title="Lore">
          <Field name="lore_baked_tokens">{formatTokenCount(payload.lore_baked_tokens)}</Field>
          <Field name="lore_budget">{formatTokenCount(payload.lore_budget)}</Field>
          <Field name="lore_dropped">
            {dropped.length === 0 ? "-" : dropped.join(", ")}
          </Field>
          <Field name="lore_warning">{payload.lore_warning ?? "-"}</Field>
        </Section>
      ),
    },
  ];
}

function ContextBody({ chatId }: { chatId: number }): ReactElement {
  const query = useChatContext(chatId);
  const payload = query.data;
  const bodyRef = useRef<HTMLDivElement | null>(null);
  const [ready, setReady] = useState(false);

  const hasFrame = payload !== undefined;
  useEffect(() => {
    if (!hasFrame) return undefined;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [hasFrame]);

  const header = useMemo(
    () => (payload === undefined ? [] : contextHeader(payload)),
    [payload],
  );

  const asOf = formatAsOf(query.dataUpdatedAt);
  const message =
    query.error instanceof Error ? query.error.message : "The context request failed.";

  return (
    <SurfaceFrame
      surface="context"
      icon={<IconSitemap size={14} />}
      meta={
        asOf === "" ? undefined : <span data-ui-context-asof="true">{`as of ${asOf}`}</span>
      }
      actions={
        <ActionIcon
          variant="subtle"
          size="sm"
          aria-label="Refresh context"
          data-ui-context-refresh="true"
          onClick={() => void query.refetch()}
        >
          <IconRefresh size={14} />
        </ActionIcon>
      }
      bodyRef={bodyRef}
      footer={
        <Button
          size="compact-sm"
          variant="subtle"
          data-ui-context-compression="true"
          onClick={() =>
            void openSurface(
              { kind: "chat-settings", chatId, tab: "compression" },
              "window",
            )
          }
        >
          Compression
        </Button>
      }
    >
      {query.isPending && payload === undefined ? (
        <SkeletonBlock variant="panel" label="Loading context" />
      ) : null}
      {query.isError && payload === undefined ? (
        <ErrorBlock
          title="Context could not be loaded"
          message={message}
          retry={() => void query.refetch()}
        />
      ) : null}
      {query.isError && payload !== undefined ? (
        <ErrorBlock
          title="The context is out of date"
          message="Showing the last known payload."
          retry={() => void query.refetch()}
        />
      ) : null}
      {payload === undefined ? null : (
        <div data-ui-ready={ready ? "surface" : undefined} style={{ display: "contents" }}>
          <PayloadView
            header={header}
            blocks={payload.blocks}
            main={payload.main}
            scrollRef={bodyRef}
          />
        </div>
      )}
    </SurfaceFrame>
  );
}

export default function ContextInspector({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "context");

  if (chatId === null) {
    return (
      <SurfaceFrame surface="context" icon={<IconSitemap size={14} />}>
        <EmptyStateBlock
          icon={<IconSitemap size={28} />}
          title="No chat selected."
          description="Open a chat to inspect its prompt context."
        />
      </SurfaceFrame>
    );
  }

  return <ContextBody chatId={chatId} />;
}
