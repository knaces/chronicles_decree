// History window/popout body (ui-remaining-surfaces.md 13 P5.4a rows 9-12,
// 9.6). The index is the one `chatKeys.turns` infinite query projected through
// `projectStream` as a sealed turn set (D-4a-1): no overlay, no SSE lease, no
// filtered turns read (D-4a-2). Search replaces the rows in place through the
// same list; clearing restores the index.
//
// Layout: `SurfaceFrame` draws the header/search/actions and owns the only
// scroller (`bodyRef`, also the virtualizer's scroll element). The body never
// scrolls the chat stream and never pushes a route: every jump is `openTurn`
// (master `requestTurnJump`, popout `APP_INTENT`).
//
// "N of M turns" counts the loaded rows (C-5): M is the loaded index and N is the
// loaded hits in search mode, otherwise both are the index size.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { ActionIcon, Button, Menu, TextInput } from "@mantine/core";
import { IconFilter, IconHistory, IconRefresh, IconSearch, IconX } from "@tabler/icons-react";
import { flattenImages } from "../../chat/data/paging";
import type { ChatTurn } from "../../chat/data/wire";
import {
  useChatImagePages,
  useChatSync,
  useChatTurnPages,
} from "../../chat/data/use-chat-queries";
import { projectStream } from "../../chat/stream/project-stream";
import {
  ContentBlock,
  EmptyStateBlock,
  ErrorBlock,
  SkeletonBlock,
} from "../../panels/state-blocks";
import { SurfaceFrame } from "../surface-frame";
import { numericChatOf } from "../chat-scope";
import { openSurface } from "../open";
import type { SurfaceProps } from "../types";
import { historyRows } from "./history-rows";
import {
  SearchHitRow,
  useHistorySearch,
} from "./history-search";
import type { HistorySearchFilters, TurnPageSource } from "./history-search";
import { jumpToTurn } from "./jump";
import { HistoryScrollProvider, IndexList, TurnRow } from "./turn-index";
import type { IndexRow } from "./turn-index";

const ROLE_FILTERS = [
  { value: "", label: "All roles" },
  { value: "user", label: "User" },
  { value: "assistant", label: "Assistant" },
  { value: "system", label: "System" },
] as const;

// `normal` is the server's every-origin value (search_routes.go:75) and equals
// the absent parameter, so it is not offered as a filter.
const ORIGIN_FILTERS = [
  { value: "", label: "All origins" },
  { value: "party", label: "Party" },
  { value: "universe", label: "Universe" },
  { value: "greeting", label: "Greeting" },
] as const;

const NOTICE_STYLE = {
  padding: "4px 8px",
  borderBottom: "1px solid var(--ui-border)",
  color: "var(--ui-text-dim)",
} as const;

const FOOTER_STYLE = { padding: "6px 8px" } as const;

function hasFilters(filters: HistorySearchFilters): boolean {
  return (
    filters.role !== undefined || filters.origin !== undefined || filters.member !== undefined
  );
}

