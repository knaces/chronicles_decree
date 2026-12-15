// Context payload block list (ui-remaining-surfaces.md 13 P5.4b row 8, 9.8).
// `blocks` is prompt order; `main` (the newest message) renders after them under
// its own labelled group, exactly as `scroll.Payload` splits them (payload.go:97).
//
// The inspector's identity/budget/warnings/lore sections arrive as `header` rows,
// so the whole body is one row model. That keeps the frame body (`SurfaceFrame`,
// the one scroller) starting at row zero, which is what `useSealedVirtualizer`
// measures - a list placed under static sections would need a `scrollMargin` the
// shared virtualizer does not expose (D-4b-9).
//
// Above 50 block rows (blocks plus main) the list virtualizes through that one
// hook; at or below it renders a plain list, the DOM path every test sees. A
// block's text collapses to a short preview and expands in place; the expand
// state is per row and never mutates the server text.

import { useCallback, useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode, RefObject } from "react";
import { ActionIcon, Badge } from "@mantine/core";
import { IconChevronDown, IconChevronUp, IconSitemap } from "@tabler/icons-react";
import type { PayloadBlock } from "../../chat/data/wire";
import { useSealedVirtualizer } from "../../chat/stream/virtualizer";
import { EmptyStateBlock } from "../../panels/state-blocks";

/** Block rows above which the list virtualizes (9.8 locked 50; D-4b-9). */
export const CONTEXT_VIRTUALIZE_THRESHOLD = 50;
/** Row estimate until `measureElement` reports a real height. */
export const CONTEXT_BLOCK_ESTIMATE = 88;
/** Collapsed preview length; longer text gets an expand control. */
const PREVIEW_CHARS = 160;

/** One row of the context body: a section row or a block row. */
export interface ContextRow {
  key: string;
  node: ReactNode;
}

const LIST_STYLE = {
  display: "flex",
  flexDirection: "column",
  minWidth: 0,
} as const;

const SECTION_HEADER_STYLE = {
  padding: "6px 8px",
  borderBottom: "1px solid var(--ui-border)",
  color: "var(--ui-muted)",
  fontWeight: 600,
} as const;

const BLOCK_STYLE = {
  display: "flex",
  flexDirection: "column",
  gap: 2,
  padding: "6px 8px",
  borderBottom: "1px solid var(--ui-border)",
  minWidth: 0,
} as const;

const CHIPS_STYLE = {
  display: "flex",
  flexWrap: "wrap",
  alignItems: "center",
  gap: "var(--ui-space-1)",
  minWidth: 0,
} as const;

const TEXT_STYLE = {
  whiteSpace: "pre-wrap",
  overflowWrap: "anywhere",
  minWidth: 0,
} as const;

/** `section:name:turn_id:index` (9.8): unique even when two blocks share a name. */
export function blockRowKey(block: PayloadBlock, index: number): string {
  return `${block.section}:${block.name ?? ""}:${block.turn_id ?? 0}:${index}`;
}

export interface PayloadBlockRowProps {
  rowKey: string;
  block: PayloadBlock;
}

export function PayloadBlockRow({ rowKey, block }: PayloadBlockRowProps): ReactElement {
  const [expanded, setExpanded] = useState(false);
  const collapsible = block.text.length > PREVIEW_CHARS;
  const preview = collapsible ? `${block.text.slice(0, PREVIEW_CHARS).trimEnd()}...` : block.text;

  const chips: { name: string; value: string }[] = [
    { name: "section", value: block.section },
    { name: "source", value: block.source },
  ];
  if (block.name !== undefined && block.name !== "") {
    chips.push({ name: "name", value: block.name });
  }
  if (block.role !== undefined && block.role !== "") {
    chips.push({ name: "role", value: block.role });
  }
  if (block.member !== undefined) {
    chips.push({ name: "member", value: `member ${block.member}` });
  }
  if (block.turn_id !== undefined && block.turn_id > 0) {
    chips.push({ name: "turn", value: `turn ${block.turn_id}` });
  }
  chips.push({ name: "tokens", value: `${block.tokens.toLocaleString()} tok` });
  if (block.compressed === true) chips.push({ name: "compressed", value: "compressed" });
  // An absent set means every surface (promptscope contract), so the display
  // names that rather than inventing a narrowing.
  chips.push({
    name: "scope",
    value: block.scope === undefined || block.scope.length === 0
      ? "scope all"
      : `scope ${block.scope.join(", ")}`,
  });

  return (
    <div data-ui-context-block="true" data-ui-context-block-key={rowKey} style={BLOCK_STYLE}>
      <div data-ui-context-block-meta="true" style={CHIPS_STYLE}>
        {chips.map((chip) => (
          <Badge
            key={chip.name}
            component="span"
            size="xs"
            variant="light"
            data-ui-context-block-chip={chip.name}
          >
            {chip.value}
          </Badge>
        ))}
        {collapsible ? (
          <ActionIcon
            size="xs"
            variant="subtle"
            aria-label={expanded ? "Collapse block text" : "Expand block text"}
            aria-expanded={expanded}
            data-ui-context-block-expand="true"
            onClick={() => setExpanded((value) => !value)}
          >
            {expanded ? <IconChevronUp size={14} /> : <IconChevronDown size={14} />}
          </ActionIcon>
        ) : null}
      </div>
      <div
        data-ui-context-block-text={expanded ? "full" : "preview"}
        style={TEXT_STYLE}
      >
        {block.text === "" ? "(empty)" : expanded || !collapsible ? block.text : preview}
      </div>
    </div>
  );
}

