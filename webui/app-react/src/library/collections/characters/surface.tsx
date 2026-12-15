// Character library surface (ui-collections-guided.md 6.7, 11.3). One
// `CollectionWorkspace`: list + one editor, one detail footer (`props.actions`)
// with Export in its secondary slot and a destructive Delete, both omitted
// while the draft is dirty or the config JSON is unparsed (A-20/RM-5). The
// editor reads the draft; a list reload never touches it. Import selects the
// returned character id. Guided inserts into the open/create draft.

import { useEffect, useMemo, useRef, useState } from "react";
import type { ReactElement } from "react";
import { Alert, Button, Group, NativeSelect, Stack, Text } from "@mantine/core";
import { IconSearch, IconSparkles, IconUser } from "@tabler/icons-react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  deleteCharacter,
  getUniverse,
  importCharacter,
  listCharacters,
  listUniverses,
  primaryCharacterImage,
  removeCharacterImage,
  updateCharacterImage,
  uploadCharacterImage,
  type Character,
  type UniverseCard,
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
import type { LibrarySurfaceDef, LibrarySurfaceProps } from "../../surface";
import { Gallery } from "../universes/gallery";
import type { GalleryHandlers } from "../universes/gallery";
import { downloadBlob, downloadJson, fetchBlob } from "../universes/download";
import { errorMessage } from "../universes/payload";
import { adoptCharacterToken, characterChannelId, characterChannels } from "./channel";
import { applyCharacterGuided, characterGuidedContext, useCharacterGuidedBinding } from "./guided";
import { CharacterEditor } from "./editor";
import {
  CHARACTER_SORTS,
  characterFilters,
  characterListItems,
  characterSourceLabel,
  importUniverseOptions,
  visibleCharacterItems,
} from "./rows";

const LIST_KEY = ["library", "characters"] as const;
const UNIVERSES_KEY = ["library", "universes"] as const;