function HistoryBody({ chatId }: { chatId: number }): ReactElement {
  const turnPages = useChatTurnPages(chatId);
  const sync = useChatSync(chatId);
  const images = useChatImagePages(chatId);

  const bodyRef = useRef<HTMLDivElement | null>(null);
  const searchRef = useRef<HTMLInputElement | null>(null);
  const [query, setQuery] = useState("");
  const [filters, setFilters] = useState<HistorySearchFilters>({});
  const [refreshToken, setRefreshToken] = useState(0);
  const [ready, setReady] = useState(false);

  const hasFrame = turnPages.data !== undefined;
  useEffect(() => {
    if (!hasFrame) return undefined;
    const frame = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(frame);
  }, [hasFrame]);

  // Search-first (9.6): the field takes focus when the surface opens.
  useEffect(() => {
    searchRef.current?.focus();
  }, []);

  const turns = useMemo(
    () => turnPages.data?.pages.flatMap((page) => page.turns) ?? [],
    [turnPages.data],
  );

  // The sealed projection: committed rows only, so the memo keeps the array and
  // `projectStream` orders the appended older pages by `position` itself.
  const items = useMemo(
    () =>
      projectStream({
        rows: turns,
        annotation: null,
        anchorId: null,
        placeholders: [],
        structureRev: 0,
      }),
    [turns],
  );

  const anchor = sync.data?.current_turn?.anchor_id;
  const liveAnchorId = typeof anchor === "number" && anchor > 0 ? anchor : undefined;

  // A failed or unloaded image read yields no entries, which removes the badge
  // from every row and never fails the index.
  const imageCounts = useMemo(() => {
    const counts = new Map<number, number>();
    for (const image of flattenImages(images.data)) {
      const anchored = image.anchor_turn_id;
      if (anchored === undefined || anchored <= 0) continue;
      counts.set(anchored, (counts.get(anchored) ?? 0) + 1);
    }
    return counts;
  }, [images.data]);

  const rows = useMemo(
    () => historyRows(items.items, liveAnchorId, imageCounts),
    [items, liveAnchorId, imageCounts],
  );

  const fetchOlder = useCallback(async (): Promise<{
    rows: readonly ChatTurn[];
    hasNextPage: boolean;
  } | null> => {
    try {
      const result = await turnPages.fetchNextPage();
      if (result.data === undefined || result.isError) return null;
      return {
        rows: result.data.pages.flatMap((page) => page.turns),
        hasNextPage: result.hasNextPage === true,
      };
    } catch {
      // Named fallback: a failed page load leaves the hit unresolved, and the
      // surface reports "Turn not loaded" instead of jumping to a turn it never saw.
      return null;
    }
  }, [turnPages]);

  const turnSource = useMemo<TurnPageSource>(
    () => ({ rows: turns, hasNextPage: turnPages.hasNextPage, fetchOlder }),
    [turns, turnPages.hasNextPage, fetchOlder],
  );

  const searching = query.trim() !== "";
  const search = useHistorySearch({ chatId, query, filters, turns: turnSource, refreshToken });

  const activeFilters = hasFilters(filters);
  const loaded = rows.length;
  const meta =
    turnPages.data === undefined
      ? undefined
      : `${searching && !search.pending ? search.hits.length : loaded} of ${loaded} turns`;

  const indexRows = useMemo<IndexRow[]>(
    () =>
      rows.map((row) => ({
        key: row.turnKey,
        ariaLabel: `Turn ${row.ordinal}: ${row.preview === "" ? "empty" : row.preview}`,
        node: (
          <TurnRow
            row={row}
            onJump={() => jumpToTurn(chatId, row.openerId)}
            onDetail={() =>
              void openSurface(
                { kind: "turn-detail", chatId, turnId: row.openerId },
                "window",
              )
            }
          />
        ),
      })),
    [rows, chatId],
  );

  const hitRows = useMemo<IndexRow[]>(
    () =>
      search.hits.map((hit) => ({
        key: `hit:${hit.chat_id}:${hit.turn_id}`,
        ariaLabel: `${hit.owner === "" ? "System" : hit.owner} ${hit.role} match`,
        node: <SearchHitRow hit={hit} onOpen={() => search.openHit(hit)} />,
      })),
    [search.hits, search.openHit],
  );

  /** "Clear filters" never dead-ends: with no filter set it clears the query. */
  const clearFilters = (): void => {
    if (activeFilters) setFilters({});
    else setQuery("");
  };

  const setRole = (role: string): void =>
    setFilters((current) => ({ ...current, role: role === "" ? undefined : role }));
  const setOrigin = (origin: string): void =>
    setFilters((current) => ({ ...current, origin: origin === "" ? undefined : origin }));
  const setMember = (member: number): void =>
    setFilters((current) => ({ ...current, member: member > 0 ? member : undefined }));

  const memberIds = useMemo(() => {
    const ids = new Set<number>();
    for (const row of turns) {
      if (row.member !== null && row.member !== undefined && row.member > 0) ids.add(row.member);
    }
    return [...ids].sort((left, right) => left - right);
  }, [turns]);

  const searchInput = (
    <TextInput
      ref={searchRef}
      data-ui-history-search="true"
      aria-label="Search turns"
      placeholder="Search turns"
      size="xs"
      value={query}
      onChange={(event) => setQuery(event.currentTarget.value)}
      leftSection={<IconSearch size={14} />}
      rightSection={
        query === "" ? null : (
          <ActionIcon
            variant="subtle"
            size="sm"
            aria-label="Clear search"
            data-ui-history-search-clear="true"
            onClick={() => setQuery("")}
          >
            <IconX size={12} />
          </ActionIcon>
        )
      }
      style={{ flex: "1 1 160px", minWidth: 0 }}
    />
  );

  const refresh = (
    <ActionIcon
      variant="subtle"
      size="sm"
      aria-label="Refresh history"
      data-ui-history-refresh="true"
      onClick={() => {
        setRefreshToken((token) => token + 1);
        void turnPages.refetch();
      }}
    >
      <IconRefresh size={14} />
    </ActionIcon>
  );

  // Filters are search-only (D-4a-2): the menu exists exactly while a query does.
  const filterMenu = searching ? (
    <Menu withinPortal position="bottom-end">
      <Menu.Target>
        <ActionIcon
          variant={activeFilters ? "light" : "subtle"}
          size="sm"
          aria-label="Filter search"
          data-ui-history-filters={activeFilters ? "on" : "off"}
        >
          <IconFilter size={14} />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Label>Role</Menu.Label>
        {ROLE_FILTERS.map((entry) => (
          <Menu.Item
            key={entry.value === "" ? "all-roles" : entry.value}
            data-ui-history-filter-role={entry.value === "" ? "all" : entry.value}
            onClick={() => setRole(entry.value)}
          >
            {entry.label}
          </Menu.Item>
        ))}
        <Menu.Label>Origin</Menu.Label>
        {ORIGIN_FILTERS.map((entry) => (
          <Menu.Item
            key={entry.value === "" ? "all-origins" : entry.value}
            data-ui-history-filter-origin={entry.value === "" ? "all" : entry.value}
            onClick={() => setOrigin(entry.value)}
          >
            {entry.label}
          </Menu.Item>
        ))}
        <Menu.Label>Member</Menu.Label>
        <Menu.Item data-ui-history-filter-member="all" onClick={() => setMember(0)}>
          All members
        </Menu.Item>
        {memberIds.map((id) => (
          <Menu.Item
            key={id}
            data-ui-history-filter-member={id}
            onClick={() => setMember(id)}
          >
            {`Member ${id}`}
          </Menu.Item>
        ))}
        {activeFilters ? (
          <Menu.Item data-ui-history-clear-filters="true" onClick={() => setFilters({})}>
            Clear filters
          </Menu.Item>
        ) : null}
      </Menu.Dropdown>
    </Menu>
  ) : null;

  let content: ReactNode;
  if (searching) {
    content = search.pending ? (
      <IndexList rows={indexRows} label="Turns" />
    ) : search.isError ? (
      <ErrorBlock
        title="The search failed"
        message="The search request failed. Retry, or check the connection."
        retry={search.refetch}
      />
    ) : search.hits.length === 0 ? (
      <EmptyStateBlock
        icon={<IconSearch size={28} />}
        title={`No matches for "${search.term}".`}
        action={
          <Button size="xs" variant="light" data-ui-history-clear="true" onClick={clearFilters}>
            Clear filters
          </Button>
        }
      />
    ) : (
      <ContentBlock>
        <IndexList rows={hitRows} label="Search results" />
        {search.hasMore ? (
          <div style={FOOTER_STYLE}>
            <Button
              size="xs"
              variant="light"
              fullWidth
              data-ui-history-more="true"
              loading={search.loadingMore}
              disabled={search.loadingMore}
              onClick={search.loadMore}
            >
              Load more results
            </Button>
          </div>
        ) : null}
      </ContentBlock>
    );
  } else if (rows.length === 0) {
    content = (
      <EmptyStateBlock icon={<IconHistory size={28} />} title="No turns yet." />
    );
  } else {
    content = (
      <ContentBlock>
        <IndexList rows={indexRows} label="Turns" />
      </ContentBlock>
    );
  }

  const footer =
    !searching && turnPages.hasNextPage ? (
      <div style={FOOTER_STYLE}>
        <Button
          size="xs"
          variant="light"
          fullWidth
          data-ui-history-older="true"
          loading={turnPages.isFetchingNextPage}
          disabled={turnPages.isFetchingNextPage}
          onClick={() => void turnPages.fetchNextPage()}
        >
          Load older
        </Button>
      </div>
    ) : undefined;

  return (
    <SurfaceFrame
      surface="history"
      icon={<IconHistory size={14} />}
      meta={meta}
      search={searchInput}
      actions={
        <>
          {filterMenu}
          {refresh}
        </>
      }
      bodyRef={bodyRef}
      footer={footer}
    >
      <HistoryScrollProvider bodyRef={bodyRef}>
        <div data-ui-ready={ready ? "surface" : undefined} style={{ display: "contents" }}>
          {search.notice === null ? null : (
            <div data-ui-history-notice="true" role="status" style={NOTICE_STYLE}>
              {search.notice}
            </div>
          )}
          {turnPages.isPending && turnPages.data === undefined ? (
            <SkeletonBlock variant="rows" label="Loading history" />
          ) : null}
          {turnPages.isError && turnPages.data === undefined ? (
            <ErrorBlock
              title="History could not be loaded"
              message="The turn request failed. Retry, or check the connection."
              retry={() => void turnPages.refetch()}
            />
          ) : null}
          {turnPages.data === undefined ? null : (
            <>
              {turnPages.isError ? (
                <ErrorBlock
                  title="The history is out of date"
                  message="Showing the last known turns."
                  retry={() => void turnPages.refetch()}
                />
              ) : null}
              {content}
            </>
          )}
        </div>
      </HistoryScrollProvider>
    </SurfaceFrame>
  );
}

export default function HistoryBrowser({ windowKey }: SurfaceProps): ReactElement {
  const chatId = numericChatOf(windowKey, "history");

  if (chatId === null) {
    return (
      <SurfaceFrame surface="history" icon={<IconHistory size={14} />}>
        <EmptyStateBlock
          icon={<IconHistory size={28} />}
          title="No chat selected."
          description="Open a chat to browse its turns."
        />
      </SurfaceFrame>
    );
  }

  return <HistoryBody chatId={chatId} />;
}
