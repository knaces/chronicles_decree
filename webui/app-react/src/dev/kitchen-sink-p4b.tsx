// Width, row-count, and guided stages for the dev-only kitchen sink
// (ui-foundation.md 13.5; ui-collections-guided.md 9, 12 Phase 5).
//
// R3.3 (ui-integration-remediation) replaces the reduced copies with the real
// surfaces against fixture data:
// - the collection counts 0/1/50/500 are selectable fixtures over the real
//   `CollectionWorkspace`/`CollectionList`/`CollectionDetail`, so the 500-row
//   case exercises the shipped virtualization path (no test-only branch);
// - the lorebook stage is the real three-pane `LorebookWorkspace` over a
//   fixture book, with a real `useDraft` entry channel and a real action
//   region, so books / entries / editor are all populated;
// - the guided stage mounts the real window body (`guided/window.tsx`, lazily,
//   the same dynamic edge the app uses) at 759/760/1100 so the split-layout
//   thresholds are directly inspectable.
//
// Dev-only: no route, no `main.ts` import, and no production module imports this
// file. Every fixture is a fixed-width, fabricated-literal surface: no fetch, no
// server writer, and no `ui_state` row. The guided panes are the exception and
// only issue their own read-only reads, which settle into their documented
// disconnected states when no server answers.
//
// Split out of `kitchen-sink.tsx` so that page keeps its one scroll owner: every
// stage here owns its own scroll pane.

import { lazy, Suspense, useEffect, useMemo, useState } from "react";
import type { ReactElement, ReactNode } from "react";
import { ActionIcon, Button, Group, Paper, Stack, Text, Title } from "@mantine/core";
import { IconStar } from "@tabler/icons-react";
import type { LorebookBook, LorebookSpec, LorebookType, UniverseCard } from "../api/entities";
import { createChannel, entityChannel } from "../collections/channels";
import { CollectionDetail } from "../collections/collection-detail";
import { CollectionList } from "../collections/collection-list";
import type { CollectionRowData } from "../collections/collection-list";
import { CollectionRow } from "../collections/collection-row";
import type { CollectionRowAction, CollectionRowHeight } from "../collections/collection-row";
import {
  COLLECTION_CONTAINER_BREAKPOINT,
  CollectionWorkspace,
} from "../collections/collection-workspace";
import { VIRTUALIZE_THRESHOLD } from "../collections/collection-list";
import { isSelected, selectionKey } from "../collections/selection";
import type { CollectionSelection } from "../collections/selection";
import { useDraft } from "../editor/draft-controller";
import type { DraftChannel } from "../editor/draft-controller";
import { registerGuidedHost } from "../guided/hosts";
import type { GuidedOpenRequest } from "../guided/open";
import { guidedLayoutFor } from "../guided/split-layout";
import {
  ENTRY_NEW,
  TYPE_LABEL,
  bookEntries,
  bookKey,
  bookKeyOf,
  bookRows,
  entryKeyOf,
  entryRows,
  filterBooks,
  filterEntries,
  parseBookKey,
  parseEntryKey,
  sortBooks,
  sortEntries,
} from "../library/collections/lorebook/rows";
import { blankSpec, entrySpecOf, entryValueOf } from "../library/collections/lorebook/spec";
import type { LorebookEntryValue } from "../library/collections/lorebook/spec";
import { LorebookWorkspace } from "../library/collections/lorebook/workspace";
import type { SelectedBook, LorebookView } from "../library/collections/lorebook/workspace";
import { actionRegionProps } from "../settings/page-kit";
import { CacheHeader, ConnectionRowView } from "../settings/collections/connections/panel";

const NOOP_ID = (..._args: unknown[]): void => {};

/** The kitchen sink's section frame; the page shares this one chrome. */
export function Section({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}): ReactElement {
  return (
    <Paper withBorder p="md" radius="md">
      <Stack gap="sm">
        <Title order={3} size="h5">
          {title}
        </Title>
        {children}
      </Stack>
    </Paper>
  );
}

// ---------------------------------------------------------------- collections --

const COLLECTION_STAGE_HEIGHT = 360;
const COLLECTION_KIND = "universe";
const COLLECTION_TITLES = ["Ashfall", "The Gutter Watch", "Salt & Cinder"] as const;
const COLLECTION_COUNTS = [0, 1, 50, 500] as const;

