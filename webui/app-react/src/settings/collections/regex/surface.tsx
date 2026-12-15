// The regex settings collection (ui-collections-guided.md 6.4, 7.2, 8.1). Two
// rail sections, one list, one editor, one footer. One rule per draft: the row
// and the detail switch edit the same `enabled` field, and Save writes the whole
// set through the profile writer. Every other set change (delete, bulk
// enable/disable/delete, reorder, duplicate, import) is a command that writes the
// set once and adopts the reloaded profile token (plan 7.1).
//
// The loaded set lives in `rules.ts`'s per-surface cache because the channel
// factory is render-pure while a rule id must be assigned exactly once: the list
// row, the channel's load, and the command writes all read that one set.

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeEvent, ReactElement } from "react";
import { Button, Group, Stack, Text } from "@mantine/core";
import { modals } from "@mantine/modals";
import { IconArrowDown, IconChevronUp, IconTerminal2 } from "@tabler/icons-react";
import type { RegexRule, RegexRuleSet } from "../../../api/entities";
import { BULK_CAP } from "../../../collections/bulk";
import { CollectionDetail } from "../../../collections/collection-detail";
import { CollectionList } from "../../../collections/collection-list";
import type { CollectionRowData } from "../../../collections/collection-list";
import type { CollectionRowAction } from "../../../collections/collection-row";
import {
  CollectionRail,
  CollectionWorkspace,
} from "../../../collections/collection-workspace";
import type { CollectionRailSection } from "../../../collections/collection-workspace";
import { previousSelectionForNew } from "../../../collections/keys";
import type { CollectionSelection } from "../../../collections/selection";
import type { EntryKey } from "../../../collections/types";
import type { RegexSide } from "../../../collections/types";
import { ActionRegion } from "../../../editor/action-region";
import type { ActionRegionDestructive, ActionRegionProps } from "../../../editor/action-region";
import { requestLeave, requestSwitch } from "../../../editor/leave-guard";
import { EmptyStateBlock } from "../../../panels/state-blocks";
import { confirm } from "../../../shell/dialogs";
import { assertCanLeave } from "../../../shell/tabs/dirty-guard";
import type { CollectionSurfaceDef, CollectionSurfaceProps } from "../surface";
import { RegexRuleEditor } from "./editor";
import {
  exportRegexRules,
  importRegexRules,
} from "./import-export";
import type { RegexImportMode } from "./import-export";
import {
  REGEX_SORTS,
  REGEX_KIND,
  REGEX_NEW_ID,
  REGEX_ROW_HEIGHT,
  filterRegexRules,
  isRegexNewSelection,
  parseRegexRowId,
  parseRegexSelection,
  regexFilterChips,
  regexListSelection,
  regexRowId,
  regexSelectionFromList,
  regexSelectionKey,
  ruleBadges,
  ruleMeta,
  ruleTitle,
  sideLabel,
  sortRegexRules,
} from "./rows";
import type { ParsedRegexSelection, RegexSort } from "./rows";
import {
  REGEX_SIDES,
  adoptRegexToken,
  applyBulkRuleAction,
  copyRuleToOtherSide,
  duplicateRule,
  loadRegexRuleSet,
  moveRule,
  nextRuleSelection,
  regexChannelId,
  regexChannels,
  writeRegexRuleSet,
} from "./rules";
import type {
  RegexBulkAction,
  RegexRuleRef,
  RegexRuleSetEntry,
  RegexRuleValue,
} from "./rules";

const BAR_STYLE = { borderTop: "1px solid var(--ui-border)", padding: "var(--ui-space-1)" };

function messageOf(failure: unknown): string {
  if (failure instanceof Error && failure.message !== "") return failure.message;
  return "The regex rules could not be loaded.";
}

function railIcon(side: RegexSide): ReactElement {
  return side === "from_provider" ? (
    <IconArrowDown size={18} aria-hidden />
  ) : (
    <IconChevronUp size={18} aria-hidden />
  );
}

