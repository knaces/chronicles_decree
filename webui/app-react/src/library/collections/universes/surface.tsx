// Universe library surface (ui-collections-guided.md 6.7, 11.3). One
// `CollectionWorkspace`: list + one editor, one detail footer (`props.actions`),
// and the Test/Duplicate/Export commands in that footer's secondary slot plus a
// destructive Delete; all of them are omitted while the draft is dirty or the
// JSON is unparsed (A-20/RM-5). The editor reads the draft; a list reload never
// touches it. Guided launch buttons open the window; the binding inserts into
// this draft.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Alert, Button, Group, Text } from "@mantine/core";
import { IconBook2, IconSearch, IconSparkles } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  copyUniverse,
  deleteUniverse,
  listUniverses,
  type UniverseCard,
  type UniverseScenario,
} from "../../../api/entities";
import { apiJSON } from "../../../api/http";
import { CollectionDetail } from "../../../collections/collection-detail";
import { CollectionList } from "../../../collections/collection-list";
import type { CollectionRowData } from "../../../collections/collection-list";
import { CollectionWorkspace } from "../../../collections/collection-workspace";
import {
  nextSelectionAfterDelete,
  parseSelectionKey,
  selectionKey,
} from "../../../collections/selection";
import { displayName } from "../../../collections/identity";
import { ActionRegion } from "../../../editor/action-region";
import type { ActionRegionProps } from "../../../editor/action-region";
import { requestLeave, requestSwitch } from "../../../editor/leave-guard";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../../panels/state-blocks";
import { confirm } from "../../../shell/dialogs";
import { clearGuided } from "../../../guided/origin";
import { guidedLauncherAvailable, openGuided, useGuidedLauncherAvailable } from "../../../guided/open";
import type { GuidedKind } from "../../../guided/types";
import type { LibrarySurfaceDef, LibrarySurfaceProps } from "../../surface";
import { adoptUniverseToken, universeChannelId, universeChannels } from "./channel";
import { downloadBlob, downloadJson, fetchBlob } from "./download";
import { applyUniverseGuided, universeGuidedContext, useUniverseGuidedBinding } from "./guided";
import type { UniverseNotice } from "./editor";
import { UniverseEditor } from "./editor";
import { blankUniverseCard, errorMessage, parseCardJson, serializeCardJson } from "./payload";
import type { CardJsonText } from "./payload";
import { UNIVERSE_SORTS, universeFilters, universeListItems, visibleUniverseItems } from "./rows";
import { universeTestResult } from "./validation";

const LIST_KEY = ["library", "universes"] as const;

const EMPTY_JSON: CardJsonText = {
  instructions: "[]",
  post_instructions: "[]",
  scenarios: "[]",
};