type CollectionCount = (typeof COLLECTION_COUNTS)[number];

// One 620px fixture proves the 760px container switch collapses the panes; every
// other count stays split at 900px. The bulk bar is the 50-row case.
const COLLECTION_STAGE_SPECS: Record<CollectionCount, { width: number; bulk: boolean }> = {
  0: { width: 900, bulk: false },
  1: { width: 620, bulk: false },
  50: { width: 900, bulk: true },
  500: { width: 900, bulk: false },
};

const COLLECTION_ROW_ACTIONS: CollectionRowAction[] = [
  { label: "Duplicate", onClick: NOOP_ID },
  { label: "Delete", onClick: NOOP_ID },
];

function collectionDemoRows(count: number): CollectionRowData[] {
  return Array.from({ length: count }, (_value, index) => ({
    id: `demo-${index + 1}`,
    title: `${COLLECTION_TITLES[index % COLLECTION_TITLES.length]} ${index + 1}`,
    meta: `scenario ${index + 1} - 4 greetings`,
    badges: index % 3 === 0 ? ["draft", "pinned"] : ["ready"],
    actions: COLLECTION_ROW_ACTIONS,
  }));
}

/** One workspace stage: local selection, fixture detail body, optional bulk bar. */
function CollectionStage({
  rows,
  width,
  bulk = false,
}: {
  rows: number;
  width: number;
  bulk?: boolean;
}): ReactElement {
  const data = useMemo(() => collectionDemoRows(rows), [rows]);
  const firstKey = data[0] === undefined ? null : selectionKey(COLLECTION_KIND, data[0].id);
  const [selection, setSelection] = useState<CollectionSelection>(bulk ? firstKey : null);
  const selectedRow =
    data.find((row) => isSelected(selection, COLLECTION_KIND, row.id)) ?? null;

  return (
    <div
      data-kitchen-collection={rows}
      data-kitchen-collection-width={width}
      style={{
        width,
        height: COLLECTION_STAGE_HEIGHT,
        flex: "0 0 auto",
        border: "1px solid var(--ui-border)",
        borderRadius: "var(--ui-radius-md)",
        overflow: "hidden",
      }}
    >
      <CollectionWorkspace
        selection={selection}
        onBack={() => true}
        list={
          <CollectionList
            kind={COLLECTION_KIND}
            rows={data}
            selection={selection}
            rowHeight={56}
            query=""
            onQueryChange={NOOP_ID}
            totalCount={data.length}
            onSelect={setSelection}
            onAdd={NOOP_ID}
          />
        }
        detail={
          <CollectionDetail
            title={selectedRow === null ? "No row selected" : selectedRow.title}
            badges={selectedRow === null ? undefined : selectedRow.badges}
            compact={false}
            selectionKey={selection}
            footer={
              <Group gap="xs" px="sm" py={6} wrap="nowrap">
                <Text size="xs" c="dimmed" style={{ flex: "1 1 auto", minWidth: 0 }}>
                  Footer slot stub - the host surface owns the one ActionRegion.
                </Text>
                <Button size="compact-xs" variant="default">
                  Save
                </Button>
              </Group>
            }
          >
            <Stack gap="xs">
              <Text size="sm">
                {selectedRow === null
                  ? "Select a row to fill this pane."
                  : `${selectedRow.title} - ${selectedRow.meta ?? ""}`}
              </Text>
              <Text size="xs" c="dimmed">
                Fabricated detail body. No fetch, no writer, no `ui_state` row.
              </Text>
            </Stack>
          </CollectionDetail>
        }
        bulk={
          bulk ? (
            <Group gap="xs" px="sm" py={6} wrap="nowrap">
              <Text size="xs" c="dimmed" style={{ flex: "1 1 auto", minWidth: 0 }}>
                1 selected
              </Text>
              <Button size="compact-xs" variant="default">
                Enable
              </Button>
              <Button size="compact-xs" variant="default">
                Disable
              </Button>
            </Group>
          ) : undefined
        }
      />
    </div>
  );
}