interface RegexBulkBarProps {
  count: number;
  busy: boolean;
  copy: string | null;
  deleteDisabled: boolean;
  onClear(): void;
  onAction(action: RegexBulkAction): void;
}

/** The list-bottom bulk bar: count, Clear, Enable, Disable, Delete. */
function RegexBulkBar({
  count,
  busy,
  copy,
  deleteDisabled,
  onClear,
  onAction,
}: RegexBulkBarProps): ReactElement {
  return (
    <Stack gap={4} data-ui-rx-bulk style={BAR_STYLE}>
      <Group gap="xs" wrap="nowrap">
        <Text size="xs" data-ui-bulk-count>
          {`${count} selected`}
        </Text>
        <Button size="compact-xs" variant="default" disabled={busy} onClick={onClear}>
          Clear
        </Button>
        <Button
          size="compact-xs"
          variant="default"
          disabled={busy || count === 0 || count > BULK_CAP}
          onClick={() => onAction("enable")}
          data-ui-rx-bulk-enable
        >
          Enable
        </Button>
        <Button
          size="compact-xs"
          variant="default"
          disabled={busy || count === 0 || count > BULK_CAP}
          onClick={() => onAction("disable")}
          data-ui-rx-bulk-disable
        >
          Disable
        </Button>
        <Button
          size="compact-xs"
          color="red"
          variant="light"
          disabled={busy || deleteDisabled}
          onClick={() => onAction("delete")}
          data-ui-rx-bulk-delete
        >
          Delete
        </Button>
      </Group>
      {count > BULK_CAP ? (
        <Text size="xs" c="dimmed" data-ui-bulk-cap>
          {`Select at most ${BULK_CAP} rules.`}
        </Text>
      ) : null}
      {copy === null ? null : (
        <Text size="xs" c={busy ? "dimmed" : "red"} role="status" data-ui-bulk-copy>
          {copy}
        </Text>
      )}
    </Stack>
  );
}

/** The replace/merge choice for one import file; the file is read after choice. */
function ImportModeDialog({
  filename,
  onChoose,
}: {
  filename: string;
  onChoose(mode: RegexImportMode): void;
}): ReactElement {
  return (
    <Stack gap="sm" data-ui-rx-import-dialog>
      <Text size="sm">{`Import ${filename} into the regex rules?`}</Text>
      <Text size="xs" c="dimmed">
        Replace removes every current rule. Merge appends the imported rules with fresh ids.
      </Text>
      <Group justify="flex-end" gap="sm">
        <Button variant="default" onClick={() => onChoose("merge")} data-ui-rx-merge>
          Merge
        </Button>
        <Button color="red" variant="light" onClick={() => onChoose("replace")} data-ui-rx-replace>
          Replace set
        </Button>
      </Group>
    </Stack>
  );
}