interface CharacterNotice {
  tone: "info" | "error";
  message: string;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The character library surface render. */
export function CharacterSurface({
  ctx,
  draft,
  actions,
  selection,
  onSelect,
}: LibrarySurfaceProps): ReactElement {
  const queryClient = useQueryClient();
  const listQuery = useQuery({ queryKey: LIST_KEY, queryFn: listCharacters });
  const universesQuery = useQuery({ queryKey: UNIVERSES_KEY, queryFn: listUniverses });
  const summaries = useMemo(() => listQuery.data ?? [], [listQuery.data]);
  const items = useMemo(() => characterListItems(summaries), [summaries]);
  const filters = useMemo(() => characterFilters(items), [items]);
  const tagPool = useMemo(() => {
    const pool = new Set<string>();
    for (const item of items) for (const tag of item.tags) pool.add(tag);
    return [...pool].sort();
  }, [items]);
  const universeOptions = useMemo(
    () => importUniverseOptions(universesQuery.data ?? []),
    [universesQuery.data],
  );

  const [query, setQuery] = useState("");
  const [activeFilters, setActiveFilters] = useState<string[]>([]);
  const [sortId, setSortId] = useState("name-asc");
  const [notice, setNotice] = useState<CharacterNotice | null>(null);
  const [galleryBusy, setGalleryBusy] = useState(false);
  const [configText, setConfigText] = useState("{}");
  const [configError, setConfigError] = useState<string | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [importUniverse, setImportUniverse] = useState("");
  const [importKey, setImportKey] = useState("");
  const [importCard, setImportCard] = useState<UniverseCard | null>(null);
  const [importBusy, setImportBusy] = useState(false);
  const lastConfig = useRef("");
  const previousSelection = useRef<string | null>(null);

  const parsed = selection === null ? null : parseSelectionKey(selection);
  const entityId = parsed !== null && parsed.kind === "character" ? parsed.id : null;
  const isCreate = entityId === "new";
  const channelId = selection === null ? "" : characterChannelId(ctx.surfaceId, selection);
  const value =
    channelId === "" ? undefined : (draft.values[channelId] as Character | undefined);
  const existing = !isCreate && value !== undefined && value.id > 0;

  const visible = useMemo(
    () => visibleCharacterItems(items, query, activeFilters, sortId),
    [items, query, activeFilters, sortId],
  );

  useEffect(() => {
    if (selection !== null && !isCreate) previousSelection.current = selection;
    setNotice(null);
    setConfigError(null);
    setConfigText("{}");
    lastConfig.current = "";
  }, [selection, isCreate]);

  // Seed the config text from a loaded sheet (or a guided insert) without
  // clobbering the user's own formatting: only an external config change resets.
  useEffect(() => {
    if (!value) return;
    const incoming = JSON.stringify(value.config ?? {});
    if (incoming === lastConfig.current) return;
    lastConfig.current = incoming;
    setConfigText(JSON.stringify(value.config ?? {}, null, 2));
    setConfigError(null);
  }, [value]);

  // Keyboard Save bypasses the footer wrapper; a clean baseline is the backstop
  // that clears guided shades for every save path.
  useEffect(() => {
    if (draft.isDirty) return;
    if (draft.status !== "clean" && draft.status !== "saved") return;
    clearGuided(ctx.surfaceId);
  }, [draft.isDirty, draft.status, ctx.surfaceId]);

  const patchCard = (patch: Partial<Character>): void => {
    if (channelId === "") return;
    const current = draft.form.getValues()[channelId] as Character | undefined;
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

  const add = (): void => select(selectionKey("character", "new"));

  const changeConfigText = (text: string): void => {
    setConfigText(text);
    try {
      const parsedValue: unknown = JSON.parse(text);
      if (!isRecord(parsedValue)) {
        setConfigError("config JSON must be an object");
        return;
      }
      lastConfig.current = JSON.stringify(parsedValue);
      setConfigError(null);
      patchCard({ config: parsedValue });
    } catch {
      setConfigError("config JSON is invalid");
    }
  };

  const handleSave = (): void => {
    if (channelId === "" || !value) return;
    if (configError !== null) return;
    try {
      const configValue: unknown = JSON.parse(configText.trim() === "" ? "{}" : configText);
      if (!isRecord(configValue)) {
        setConfigError("config JSON must be an object");
        return;
      }
      patchCard({ config: configValue });
    } catch {
      setConfigError("config JSON is invalid");
      return;
    }
    void (async () => {
      const outcome = await draft.save();
      if (outcome !== "saved") return;
      clearGuided(ctx.surfaceId);
      await queryClient.invalidateQueries({ queryKey: LIST_KEY });
      const saved = draft.form.getInitialValues()[channelId] as Character | undefined;
      if (isCreate && saved && saved.id > 0) {
        onSelect(selectionKey("character", String(saved.id)));
      }
    })();
  };

  const handleCancel = (): void => {
    void requestLeave(ctx.surfaceId, () => {
      draft.discard();
      clearGuided(ctx.surfaceId);
      setConfigError(null);
      if (isCreate) onSelect(previousSelection.current);
    });
  };

  const launchGuided = (): void => {
    if (!guidedLauncherAvailable()) return;
    openGuided({
      hostSurfaceId: ctx.surfaceId,
      hostEntityKey: entityId ?? "new",
      kind: "character",
    });
  };

  useCharacterGuidedBinding({
    surfaceId: ctx.surfaceId,
    entityKey: entityId ?? "",
    kind: "character",
    context: value ? characterGuidedContext(value) : {},
    enabled: entityId !== null && value !== undefined,
    apply: (result) => {
      if (channelId === "") return;
      applyCharacterGuided(
        {
          surfaceId: ctx.surfaceId,
          channelId,
          draft,
          character: () =>
            (draft.form.getValues()[channelId] as Character | undefined) ??
            value ??
            ({} as Character),
        },
        result,
      );
    },
  });

  const refreshList = (): void => {
    void queryClient.invalidateQueries({ queryKey: LIST_KEY });
  };

  const exportJson = (): void => {
    if (!value) return;
    void (async () => {
      try {
        const bundle = await apiJSON<unknown>(
          `/export?kind=character&name=${encodeURIComponent(value.name)}`,
        );
        downloadJson(`chronicles-character-${displayName(value.name)}.json`, bundle);
      } catch (error) {
        setNotice({ tone: "error", message: errorMessage(error) });
      }
    })();
  };

  const exportBundle = (): void => {
    if (!value) return;
    void (async () => {
      try {
        const blob = await fetchBlob(
          `/export/bundle?kind=character&name=${encodeURIComponent(value.name)}`,
        );
        downloadBlob(`character_${displayName(value.name)}.tar.zst`, blob);
      } catch (error) {
        setNotice({ tone: "error", message: errorMessage(error) });
      }
    })();
  };

  const removeCard = (): void => {
    if (!value || !existing) return;
    const id = value.id;
    const name = displayName(value.name);
    confirm({
      title: "Delete character",
      body: `Delete character "${name}"? Party and card references will dangle.`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () => {
        void (async () => {
          try {
            await deleteCharacter(id);
            clearGuided(ctx.surfaceId);
            refreshList();
            onSelect(nextSelectionAfterDelete(items, "character", String(id)));
            setNotice({ tone: "info", message: `deleted ${name}` });
          } catch (error) {
            setNotice({ tone: "error", message: errorMessage(error) });
          }
        })();
      },
    });
  };

  const galleryHandlers: GalleryHandlers | null =
    existing && value
      ? {
          upload: async (file, tags, note) => {
            setGalleryBusy(true);
            try {
              const saved = await uploadCharacterImage(value.id, file, tags, note);
              adoptCharacterToken(channelId, saved);
              patchCard({ images: saved.images ?? [] });
              refreshList();
            } catch (error) {
              setNotice({ tone: "error", message: errorMessage(error) });
            } finally {
              setGalleryBusy(false);
            }
          },
          update: async (file, tags, note) => {
            setGalleryBusy(true);
            try {
              const saved = await updateCharacterImage(value.id, file, tags, note);
              adoptCharacterToken(channelId, saved);
              patchCard({ images: saved.images ?? [] });
              refreshList();
            } catch (error) {
              setNotice({ tone: "error", message: errorMessage(error) });
            } finally {
              setGalleryBusy(false);
            }
          },
          remove: async (file) => {
            setGalleryBusy(true);
            try {
              const saved = await removeCharacterImage(value.id, file);
              adoptCharacterToken(channelId, saved);
              patchCard({ images: saved.images ?? [] });
              refreshList();
            } catch (error) {
              setNotice({ tone: "error", message: errorMessage(error) });
            } finally {
              setGalleryBusy(false);
            }
          },
          primary: async (file) => {
            setGalleryBusy(true);
            try {
              const saved = await primaryCharacterImage(value.id, file);
              adoptCharacterToken(channelId, saved);
              patchCard({ images: saved.images ?? [] });
              refreshList();
            } catch (error) {
              setNotice({ tone: "error", message: errorMessage(error) });
            } finally {
              setGalleryBusy(false);
            }
          },
        }
      : null;

  const chooseImportUniverse = (name: string): void => {
    setImportUniverse(name);
    setImportKey("");
    setImportCard(null);
    if (name === "") return;
    void (async () => {
      try {
        const card = await getUniverse(name);
        setImportCard(card);
        setImportKey(card.characters?.[0]?.key ?? "");
      } catch (error) {
        setNotice({ tone: "error", message: errorMessage(error) });
      }
    })();
  };

  const runImport = (): void => {
    if (importUniverse === "" || importKey === "") return;
    setImportBusy(true);
    void (async () => {
      try {
        const imported = await importCharacter(importUniverse, importKey);
        refreshList();
        onSelect(selectionKey("character", String(imported.id)));
        setImportOpen(false);
        setNotice({ tone: "info", message: `imported ${displayName(imported.name)}` });
      } catch (error) {
        setNotice({ tone: "error", message: errorMessage(error) });
      } finally {
        setImportBusy(false);
      }
    })();
  };

  const commandsAvailable = existing && !draft.isDirty && configError === null;
  const secondary = commandsAvailable ? (
    <Group gap="xs" wrap="nowrap">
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

  const footerProps: ActionRegionProps = {
    ...actions,
    canSave: actions.canSave && !galleryBusy && !importBusy && configError === null,
    onSave: handleSave,
    onCancel: handleCancel,
    ...(secondary === undefined ? {} : { secondary }),
    ...(destructive === undefined ? {} : { destructive }),
  };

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
      icon={<IconUser size={28} />}
      title="No characters yet"
      description="Create a character or import one from a universe."
      action={
        <Group gap="xs">
          <Button size="compact-xs" onClick={add}>
            Add character
          </Button>
          <Button size="compact-xs" variant="default" onClick={() => setImportOpen(true)}>
            Import
          </Button>
        </Group>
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
        icon={<IconUser size={28} />}
        title="No character selected"
        description="Select a character, create one, or import a universe card."
        action={
          <Group gap="xs">
            <Button size="compact-xs" onClick={add}>
              Add character
            </Button>
            <Button size="compact-xs" variant="default" onClick={() => setImportOpen(true)}>
              Import
            </Button>
          </Group>
        }
      />
    );
  } else if (value === undefined) {
    detailBody =
      draft.loadError !== null ? (
        <ErrorBlock
          title="Could not load the character"
          message={draft.loadError.message}
          retry={() => {
            void draft.reload();
          }}
        />
      ) : (
        <SkeletonBlock variant="panel" rows={4} label="Loading character" />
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
        {Object.values(draft.fieldErrors[channelId] ?? {}).length > 0 ? (
          <Alert color="yellow" variant="light" mb="sm" data-ui-character-invalid>
            <Text size="xs">
              {Object.values(draft.fieldErrors[channelId] ?? {}).join(" ")}
            </Text>
          </Alert>
        ) : null}
        <CharacterEditor
          key={selection ?? "none"}
          value={value}
          existing={existing}
          tagOptions={tagPool}
          onChange={(next) => draft.setValue(channelId, "", next)}
          markers={{ draft, channelId, surfaceId: ctx.surfaceId }}
          gallery={
            existing && value ? (
              <Gallery
                images={value.images ?? []}
                url={(file) => `/characters/${value.id}/images/${encodeURIComponent(file)}`}
                handlers={galleryHandlers}
                busy={galleryBusy}
                disabledReason="Tagged gallery for expressions and states; the first asset is the default avatar."
              />
            ) : null
          }
          configText={configText}
          configError={configError}
          onConfigTextChange={changeConfigText}
        />
      </>
    );
  }

  const importPanel = importOpen ? (
    <Stack
      gap="xs"
      mb="sm"
      data-ui-import-panel
      style={{
        border: "1px solid var(--ui-border)",
        borderRadius: "var(--ui-radius-sm)",
        padding: "var(--ui-space-2)",
      }}
    >
      <Group gap="xs" wrap="nowrap">
        <Text size="xs" fw={600} style={{ flex: "1 1 auto" }}>
          Import from universe
        </Text>
        <Button size="compact-xs" variant="subtle" onClick={() => setImportOpen(false)}>
          Close
        </Button>
      </Group>
      <NativeSelect
        size="xs"
        label="Universe"
        data={[
          { value: "", label: "select universe" },
          ...universeOptions.map((option) => ({ value: option.id, label: option.title })),
        ]}
        value={importUniverse}
        onChange={(event) => chooseImportUniverse(event.currentTarget.value)}
        data-ui-import-universe
      />
      <NativeSelect
        size="xs"
        label="Character"
        data={[
          { value: "", label: "select character" },
          ...(importCard?.characters ?? []).map((card) => ({
            value: card.key,
            label: displayName(card.name),
          })),
        ]}
        value={importKey}
        disabled={(importCard?.characters?.length ?? 0) === 0}
        onChange={(event) => setImportKey(event.currentTarget.value)}
        data-ui-import-character
      />
      <Group justify="flex-end">
        <Button
          size="compact-xs"
          disabled={importUniverse === "" || importKey === "" || importBusy}
          loading={importBusy}
          onClick={runImport}
          data-ui-import-run
        >
          Import
        </Button>
      </Group>
    </Stack>
  ) : null;

  const detailTitle =
    selection === null
      ? "Characters"
      : isCreate
        ? "New character"
        : displayName(value?.name ?? entityId ?? "");
  const detailBadges =
    existing && value
      ? [characterSourceLabel(value.source), value.persona === true ? "persona" : "NPC"]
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
                : "Draft a character with a chat model"
              : "Guided is unavailable"
          }
          onClick={launchGuided}
          data-ui-guided-draft
        >
          Guided draft
        </Button>
        <Button
          size="compact-xs"
          variant="default"
          onClick={() => setImportOpen(true)}
          data-ui-import-open
        >
          Import
        </Button>
      </Group>
      <div style={{ flex: "1 1 auto", minHeight: 0 }}>
        <CollectionList
          kind="character"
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
          sort={CHARACTER_SORTS}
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
                      : "Could not load characters",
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
      {importPanel}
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

/** The character library declaration (discovered by `library/registry.ts`). */
export const surface: LibrarySurfaceDef = {
  id: "characters",
  title: "Characters",
  channels: characterChannels,
  render: (props) => <CharacterSurface {...props} />,
};