function CollectionsDemoSection(): ReactElement {
  const [count, setCount] = useState<CollectionCount>(500);
  const spec = COLLECTION_STAGE_SPECS[count];
  const virtualized = count > VIRTUALIZE_THRESHOLD;
  const collapsed = spec.width < COLLECTION_CONTAINER_BREAKPOINT;
  return (
    <Section title="Collections">
      <Text size="xs" c="dimmed">
        One selectable row-count fixture over the real workspace. 500 rows exercise the shipped
        virtualization; the 620px case is below the 760px container rule and collapses to one
        pane.
      </Text>
      <Group gap={4} wrap="wrap" data-kitchen-collection-choices>
        {COLLECTION_COUNTS.map((value) => (
          <Button
            key={value}
            size="compact-xs"
            variant={value === count ? "filled" : "default"}
            data-kitchen-collection-choice={value}
            onClick={() => setCount(value)}
          >
            {`${value} rows`}
          </Button>
        ))}
      </Group>
      <Text size="xs" c="dimmed" data-kitchen-collection-note>
        {`${count} rows at ${spec.width}px - ${
          virtualized ? "virtualized above 50 rows" : "plain rows at or below 50"
        } - ${collapsed ? "one pane" : "split panes"}`}
      </Text>
      <div style={{ overflowX: "auto" }}>
        <CollectionStage key={count} rows={count} width={spec.width} bulk={spec.bulk} />
      </div>
    </Section>
  );
}

// --------------------------------------------------------------- collection rows --

/** Two rows per height: one selected, one not, both with meta, badges, kebab. */
function DemoRowPair({ height }: { height: CollectionRowHeight }): ReactElement {
  return (
    <>
      <CollectionRow
        id={`demo-row-${height}-a`}
        title="Ashfall"
        meta="universe - 3 scenarios"
        badges={["pinned", "draft"]}
        actions={COLLECTION_ROW_ACTIONS}
        selected={false}
        rowHeight={height}
        tabIndex={0}
        onActivate={NOOP_ID}
      />
      <CollectionRow
        id={`demo-row-${height}-b`}
        title="Salt & Cinder"
        meta="scenario - 4 greetings"
        badges={["ready", "draft"]}
        actions={COLLECTION_ROW_ACTIONS}
        selected
        rowHeight={height}
        tabIndex={-1}
        onActivate={NOOP_ID}
      />
    </>
  );
}

function CollectionRowsSection(): ReactElement {
  return (
    <Section title="Collection rows">
      <Text size="xs" c="dimmed">
        56 and 64 are the collection row heights. The 60px cells are the connections settings
        variants, imported as-is because both are pure prop views with no server read.
      </Text>
      <Stack gap="xs">
        <div data-kitchen-collection-rows="56">
          <Text size="xs" c="dimmed" mb={4}>
            rowHeight 56
          </Text>
          <DemoRowPair height={56} />
        </div>
        <div data-kitchen-collection-rows="64">
          <Text size="xs" c="dimmed" mb={4}>
            rowHeight 64
          </Text>
          <DemoRowPair height={64} />
        </div>
        <div data-kitchen-collection-rows="60-connection">
          <Text size="xs" c="dimmed" mb={4}>
            60px connections row (star, check, title/meta, two badges, kebab)
          </Text>
          <ConnectionRowView
            row={{
              key: "connection:7",
              id: 7,
              title: "Local GPT",
              meta: "gpt-4o-mini",
              type: "chat",
              badges: ["chat", "default"],
            }}
            selected
            tabIndex={0}
            onActivate={NOOP_ID}
            actions={COLLECTION_ROW_ACTIONS}
            leading={
              <ActionIcon aria-label="Default connection" variant="subtle" size="sm">
                <IconStar size={14} aria-hidden />
              </ActionIcon>
            }
          />
        </div>
        <div data-kitchen-collection-rows="60-cache-header">
          <Text size="xs" c="dimmed" mb={4}>
            60px cache group header
          </Text>
          <CacheHeader
            id="kitchen-demo"
            title="Anthropic cache"
            caption="session grouping"
            badge="3"
          />
        </div>
      </Stack>
    </Section>
  );
}

// -------------------------------------------------------------------- lorebook --

const LOREBOOK_SURFACE_ID = "dev:lorebook";
const LOREBOOK_BOOK_KEY = bookKeyOf("user", "7L7_Harbor");