function RegexSurface({ ctx, draft, actions, selection, onSelect }: CollectionSurfaceProps): ReactElement {
  const { surfaceId } = ctx;
  const [entry, setEntry] = useState<RegexRuleSetEntry | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [activeSide, setActiveSide] = useState<RegexSide>("from_provider");
  const [query, setQuery] = useState("");
  const [filterIds, setFilterIds] = useState<string[]>([]);
  const [sort, setSort] = useState<RegexSort>("order");
  const [bulk, setBulk] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [bulkCopy, setBulkCopy] = useState<string | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const previousRef = useRef<CollectionSelection>(null);

  const reload = useCallback(async (): Promise<RegexRuleSetEntry | null> => {
    try {
      const next = await loadRegexRuleSet(surfaceId);
      setEntry(next);
      setListError(null);
      return next;
    } catch (failure) {
      setListError(messageOf(failure));
      return null;
    }
  }, [surfaceId]);

  useEffect(() => {
    void reload();
  }, [reload]);

  const parsed = parseRegexSelection(selection);
  const creating = isRegexNewSelection(selection);
  const channelId = parsed === null ? null : regexChannelId(surfaceId, parsed.side, parsed.id);
  const openValue =
    channelId === null ? undefined : (draft.values[channelId] as RegexRuleValue | undefined);

  // The open rule decides the visible section, so a selection is never invisible.
  useEffect(() => {
    if (parsed !== null) setActiveSide(parsed.side);
  }, [parsed?.side, parsed !== null]);

  const allRules: RegexRuleSet = entry?.set ?? {};
  const sideRules = allRules[activeSide] ?? [];
  const visibleRules = useMemo(
    () => sortRegexRules(filterRegexRules(sideRules, query, filterIds), activeSide, sort),
    [sideRules, query, filterIds, activeSide, sort],
  );
  const filters = useMemo(
    () => regexFilterChips(sideRules, activeSide, filterIds),
    [sideRules, activeSide, filterIds],
  );

  const commit = useCallback(
    (key: string | null) => {
      previousRef.current = previousSelectionForNew(
        selection === null ? null : (selection as EntryKey),
        key === null ? null : (key as EntryKey),
      );
      onSelect(key);
    },
    [selection, onSelect],
  );

  const select = useCallback(
    (key: string | null) => {
      if (key === null) {
        void (async () => {
          if (await assertCanLeave(surfaceId)) commit(null);
        })();
        return;
      }
      void requestSwitch(surfaceId, key, commit);
    },
    [surfaceId, commit],
  );

  const adoptToken = useCallback(
    (token: string) => {
      if (channelId === null) return;
      adoptRegexToken(surfaceId, channelId, token);
    },
    [channelId, surfaceId],
  );

  const applySet = useCallback(
    async (mutate: (set: RegexRuleSet) => RegexRuleSet | null): Promise<RegexRuleSetEntry | null> => {
      const next = await writeRegexRuleSet(surfaceId, mutate);
      if (next !== null) {
        setEntry(next);
        adoptToken(next.token);
      }
      return next;
    },
    [surfaceId, adoptToken],
  );

  const runSetAction = useCallback(
    (mutate: (set: RegexRuleSet) => RegexRuleSet | null) => {
      if (busy) return;
      setBusy(true);
      void (async () => {
        try {
          await applySet(mutate);
        } catch (failure) {
          setListError(messageOf(failure));
        } finally {
          setBusy(false);
        }
      })();
    },
    [busy, applySet],
  );

  const save = useCallback(() => {
    void draft.save().then(async (outcome) => {
      if (outcome !== "saved") return;
      await reload();
      if (!creating || channelId === null) return;
      const value = draft.values[channelId] as RegexRuleValue | undefined;
      const id = value?.rule.id;
      if (value === undefined || id === undefined) return;
      previousRef.current = null;
      setActiveSide(value.side);
      onSelect(regexSelectionKey(value.side, id));
    });
  }, [draft, creating, channelId, reload, onSelect]);

  const cancelCreate = useCallback(() => {
    const previous = previousRef.current;
    void requestLeave(surfaceId, () => {
      if (channelId !== null) draft.discard(channelId);
      previousRef.current = null;
      onSelect(previous);
    });
  }, [surfaceId, channelId, draft, onSelect]);

  const move = useCallback(
    (side: RegexSide, id: string, delta: number) => {
      if (sort !== "order") return;
      runSetAction((set) => moveRule(set, side, id, delta));
    },
    [sort, runSetAction],
  );

  const toggleEnabled = useCallback(
    (side: RegexSide, rule: RegexRule) => {
      const enabled = rule.enabled !== false;
      const isOpen = !creating && parsed !== null && parsed.side === side && parsed.id === rule.id;
      if (isOpen && channelId !== null) {
        draft.setValue(channelId, "rule.enabled", !enabled);
        return;
      }
      runSetAction((set) => ({
        ...set,
        [side]: (set[side] ?? []).map((candidate) =>
          candidate.id === rule.id ? { ...candidate, enabled: !enabled } : candidate,
        ),
      }));
    },
    [creating, parsed, channelId, draft, runSetAction],
  );

  const duplicate = useCallback(
    (side: RegexSide, id: string) => {
      if (busy) return;
      setBusy(true);
      void (async () => {
        try {
          const holder: { copy: { side: RegexSide; id: string } | null } = { copy: null };
          await applySet((set) => {
            const result = duplicateRule(set, side, id);
            if (result === null) return null;
            holder.copy = { side: result.side, id: result.id };
            return result.set;
          });
          if (holder.copy !== null) {
            setActiveSide(holder.copy.side);
            onSelect(regexSelectionKey(holder.copy.side, holder.copy.id));
          }
        } catch (failure) {
          setListError(messageOf(failure));
        } finally {
          setBusy(false);
        }
      })();
    },
    [busy, applySet, onSelect],
  );

  const copyOther = useCallback(
    (side: RegexSide, id: string) => {
      if (busy) return;
      setBusy(true);
      void (async () => {
        try {
          const holder: { copy: { side: RegexSide; id: string } | null } = { copy: null };
          await applySet((set) => {
            const result = copyRuleToOtherSide(set, side, id);
            if (result === null) return null;
            holder.copy = { side: result.side, id: result.id };
            return result.set;
          });
          if (holder.copy !== null) {
            setActiveSide(holder.copy.side);
            onSelect(regexSelectionKey(holder.copy.side, holder.copy.id));
          }
        } catch (failure) {
          setListError(messageOf(failure));
        } finally {
          setBusy(false);
        }
      })();
    },
    [busy, applySet, onSelect],
  );

  const deleteRule = useCallback(
    (side: RegexSide, id: string, next: string | null) => {
      if (busy) return;
      setBusy(true);
      void (async () => {
        try {
          await applySet((set) => ({
            ...set,
            [side]: (set[side] ?? []).filter((rule) => rule.id !== id),
          }));
          if (channelId !== null) draft.discard(channelId);
          setBulk((current) => current.filter((rowId) => rowId !== regexRowId(side, id)));
          onSelect(next);
        } catch (failure) {
          setListError(messageOf(failure));
        } finally {
          setBusy(false);
        }
      })();
    },
    [busy, applySet, channelId, draft, onSelect],
  );

  const askDelete = useCallback(
    (side: RegexSide, rule: RegexRule) => {
      const id = rule.id;
      if (id === undefined) return;
      const next = entry === null ? null : nextRuleSelection(entry.set, side, id);
      const open = () =>
        confirm({
          title: "Delete regex rule",
          destructive: true,
          confirmLabel: "Delete",
          body: `Delete "${ruleTitle(rule, side)}"? The rule is removed from the set when you confirm.`,
          onConfirm: () => deleteRule(side, id, next),
        });
      if (!draft.isDirty) {
        open();
        return;
      }
      void (async () => {
        if (await assertCanLeave(surfaceId)) open();
      })();
    },
    [entry, draft, deleteRule, surfaceId],
  );

  const toggleBulk = useCallback(
    (rowId: string) => {
      if (bulk.includes(rowId)) {
        setBulk((current) => current.filter((key) => key !== rowId));
        return;
      }
      void (async () => {
        if (!(await assertCanLeave(surfaceId))) return;
        setBulk((current) => [...current, rowId]);
      })();
    },
    [bulk, surfaceId],
  );

  const bulkRefs = useMemo(
    () =>
      bulk
        .map(parseRegexRowId)
        .filter((value): value is ParsedRegexSelection => value !== null)
        .map((value) => ({ side: value.side, id: value.id })),
    [bulk],
  );

  const runBulk = useCallback(
    (action: RegexBulkAction) => {
      if (busy || bulkRefs.length === 0) return;
      const refs: RegexRuleRef[] = bulkRefs;
      const run = () => {
        setBusy(true);
        setBulkCopy(null);
        void (async () => {
          try {
            const openNext =
              action === "delete" && parsed !== null && entry !== null
                ? nextRuleSelection(entry.set, parsed.side, parsed.id)
                : null;
            await applySet((set) => applyBulkRuleAction(set, action, refs));
            if (action === "delete") {
              setBulk([]);
              setBulkCopy(`Deleted ${refs.length} of ${refs.length} regex rules.`);
              if (
                parsed !== null &&
                refs.some((ref) => ref.side === parsed.side && ref.id === parsed.id)
              ) {
                if (channelId !== null) draft.discard(channelId);
                onSelect(openNext);
              }
            } else {
              setBulkCopy(`${action === "enable" ? "Enabled" : "Disabled"} ${refs.length} rules.`);
            }
          } catch (failure) {
            setBulkCopy(messageOf(failure));
          } finally {
            setBusy(false);
          }
        })();
      };
      if (action !== "delete") {
        run();
        return;
      }
      confirm({
        title: "Delete regex rules",
        destructive: true,
        confirmLabel: `Delete ${refs.length}`,
        body: `Delete ${refs.length} regex rules? They are removed from the set when you confirm.`,
        onConfirm: run,
      });
    },
    [busy, bulkRefs, parsed, entry, applySet, channelId, draft, onSelect],
  );

  const runImport = useCallback(
    (file: File, mode: RegexImportMode) => {
      void (async () => {
        try {
          const next = await importRegexRules(surfaceId, await file.text(), mode);
          if (next !== null) {
            setEntry(next);
            adoptToken(next.token);
            setListError(null);
            setBulkCopy(`Imported ${file.name}.`);
          }
        } catch (failure) {
          setListError(messageOf(failure));
        }
      })();
    },
    [surfaceId, adoptToken],
  );

  const chooseImport = useCallback(
    (file: File | null) => {
      if (file === null) return;
      const open = () => {
        let modalId = "";
        modalId = modals.open({
          title: "Import regex rules",
          centered: true,
          children: (
            <ImportModeDialog
              filename={file.name}
              onChoose={(mode) => {
                modals.close(modalId);
                runImport(file, mode);
              }}
            />
          ),
        });
      };
      if (!draft.isDirty) {
        open();
        return;
      }
      void (async () => {
        if (await assertCanLeave(surfaceId)) open();
      })();
    },
    [draft.isDirty, surfaceId, runImport],
  );

  const onFileChange = (event: ChangeEvent<HTMLInputElement>): void => {
    const file = event.currentTarget.files?.[0] ?? null;
    event.currentTarget.value = "";
    chooseImport(file);
  };

  const ruleActionsFor = (side: RegexSide, rule: RegexRule): CollectionRowAction[] => {
    const id = rule.id;
    if (id === undefined) return [];
    const isOpen = !creating && parsed !== null && parsed.side === side && parsed.id === id;
    const actions: CollectionRowAction[] = [
      {
        label: rule.enabled === false ? "Enable" : "Disable",
        onClick: () => toggleEnabled(side, rule),
      },
    ];
    if (sort === "order") {
      const rules = allRules[side] ?? [];
      const index = rules.findIndex((candidate) => candidate.id === id);
      if (index > 0) actions.push({ label: "Move up", onClick: () => move(side, id, -1) });
      if (index >= 0 && index < rules.length - 1) {
        actions.push({ label: "Move down", onClick: () => move(side, id, 1) });
      }
    }
    actions.push({ label: "Duplicate", onClick: () => duplicate(side, id) });
    actions.push({ label: "Copy to other section", onClick: () => copyOther(side, id) });
    actions.push({
      label: bulk.includes(regexRowId(side, id)) ? "Remove from bulk" : "Select for bulk",
      onClick: () => toggleBulk(regexRowId(side, id)),
    });
    if (isOpen) actions.push({ label: "Export rules", onClick: () => exportRules() });
    return actions;
  };

  const exportRules = useCallback(() => {
    if (entry === null) return;
    exportRegexRules(entry.set);
  }, [entry]);

  const railSections: CollectionRailSection[] = REGEX_SIDES.map((side) => ({
    id: side,
    label: sideLabel(side),
    icon: railIcon(side),
    count: (allRules[side] ?? []).length,
  }));

  const listRows: CollectionRowData[] = [
    {
      id: regexRowId(activeSide, REGEX_NEW_ID),
      title: "New regex rule",
      meta:
        sideRules.length === 0
          ? `No regex rules yet. Add a rule to rewrite saved text or patch the request.`
          : `A ${sideLabel(activeSide).toLowerCase()} rule.`,
    },
    ...visibleRules.map((rule) => {
      const id = rule.id ?? "";
      const data: CollectionRowData = {
        id: regexRowId(activeSide, id),
        title: ruleTitle(rule, activeSide),
        meta: ruleMeta(rule, activeSide),
        badges: ruleBadges(
          rule,
          draft.isDirty && !creating && parsed?.side === activeSide && parsed.id === id,
        ),
        actions: ruleActionsFor(activeSide, rule),
      };
      return data;
    }),
  ];

  const showBulkBar = bulk.length > 0 || bulkCopy !== null;
  const bulkNode = showBulkBar ? (
    <RegexBulkBar
      count={bulk.length}
      busy={busy}
      copy={bulkCopy}
      deleteDisabled={
        bulk.length === 0 ||
        bulk.length > BULK_CAP ||
        (draft.isDirty && parsed !== null && bulk.includes(regexRowId(parsed.side, parsed.id)))
      }
      onClear={() => {
        setBulk([]);
        setBulkCopy(null);
      }}
      onAction={runBulk}
    />
  ) : undefined;

  const openRule =
    parsed === null || creating
      ? undefined
      : (allRules[parsed.side] ?? []).find((rule) => rule.id === parsed.id);
  const openSide = parsed?.side ?? activeSide;

  const deleteAction: ActionRegionDestructive | undefined =
    parsed === null || creating || openRule === undefined
      ? undefined
      : {
          label: "Delete",
          disabled: busy,
          onClick: () => askDelete(parsed.side, openRule),
        };

  // Duplicate/Copy/Move/Export/Import are secondary commands inside the one
  // action region; Delete stays the destructive action. The gate matches the
  // old detail menu (a parsed rule that is not the create row).
  const commandsAvailable = parsed !== null && !creating;
  const secondary = commandsAvailable ? (
    <Group gap="xs" wrap="nowrap">
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={() => duplicate(parsed.side, parsed.id)}
        data-ui-secondary-command="duplicate"
      >
        Duplicate
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={() => copyOther(parsed.side, parsed.id)}
        data-ui-secondary-command="copy"
      >
        Copy to other section
      </Button>
      {sort === "order" ? (
        <>
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={() => move(parsed.side, parsed.id, -1)}
            data-ui-secondary-command="move-up"
          >
            Move up
          </Button>
          <Button
            size="compact-sm"
            variant="subtle"
            onClick={() => move(parsed.side, parsed.id, 1)}
            data-ui-secondary-command="move-down"
          >
            Move down
          </Button>
        </>
      ) : null}
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={exportRules}
        data-ui-secondary-command="export"
      >
        Export rules
      </Button>
      <Button
        size="compact-sm"
        variant="subtle"
        onClick={() => fileRef.current?.click()}
        data-ui-secondary-command="import"
      >
        Import rules
      </Button>
    </Group>
  ) : undefined;

  const footerProps: ActionRegionProps = {
    ...actions,
    onSave: save,
    ...(creating ? { onCancel: cancelCreate } : {}),
    ...(secondary === undefined ? {} : { secondary }),
    ...(deleteAction === undefined ? {} : { destructive: deleteAction }),
  };

  const detail =
    parsed === null ? (
      <CollectionDetail title="Regex rules" compact={false} selectionKey={null}>
        <Stack gap="sm">
          <EmptyStateBlock
            icon={<IconTerminal2 size={28} />}
            title="No regex rule selected"
            description="Add a rule to rewrite saved text or patch the request."
            action={
              <Group gap="xs">
                <Button
                  size="compact-sm"
                  onClick={() => select(regexSelectionKey(activeSide, REGEX_NEW_ID))}
                  data-ui-rx-add
                >
                  Add rule
                </Button>
                <Button
                  size="compact-sm"
                  variant="default"
                  disabled={entry === null}
                  onClick={() => fileRef.current?.click()}
                >
                  Import
                </Button>
                <Button
                  size="compact-sm"
                  variant="default"
                  disabled={entry === null}
                  onClick={exportRules}
                >
                  Export
                </Button>
              </Group>
            }
          />
        </Stack>
      </CollectionDetail>
    ) : (
      <CollectionDetail
        title={creating ? "New regex rule" : (openValue?.rule.name ?? openRule?.name ?? parsed.id)}
        badges={
          creating
            ? [sideLabel(parsed.side)]
            : [sideLabel(openSide), openRule?.enabled === false ? "off" : "on"]
        }
        compact={false}
        selectionKey={selection}
        footer={<ActionRegion {...footerProps} />}
      >
        <RegexRuleEditor draft={draft} channelId={channelId ?? ""} value={openValue} />
      </CollectionDetail>
    );

  return (
    <>
      <input
        ref={fileRef}
        type="file"
        accept=".json,application/json"
        hidden
        data-ui-rx-import-input
        onChange={onFileChange}
      />
      <CollectionWorkspace
        rail={
          <CollectionRail
            sections={railSections}
            activeId={activeSide}
            onSelect={(id) => {
              const side = REGEX_SIDES.find((candidate) => candidate === id);
              if (side !== undefined) {
                setActiveSide(side);
                setFilterIds([]);
              }
            }}
          />
        }
        list={
          <CollectionList
            kind={REGEX_KIND}
            rows={listRows}
            selection={regexListSelection(selection)}
            rowHeight={REGEX_ROW_HEIGHT}
            query={query}
            onQueryChange={setQuery}
            filters={filters}
            onFiltersChange={setFilterIds}
            sort={[...REGEX_SORTS]}
            sortId={sort}
            onSortChange={(id) => setSort(id as RegexSort)}
            totalCount={sideRules.length + 1}
            onAdd={() => select(regexSelectionKey(activeSide, REGEX_NEW_ID))}
            onSelect={(key) => {
              const next = regexSelectionFromList(key);
              if (next !== null) select(next);
            }}
            loading={entry === null}
            error={
              listError === null
                ? null
                : { message: listError, onRetry: () => void reload() }
            }
            {...(bulkNode === undefined ? {} : { bulk: bulkNode })}
          />
        }
        detail={detail}
        selection={selection}
        onBack={() => {
          select(null);
          return false;
        }}
        {...(showBulkBar && bulkNode !== undefined ? { bulk: bulkNode } : {})}
      />
    </>
  );
}

/** The regex collection declaration; the id is the settings tab id. */
export const surface: CollectionSurfaceDef = {
  id: "regex",
  title: "Regex rules",
  channels: (ctx, selection) => {
    const parsed = parseRegexSelection(selection);
    if (parsed === null) return [];
    return regexChannels(
      ctx.surfaceId,
      parsed.side,
      parsed.id,
      parsed.id === REGEX_NEW_ID,
    );
  },
  render: (props) => <RegexSurface {...props} />,
};