/** The universe library surface render. */
export function UniverseSurface({
  ctx,
  draft,
  actions,
  selection,
  onSelect,
}: LibrarySurfaceProps): ReactElement {
  const queryClient = useQueryClient();
  const listQuery = useQuery({ queryKey: LIST_KEY, queryFn: listUniverses });
  const summaries = useMemo(() => listQuery.data ?? [], [listQuery.data]);
  const items = useMemo(() => universeListItems(summaries), [summaries]);
  const filters = useMemo(() => universeFilters(items), [items]);
  const tagPool = useMemo(() => {
    const pool = new Set<string>();
    for (const item of items) for (const tag of item.tags) pool.add(tag);
    return [...pool].sort();
  }, [items]);

  const [query, setQuery] = useState("");
  const [activeFilters, setActiveFilters] = useState<string[]>([]);
  const [sortId, setSortId] = useState("name-asc");
  const [notice, setNotice] = useState<UniverseNotice | null>(null);
  const [childBusy, setChildBusy] = useState(false);
  const [mode, setMode] = useState<"form" | "json">("form");
  const [jsonText, setJsonText] = useState<CardJsonText>(EMPTY_JSON);
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [guidedKind, setGuidedKind] = useState<GuidedKind>("universe");
  const selectedScenario = useRef(-1);
  const previousSelection = useRef<string | null>(null);
  const autoSelected = useRef(false);

  const parsed = selection === null ? null : parseSelectionKey(selection);
  const entityId = parsed !== null && parsed.kind === "universe" ? parsed.id : null;
  const isCreate = entityId === "new";
  const channelId = selection === null ? "" : universeChannelId(ctx.surfaceId, selection);
  const value =
    channelId === ""
      ? undefined
      : (draft.values[channelId] as UniverseCard | undefined);

  const visible = useMemo(
    () => visibleUniverseItems(items, query, activeFilters, sortId),
    [items, query, activeFilters, sortId],
  );

  const summary = useMemo(
    () => (value ? summaries.find((row) => row.name === value.name) : undefined),
    [summaries, value],
  );
  const existing = !isCreate && value !== undefined && value.name !== "";
  const canonName = existing && value ? value.name : null;
  const editableChildren = existing && summary?.source !== "template";

  // Entering create remembers the row Cancel returns to; every selection reset
  // also drops transient editor state (mode, JSON text, notices).
  useEffect(() => {
    if (selection !== null && !isCreate) previousSelection.current = selection;
    setMode("form");
    setJsonError(null);
    setNotice(null);
    setJsonText(EMPTY_JSON);
  }, [selection, isCreate]);

  // The Lit library selects the first card on a fresh load; do it once.
  useEffect(() => {
    if (autoSelected.current) return;
    if (selection !== null) {
      autoSelected.current = true;
      return;
    }
    if (items.length === 0) return;
    const first = [...items].sort((a, b) => a.title.localeCompare(b.title))[0];
    if (!first) return;
    autoSelected.current = true;
    onSelect(selectionKey("universe", first.id));
  }, [items, selection, onSelect]);

  // A keyboard Save goes straight through the controller, so the baseline is
  // the backstop that clears guided shades for every save path, not just the
  // footer wrapper below.
  useEffect(() => {
    if (draft.isDirty) return;
    if (draft.status !== "clean" && draft.status !== "saved") return;
    clearGuided(ctx.surfaceId);
  }, [draft.isDirty, draft.status, ctx.surfaceId]);

  const patchCard = (patch: Partial<UniverseCard>): void => {
    if (channelId === "") return;
    const current = draft.form.getValues()[channelId] as UniverseCard | undefined;
    if (!current) return;
    draft.setValue(channelId, "", { ...current, ...patch });
  };

  const select = (key: string | null): void => {
    if (key === null) {
      onSelect(null);
      return;
    }
    void requestSwitch(ctx.surfaceId, key, onSelect);
  };

  const add = (): void => select(selectionKey("universe", "new"));

  const changeMode = (next: "form" | "json"): void => {
    if (next === mode) return;
    if (next === "json") {
      if (value) setJsonText(serializeCardJson(value));
      setJsonError(null);
      setMode("json");
      return;
    }
    // A parsed edit already went into the draft; unparsed text keeps the user
    // here so Save is never silently short one array.
    if (jsonError !== null) return;
    setMode("form");
  };

  /**
   * JSON mode commits on every keystroke: parsed arrays go through the same
   * field paths the Form view writes, so the draft's own dirty verdict, Ctrl+S,
   * and the leave guard all see the edit. Unparsed text stays local.
   */
  const changeJsonText = (field: keyof CardJsonText, text: string): void => {
    const texts: CardJsonText = { ...jsonText, [field]: text };
    setJsonText(texts);
    let arrays: ReturnType<typeof parseCardJson>;
    try {
      arrays = parseCardJson(texts);
    } catch (error) {
      setJsonError(errorMessage(error));
      return;
    }
    setJsonError(null);
    if (channelId === "") return;
    draft.setValue(channelId, "instructions", arrays.instructions);
    draft.setValue(channelId, "post_instructions", arrays.post_instructions);
    draft.setValue(channelId, "scenarios", arrays.scenarios);
  };

  const handleSave = (): void => {
    if (channelId === "" || !value) return;
    if (jsonError !== null) return;
    void (async () => {
      const outcome = await draft.save();
      if (outcome !== "saved") return;
      clearGuided(ctx.surfaceId);
      setJsonError(null);
      await queryClient.invalidateQueries({ queryKey: LIST_KEY });
      const saved = draft.form.getInitialValues()[channelId] as UniverseCard | undefined;
      if (mode === "json" && saved) setJsonText(serializeCardJson(saved));
      if (isCreate && saved && saved.name !== "") {
        onSelect(selectionKey("universe", saved.name));
      }
    })();
  };

  const handleCancel = (): void => {
    void requestLeave(ctx.surfaceId, () => {
      draft.discard();
      clearGuided(ctx.surfaceId);
      setJsonError(null);
      setMode("form");
      if (isCreate) onSelect(previousSelection.current);
    });
  };

  const adoptCard = async (card: UniverseCard): Promise<void> => {
    if (channelId === "") return;
    adoptUniverseToken(channelId, card);
    const live = draft.form.getValues()[channelId] as UniverseCard | undefined;
    if (live) {
      draft.setValue(channelId, "", {
        ...live,
        characters: card.characters ?? [],
        images: card.images ?? [],
      });
    }
    await queryClient.invalidateQueries({ queryKey: LIST_KEY });
  };

  const launchGuided = (kind: GuidedKind, scenarioIndex?: number): void => {
    if (!guidedLauncherAvailable()) return;
    selectedScenario.current = scenarioIndex ?? -1;
    setGuidedKind(kind);
    openGuided({
      hostSurfaceId: ctx.surfaceId,
      hostEntityKey: entityId ?? "new",
      kind,
    });
  };

  // The scenario a Greetings launch targets; the binding's context carries it
  // so the inputs pane can show and reuse the row the button was pressed on.
  const targetedScenario = (): UniverseScenario | undefined => {
    if (guidedKind !== "greeting") return undefined;
    const index = selectedScenario.current;
    const scenarios = value?.scenarios ?? [];
    return index >= 0 && index < scenarios.length ? scenarios[index] : undefined;
  };

  useUniverseGuidedBinding({
    surfaceId: ctx.surfaceId,
    entityKey: entityId ?? "",
    kind: guidedKind,
    context: value ? universeGuidedContext(value, targetedScenario()) : {},
    enabled: entityId !== null && value !== undefined,
    apply: (result) => {
      if (channelId === "") return;
      applyUniverseGuided(
        {
          surfaceId: ctx.surfaceId,
          channelId,
          draft,
          card: () =>
            (draft.form.getValues()[channelId] as UniverseCard | undefined) ??
            value ??
            blankUniverseCard(),
          selectedScenario: () => selectedScenario.current,
        },
        result,
      );
    },
  });

  const refreshList = (): void => {
    void queryClient.invalidateQueries({ queryKey: LIST_KEY });
  };

  const testCard = (): void => {
    if (!value) return;
    setNotice({ tone: "info", message: universeTestResult(value, { existing: true }) });
  };

  const duplicateCard = (): void => {
    if (!canonName) return;
    void (async () => {
      try {
        const copy = await copyUniverse(canonName, "");
        refreshList();
        onSelect(selectionKey("universe", copy.name));
        setNotice({ tone: "info", message: `copied to ${displayName(copy.name)}` });
      } catch (error) {
        setNotice({ tone: "error", message: errorMessage(error) });
      }
    })();
  };

  const exportJson = (): void => {
    if (!canonName) return;
    void (async () => {
      try {
        const bundle = await apiJSON<unknown>(
          `/export?kind=universe&name=${encodeURIComponent(canonName)}`,
        );
        downloadJson(`chronicles-universe-${displayName(canonName)}.json`, bundle);
      } catch (error) {
        setNotice({ tone: "error", message: errorMessage(error) });
      }
    })();
  };

  const exportBundle = (): void => {
    if (!canonName) return;
    void (async () => {
      try {
        const blob = await fetchBlob(
          `/export/bundle?kind=universe&name=${encodeURIComponent(canonName)}`,
        );
        downloadBlob(`universe_${displayName(canonName)}.tar.zst`, blob);
      } catch (error) {
        setNotice({ tone: "error", message: errorMessage(error) });
      }
    })();
  };

  const removeCard = (): void => {
    if (!value || !canonName) return;
    const scenarios = value.scenarios?.length ?? 0;
    const characters = value.characters?.length ?? 0;
    confirm({
      title: "Delete universe",
      body: `Delete universe "${displayName(canonName)}"? This removes its folder (universe.json, assets) with ${scenarios} scenario${
        scenarios === 1 ? "" : "s"
      } and ${characters} character${characters === 1 ? "" : "s"}. Chats using it keep running without the card.`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () => {
        void (async () => {
          try {
            await deleteUniverse(canonName);
            clearGuided(ctx.surfaceId);
            refreshList();
            onSelect(nextSelectionAfterDelete(items, "universe", canonName));
            setNotice({ tone: "info", message: `deleted ${displayName(canonName)}` });
          } catch (error) {
            setNotice({ tone: "error", message: errorMessage(error) });
          }
        })();
      },
    });
  };

  // The commands live in the one action region, never the detail header: the
  // same gate the row menu had (saved card, clean draft, parsed JSON).
  const commandsAvailable =
    existing && !draft.isDirty && jsonError === null && value !== undefined;
  const secondary = commandsAvailable ? (
    <Group gap="xs" wrap="nowrap">
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={testCard}
        data-ui-secondary-command="test"
      >
        Test
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={duplicateCard}
        data-ui-secondary-command="duplicate"
      >
        Duplicate
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={exportJson}
        data-ui-secondary-command="export-json"
      >
        Export JSON
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={exportBundle}
        data-ui-secondary-command="export-bundle"
      >
        Export bundle
      </Button>
    </Group>
  ) : undefined;
  const destructive = commandsAvailable
    ? { label: "Delete", onClick: removeCard }
    : undefined;

  // Unparsed JSON is not in the draft, so the draft stays the only dirty owner;
  // the blocking error is what disables the primary until the text parses.
  const footerProps: ActionRegionProps = {
    ...actions,
    canSave: actions.canSave && jsonError === null && !childBusy,
    onSave: handleSave,
    onCancel: handleCancel,
    ...(secondary === undefined ? {} : { secondary }),
    ...(destructive === undefined ? {} : { destructive }),
  };

  const hiddenByFilter =
    selection !== null &&
    !isCreate &&
    entityId !== null &&
    !visible.some((item) => item.id === entityId);

  const filterActive = query.trim() !== "" || activeFilters.length > 0;
  const clearFilters = (): void => {
    setQuery("");
    setActiveFilters([]);
  };

  const emptyNode = filterActive ? (
    <EmptyStateBlock
      icon={<IconSearch size={28} />}
      title="No matches"
      description="Adjust the search or the filters."
      action={
        <Button size="compact-xs" variant="subtle" onClick={clearFilters}>
          Clear filters
        </Button>
      }
    />
  ) : (
    <EmptyStateBlock
      icon={<IconBook2 size={28} />}
      title="No universes yet"
      description="Create a universe to start a world."
      action={
        <Button size="compact-xs" onClick={add} data-ui-universe-empty-add>
          Add universe
        </Button>
      }
    />
  );

  const rows: CollectionRowData[] = visible.map((item) => ({
    id: item.id,
    title: item.title,
    meta: item.meta,
    badges: item.badges,
  }));

  const guidedAvailable = useGuidedLauncherAvailable();

  let detailBody: ReactElement;
  if (selection === null) {
    detailBody = (
      <EmptyStateBlock
        icon={<IconBook2 size={28} />}
        title="No universe selected"
        description="Select a universe or create one."
        action={
          <Button size="compact-xs" onClick={add}>
            Add universe
          </Button>
        }
      />
    );
  } else if (value === undefined) {
    detailBody =
      draft.loadError !== null ? (
        <ErrorBlock
          title="Could not load the universe"
          message={draft.loadError.message}
          retry={() => {
            void draft.reload();
          }}
        />
      ) : (
        <SkeletonBlock variant="panel" rows={4} label="Loading universe" />
      );
  } else {
    detailBody = (
      <>
        {notice ? (
          <Alert
            color={notice.tone === "error" ? "red" : "blue"}
            variant="light"
            mb="sm"
            data-ui-library-notice
          >
            {notice.message}
          </Alert>
        ) : null}
        {hiddenByFilter ? (
          <Alert color="yellow" variant="light" mb="sm" data-ui-selection-hidden>
            <Group gap="xs" wrap="nowrap">
              <Text size="xs" style={{ flex: "1 1 auto" }}>
                Selected universe is hidden by the current filters.
              </Text>
              <Button size="compact-xs" variant="subtle" onClick={clearFilters}>
                Show
              </Button>
            </Group>
          </Alert>
        ) : null}
        <UniverseEditor
          key={selection ?? "none"}
          value={value}
          patch={patchCard}
          draft={draft}
          channelId={channelId}
          surfaceId={ctx.surfaceId}
          existing={existing}
          canonName={canonName}
          editableChildren={editableChildren}
          {...(summary?.created === undefined ? {} : { created: summary.created })}
          tagOptions={tagPool}
          mode={mode}
          jsonText={jsonText}
          jsonError={jsonError}
          onModeChange={changeMode}
          onJsonTextChange={changeJsonText}
          guidedAvailable={guidedAvailable}
          onLaunchGuided={launchGuided}
          onCardAdopted={adoptCard}
          onBusyChange={setChildBusy}
          onNotice={setNotice}
        />
      </>
    );
  }

  const detailTitle =
    selection === null
      ? "Universes"
      : isCreate
        ? "New universe"
        : displayName(value?.name ?? entityId ?? "");
  const detailBadges =
    existing && summary
      ? [summary.source === "template" ? "template" : "user", ...(summary.tags ?? []).slice(0, 1)]
      : [];

  const listNode = (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <Group
        gap="xs"
        wrap="nowrap"
        data-ui-library-toolbar
        style={{
          flex: "0 0 auto",
          padding: "var(--ui-space-1) var(--ui-space-2)",
          borderBottom: "1px solid var(--ui-border)",
        }}
      >
        <Button
          size="compact-xs"
          variant="default"
          leftSection={<IconSparkles size={13} />}
          disabled={!guidedAvailable || selection === null}
          title={
            guidedAvailable
              ? selection === null
                ? "Open or create a draft first"
                : "Draft a universe with a chat model"
              : "Guided is unavailable"
          }
          onClick={() => launchGuided("universe")}
          data-ui-guided-draft
        >
          Guided draft
        </Button>
      </Group>
      <div style={{ flex: "1 1 auto", minHeight: 0 }}>
        <CollectionList
          kind="universe"
          rows={rows}
          selection={selection}
          rowHeight={64}
          query={query}
          onQueryChange={setQuery}
          filters={filters.map((chip) => ({
            ...chip,
            active: activeFilters.includes(chip.id),
          }))}
          onFiltersChange={setActiveFilters}
          sort={UNIVERSE_SORTS}
          sortId={sortId}
          onSortChange={setSortId}
          totalCount={items.length}
          onAdd={add}
          onSelect={select}
          empty={emptyNode}
          loading={listQuery.isPending}
          error={
            listQuery.isError
              ? {
                  message:
                    listQuery.error instanceof Error
                      ? listQuery.error.message
                      : "Could not load universes",
                  onRetry: () => {
                    void listQuery.refetch();
                  },
                }
              : null
          }
        />
      </div>
    </div>
  );

  const detailNode = (
    <CollectionDetail
      title={detailTitle}
      badges={detailBadges}
      compact={false}
      selectionKey={selection}
      footer={<ActionRegion {...footerProps} />}
    >
      {detailBody}
    </CollectionDetail>
  );

  return (
    <CollectionWorkspace
      selection={selection}
      list={listNode}
      detail={detailNode}
      onBack={() => undefined}
    />
  );
}

/** The universe library declaration (discovered by `library/registry.ts`). */
export const surface: LibrarySurfaceDef = {
  id: "universes",
  title: "Universes",
  channels: universeChannels,
  render: (props) => <UniverseSurface {...props} />,
};