const LOREBOOK_ENTRY_NAMES = [
  "Harbor",
  "Tide tables",
  "Gutter watch",
  "Salt trade",
  "Bell towers",
  "Fog banks",
  "Dock crews",
  "Customs house",
  "Kraken myths",
  "Night market",
  "Reservoir",
  "Smugglers",
] as const;

/** One deterministic fixture spec: every trigger kind is represented. */
function lorebookDemoSpec(index: number): LorebookSpec {
  const name = LOREBOOK_ENTRY_NAMES[index] ?? `Entry ${index + 1}`;
  return {
    description: `${name} - fixture entry ${index + 1}. The harbor district keeps its ledger here.`,
    enabled: index % 5 !== 4,
    on_turn_count: index % 4 === 1 ? index + 1 : 0,
    probability: index % 6 === 3 ? 40 : 0,
    transient: index % 7 === 6,
    scope: { chat: true, active_party: true },
    match: {
      keyword: { list: index % 3 === 0 ? ["harbor", "tide"] : [], fuzzy: true },
      score_match: { enabled: index % 2 === 0 },
    },
  };
}

const LOREBOOK_MAIN_ENTRIES: Record<string, LorebookSpec> = Object.fromEntries(
  LOREBOOK_ENTRY_NAMES.map((name, index) => [name, lorebookDemoSpec(index)]),
);

function lorebookSlice(start: number, end: number): Record<string, LorebookSpec> {
  return Object.fromEntries(Object.entries(LOREBOOK_MAIN_ENTRIES).slice(start, end));
}

const LOREBOOK_FIXTURE_BOOKS: readonly LorebookBook[] = [
  {
    type: "user",
    id: "7L7_Harbor",
    name: "7L7_Harbor",
    count: LOREBOOK_ENTRY_NAMES.length,
    entries: LOREBOOK_MAIN_ENTRIES,
  },
  { type: "universe", id: "Ashfall", name: "Ashfall", count: 4, entries: lorebookSlice(0, 4) },
  { type: "chat", id: "1", name: "Chat 1", count: 3, entries: lorebookSlice(4, 7) },
];

const EMPTY_ATTACHMENTS: LorebookView["attachments"] = {
  available: false,
  refs: [],
  options: [],
  busy: false,
  error: null,
};

/**
 * The real three-pane lorebook workspace over fixture data: a real `useDraft`
 * entry channel (`entityChannel`/`createChannel`), the real row projections, and
 * the real `ActionRegion`. Command handlers that would need the server are
 * inert; the editor, its dirty state, and Save all work on the fixture channel.
 */