/** The labelled `main` group header; main rows follow it (payload.go:102). */
function MainHeader({ count }: { count: number }): ReactElement {
  return (
    <div data-ui-context-section="main" style={SECTION_HEADER_STYLE}>
      {`Main (${count})`}
    </div>
  );
}

function BlocksHeader({ count }: { count: number }): ReactElement {
  return (
    <div data-ui-context-section="blocks" style={SECTION_HEADER_STYLE}>
      {`Blocks (${count})`}
    </div>
  );
}

export interface PayloadViewProps {
  /** Inspector sections ahead of the blocks (identity, budget, warnings, lore). */
  header?: readonly ContextRow[];
  blocks: readonly PayloadBlock[];
  main?: readonly PayloadBlock[];
  /** The frame body: the one scroller the virtualizer measures. */
  scrollRef: RefObject<HTMLDivElement | null>;
  estimate?: number;
  threshold?: number;
}

export function PayloadView(props: PayloadViewProps): ReactElement {
  const { header = [], blocks, main = [], scrollRef } = props;
  const estimate = props.estimate ?? CONTEXT_BLOCK_ESTIMATE;
  const threshold = props.threshold ?? CONTEXT_VIRTUALIZE_THRESHOLD;

  const rows = useMemo<ContextRow[]>(() => {
    const out: ContextRow[] = [...header];
    out.push({ key: "section:blocks", node: <BlocksHeader count={blocks.length} /> });
    let index = 0;
    for (const block of blocks) {
      const key = blockRowKey(block, index);
      out.push({ key, node: <PayloadBlockRow rowKey={key} block={block} /> });
      index += 1;
    }
    if (main.length > 0) {
      out.push({ key: "section:main", node: <MainHeader count={main.length} /> });
      for (const block of main) {
        const key = blockRowKey(block, index);
        out.push({ key, node: <PayloadBlockRow rowKey={key} block={block} /> });
        index += 1;
      }
    }
    if (blocks.length === 0 && main.length === 0) {
      out.push({
        key: "state:empty",
        node: (
          <EmptyStateBlock
            icon={<IconSitemap size={28} />}
            title="No payload yet. Send a message or generate a reply."
          />
        ),
      });
    }
    return out;
  }, [header, blocks, main]);

  const getScrollElement = useCallback(() => scrollRef.current, [scrollRef]);
  // The frame's body ref is attached after this component's layout effects, so
  // the virtualizer's first pass can still see a null scroll element. One
  // post-mount render lets `_willUpdate` resolve it; a body whose data arrives
  // later gets that render for free, a warm-cache open does not.
  const [, setMounted] = useState(false);
  useEffect(() => {
    setMounted(true);
  }, []);
  const virtualizer = useSealedVirtualizer({
    enabled: blocks.length + main.length > threshold,
    items: rows,
    getScrollElement,
    estimateSize: estimate,
  });

  if (virtualizer === null) {
    return (
      <div role="list" aria-label="Context payload" data-ui-context-list="plain" style={LIST_STYLE}>
        {rows.map((row) => (
          <div key={row.key} role="listitem">
            {row.node}
          </div>
        ))}
      </div>
    );
  }

  return (
    <div
      role="list"
      aria-label="Context payload"
      data-ui-context-list="virtual"
      style={LIST_STYLE}
    >
      <div style={{ position: "relative", height: virtualizer.virtualizer.getTotalSize() }}>
        {virtualizer.virtualItems.map((item) => {
          const row = rows[item.index];
          if (row === undefined) return null;
          return (
            <div
              key={item.key}
              role="listitem"
              aria-setsize={rows.length}
              aria-posinset={item.index + 1}
              data-index={item.index}
              ref={virtualizer.virtualizer.measureElement}
              style={{
                position: "absolute",
                top: 0,
                left: 0,
                width: "100%",
                transform: `translateY(${item.start}px)`,
              }}
            >
              {row.node}
            </div>
          );
        })}
      </div>
    </div>
  );
}