function LorebookFixtureStage(): ReactElement {
  const [bookQuery, setBookQuery] = useState("");
  const [bookType, setBookType] = useState<LorebookType | null>(null);
  const [bookSort, setBookSort] = useState("name");
  const [entryQuery, setEntryQuery] = useState("");
  const [entryFilters, setEntryFilters] = useState<string[]>([]);
  const [entrySort, setEntrySort] = useState("name");
  const [selection, setSelection] = useState<string | null>(
    entryKeyOf(LOREBOOK_BOOK_KEY, LOREBOOK_ENTRY_NAMES[0]),
  );

  const parsedEntry = parseEntryKey(selection);
  const parsedBook =
    parsedEntry === null ? parseBookKey(selection) : parseBookKey(parsedEntry.bookKey);
  const selectedBookKey =
    parsedEntry !== null ? parsedEntry.bookKey : parsedBook === null ? null : selection;
  const entryName = parsedEntry?.name ?? null;
  const entryCreate = entryName === ENTRY_NEW;
  const selectedBook =
    LOREBOOK_FIXTURE_BOOKS.find((book) => bookKey(book) === selectedBookKey) ?? null;
  const entriesMap = bookEntries(selectedBook ?? undefined);
  const entryChannelId =
    entryName !== null && selectedBookKey !== null
      ? `${LOREBOOK_SURFACE_ID}#${selection}`
      : "";

  const channels: DraftChannel<unknown>[] = [];
  if (entryCreate && entryChannelId !== "") {
    channels.push(
      createChannel<LorebookEntryValue>({
        id: entryChannelId,
        empty: entryValueOf("", blankSpec()),
        write: async (next) => ({ value: next, token: "" }),
      }),
    );
  } else if (entryName !== null && entryChannelId !== "") {
    const spec = entriesMap[entryName];
    if (spec !== undefined) {
      channels.push(
        entityChannel<LorebookEntryValue>({
          id: entryChannelId,
          load: async () => ({ value: entryValueOf(entryName, spec), token: "dev" }),
          write: async (next) => ({ value: next, token: "dev" }),
        }),
      );
    }
  }
  const draft = useDraft(LOREBOOK_SURFACE_ID, channels, { title: "Lorebook fixture" });
  const actions = actionRegionProps(LOREBOOK_SURFACE_ID, draft, {
    saveModel: "draft",
    title: "Lorebook fixture",
  });

  // The open entry's rows follow the draft, exactly like the shipped surface.
  const openValue =
    entryChannelId === ""
      ? undefined
      : (draft.values[entryChannelId] as LorebookEntryValue | undefined);
  const liveEntryPairs =
    openValue === undefined || entryName === null || entryCreate
      ? Object.entries(entriesMap)
      : Object.entries(entriesMap).map(([name, spec]) =>
          name === entryName
            ? ([name, entrySpecOf(openValue)] as const)
            : ([name, spec] as const),
        );

  const allBookRows = bookRows(sortBooks(LOREBOOK_FIXTURE_BOOKS, bookSort), []);
  const visibleBooks = bookRows(
    sortBooks(filterBooks(LOREBOOK_FIXTURE_BOOKS, bookQuery, bookType), bookSort),
    [],
  );
  const allEntryRows = entryRows(liveEntryPairs);
  const visibleEntryRows = entryRows(
    sortEntries(filterEntries(liveEntryPairs, entryQuery, entryFilters), entrySort),
  );
  const book: SelectedBook | null =
    selectedBook === null || selectedBookKey === null
      ? null
      : {
          key: selectedBookKey,
          type: selectedBook.type,
          id: selectedBook.id,
          name: selectedBook.name,
          entries: entriesMap,
          badges: [TYPE_LABEL[selectedBook.type]],
        };

  const view: LorebookView = {
    surfaceId: LOREBOOK_SURFACE_ID,
    actions,
    draft,
    selection,
    books: allBookRows,
    bookRows: visibleBooks,
    booksLoading: false,
    booksError: null,
    bookQuery,
    bookType,
    bookSort,
    book,
    entries: allEntryRows,
    entryRows: visibleEntryRows,
    entriesLoading: false,
    entrySelection: entryName,
    entryCreate,
    entryChannelId,
    entryQuery,
    entryFilters,
    entrySort,
    hiddenByFilter:
      entryName !== null &&
      !entryCreate &&
      !visibleEntryRows.some((row) => row.name === entryName),
    attachments: EMPTY_ATTACHMENTS,
    onBookQuery: setBookQuery,
    onBookType: setBookType,
    onBookSort: setBookSort,
    onEntryQuery: setEntryQuery,
    onEntryFilters: setEntryFilters,
    onEntrySort: setEntrySort,
    onSelectBook: setSelection,
    onSelectEntry: (name) => {
      if (selectedBookKey === null) return;
      setSelection(entryKeyOf(selectedBookKey, name));
    },
    onBackToBooks: () => setSelection(null),
    onBackToEntries: () => setSelection(selectedBookKey),
    onCreateBook: NOOP_ID,
    onCreateEntry: () => {
      if (selectedBookKey === null) return;
      setSelection(entryKeyOf(selectedBookKey, ENTRY_NEW));
    },
    onReloadBooks: NOOP_ID,
    onReloadBook: NOOP_ID,
    onAttach: NOOP_ID,
    onDetach: NOOP_ID,
    // The open entry's switch is the draft field; any other row is a server
    // command, which this fixture leaves inert.
    onToggleEntry: (name, enabled) => {
      if (entryCreate || name !== entryName || entryChannelId === "") return;
      const current = draft.values[entryChannelId] as LorebookEntryValue | undefined;
      if (current !== undefined) {
        draft.setValue(entryChannelId, "", { ...current, enabled });
      }
    },
    onBulkFlip: async () => ({ ok: [], failed: [], cancelled: false }),
    onDuplicateEntry: NOOP_ID,
    onDeleteEntry: NOOP_ID,
    onExportBook: NOOP_ID,
    onClearBook: NOOP_ID,
  };

  return (
    <div
      data-kitchen-lorebook
      style={{
        width: 1040,
        maxWidth: "100%",
        height: 460,
        border: "1px solid var(--ui-border)",
        borderRadius: "var(--ui-radius-md)",
        overflow: "hidden",
      }}
    >
      <LorebookWorkspace view={view} />
    </div>
  );
}

function LorebookPanesSection(): ReactElement {
  return (
    <Section title="Lorebook panes">
      <Text size="xs" c="dimmed">
        The real three-pane lorebook workspace (books / entries / editor) at the production
        240/240/flex proportions, one scroll owner per pane. The editor is a live draft: edit an
        entry and its action region goes dirty; server commands (create/delete/book actions) are
        inert in the fixture.
      </Text>
      <div style={{ overflowX: "auto" }}>
        <LorebookFixtureStage />
      </div>
    </Section>
  );
}

// ---------------------------------------------------------------------- guided --

const GUIDED_DEMO_WIDTHS = [759, 760, 1100] as const;

// The same lazy edge the app uses (`guided/open.ts` -> `surfaces/bodies/guided`),
// so the dev page never statically pulls the window body into its chunk.
const GuidedWindowBody = lazy(async () => {
  const module = await import("../guided/window");
  return { default: module.GuidedWindow };
});

const GUIDED_HOST_SURFACE = "dev:guided";
const GUIDED_HOST_ENTITY = "fixture";
const GUIDED_HOST_KEY = `${GUIDED_HOST_SURFACE}#${GUIDED_HOST_ENTITY}`;

const GUIDED_REQUEST: GuidedOpenRequest = {
  hostSurfaceId: GUIDED_HOST_SURFACE,
  hostEntityKey: GUIDED_HOST_ENTITY,
  kind: "universe",
};

const GUIDED_CONTEXT_CARD: UniverseCard = {
  name: "7L7_Harbor",
  note: "Fixture host draft for the guided window body.",
  instructions: [{ name: "Tone", instructions: "Salt air and slow tides." }],
  post_instructions: [],
  scenarios: [{ name: "Arrival", first_messages: ["The harbor bells are ringing."] }],
  characters: [],
  lorebook: {},
};

/** One fixed-width guided window body; `initialWidth` is the measurement seam. */
function GuidedStage({ width }: { width: number }): ReactElement {
  return (
    <div
      data-kitchen-guided={width}
      data-kitchen-guided-layout={guidedLayoutFor(width)}
      style={{
        width,
        flex: "0 0 auto",
        height: 420,
        display: "flex",
        flexDirection: "column",
        border: "1px solid var(--ui-border)",
        borderRadius: "var(--ui-radius-md)",
        overflow: "hidden",
      }}
    >
      <Suspense
        fallback={
          <Text size="xs" c="dimmed" p="xs">
            Loading the guided window body...
          </Text>
        }
      >
        <GuidedWindowBody
          request={GUIDED_REQUEST}
          onClose={NOOP_ID}
          initialWidth={width}
        />
      </Suspense>
    </div>
  );
}

function GuidedSplitSection(): ReactElement {
  // The window body resolves its host binding by key; the fixture binds one so
  // the read-only host context renders and Finish is enabled by accepted results
  // only (there are none until Generate runs).
  useEffect(
    () =>
      registerGuidedHost({
        key: GUIDED_HOST_KEY,
        kind: "universe",
        context: { universe: GUIDED_CONTEXT_CARD },
        apply: NOOP_ID,
      }),
    [],
  );

  return (
    <Section title="Guided split">
      <Text size="xs" c="dimmed">
        The real guided window body at `guidedLayoutFor`'s thresholds: 759 stacked, 760 narrow,
        1100 wide. Each stage passes its width as `initialWidth`, because happy-dom reports no
        layout. Generation reads are the body's own; with no server they settle into the
        disconnected states.
      </Text>
      <div style={{ overflowX: "auto" }}>
        <Stack gap="sm">
          {GUIDED_DEMO_WIDTHS.map((width) => (
            <GuidedStage key={width} width={width} />
          ))}
        </Stack>
      </div>
    </Section>
  );
}

/** The four P4B/R3.3 stages in page order. */
export function P4BStages(): ReactElement {
  return (
    <>
      <CollectionsDemoSection />
      <CollectionRowsSection />
      <LorebookPanesSection />
      <GuidedSplitSection />
    </>
  );
}
