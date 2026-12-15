// The entry editor (ui-collections-guided.md 6.5). The editor pane is a
// `CollectionDetail`: header (name, badges, compact Back), body (the one form),
// and the footer slot carrying the surface's one ActionRegion. The body is the
// editor region's single scroll owner.
//
// Form rules:
// - Existing entry names are immutable (rename = duplicate); the create row's
//   name is editable.
// - Every control writes the whole channel value through one `setSpec`/patch
//   helper, so a matcher edit rewrites the canonical nested `match` block and
//   never leaves a half-updated field path.
// - Compression is a preview command (`POST /lorebook/entry/compress/preview`);
//   only "Use" writes `compressed` into the draft.
// - No entry selected: the footer drops to command mode, so the pane has no Save
//   (the host has no entry channel to save).

import { useState } from "react";
import type { CSSProperties, ReactElement } from "react";
import {
  Alert,
  Badge,
  Button,
  Checkbox,
  Group,
  NumberInput,
  Select,
  Stack,
  Switch,
  TagsInput,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { IconBook, IconPlus } from "@tabler/icons-react";
import { compressPreview } from "../../../api/entities";
import type { LorebookBM25, LorebookMatch, LorebookScoreMatch, LorebookSpec, LorebookVector } from "../../../api/entities";
import type { ActionRegionProps } from "../../../editor/action-region";
import { ActionRegion } from "../../../editor/action-region";
import { CollectionDetail } from "../../../collections/collection-detail";
import { ChangeMarker, useFieldChanged } from "../../shared/change-marker";
import { EmptyStateBlock, ErrorBlock, SkeletonBlock } from "../../../panels/state-blocks";
import { bookLabel } from "./rows";
import {
  cadenceCount,
  cadenceMode,
  canonicalScore,
  keywordBlock,
  lorebookMatch,
  lorebookTriggerSummary,
  withBM25,
  withMatch,
  withScope,
  withVector,
} from "./spec";
import type { CadenceMode, LorebookEntryValue } from "./spec";
import type { LorebookView } from "./workspace";

const FIELD_GRID: CSSProperties = {
  display: "grid",
  // Two columns need 2*252 + gap; below ~520px the grid is one column.
  gridTemplateColumns: "repeat(auto-fit, minmax(252px, 1fr))",
  gap: "var(--ui-space-3)",
  minWidth: 0,
};

const TURN_TYPES = [
  { value: "user", label: "user" },
  { value: "universe", label: "universe" },
  { value: "any", label: "any" },
];

const CADENCE_OPTIONS = [
  { value: "off", label: "off" },
  { value: "every", label: "every turn" },
  { value: "custom", label: "every N turns" },
];

function numberOrUndefined(value: number | string): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** The entry form's draft, channel, value, and create flag. */
export interface EntryFormProps {
  draft: LorebookView["draft"];
  channelId: string;
  value: LorebookEntryValue;
  create: boolean;
}

/** One lorebook entry form: identity, text, compression, triggers, placement. */
export function EntryForm({ draft, channelId, value, create }: EntryFormProps): ReactElement {
  const descriptionChanged = useFieldChanged(draft, channelId, "description");
  const matchChanged = useFieldChanged(draft, channelId, "match");
  const scopeChanged = useFieldChanged(draft, channelId, "scope");

  const [rate, setRate] = useState(0.65);
  const [preview, setPreview] = useState("");
  const [previewBusy, setPreviewBusy] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);

  const setSpec = (patch: Partial<LorebookSpec>): void => {
    draft.setValue(channelId, "", { ...value, ...patch });
  };
  const setName = (next: string): void => {
    draft.setValue(channelId, "", { ...value, name: next });
  };
  const setMatch = (patch: Partial<LorebookMatch>): void => {
    draft.setValue(channelId, "", withMatch(value, patch));
  };
  const setKeyword = (patch: Partial<{ list: string[]; fuzzy: boolean }>): void => {
    setMatch({ keyword: { ...keywordBlock(value), ...patch } });
  };
  const setScore = (patch: Partial<LorebookScoreMatch>): void => {
    const current = lorebookMatch(value).score_match;
    setMatch({ score_match: canonicalScore({ enabled: true, ...current, ...patch }) });
  };
  const setBM25 = (patch: Partial<LorebookBM25>): void => {
    draft.setValue(channelId, "", withBM25(value, patch));
  };
  const setVector = (patch: Partial<LorebookVector>): void => {
    draft.setValue(channelId, "", withVector(value, patch));
  };

  const match = lorebookMatch(value);
  const keyword = keywordBlock(value);
  const score = match.score_match ?? {};
  const bm25 = score.BM25 ?? {};
  const vector = score.vector ?? {};
  const scope = value.scope ?? {};
  const cadence = cadenceMode(value);
  const summary = lorebookTriggerSummary(value);
  const enabled = value.enabled !== false;
  const fields = draft.fieldErrors[channelId] ?? {};

  const runPreview = (): void => {
    const text = value.description.trim();
    if (text === "") {
      setPreviewError("description is empty");
      return;
    }
    setPreviewBusy(true);
    setPreviewError(null);
    void compressPreview(text, rate)
      .then((result) => setPreview(result.compressed))
      .catch((error: unknown) => {
        setPreviewError(error instanceof Error ? error.message : "The preview failed.");
      })
      .finally(() => setPreviewBusy(false));
  };

  return (
    <Stack gap="md" data-ui-lorebook-entry-editor>
      <div style={FIELD_GRID}>
        <TextInput
          label="name"
          size="xs"
          value={value.name}
          disabled={!create}
          placeholder="entry name"
          onChange={(event) => setName(event.currentTarget.value)}
          error={fields.name}
          data-ui-lorebook-entry-name
        />
        <Group gap="md" align="center" pt="md">
          <Switch
            size="xs"
            label="enabled"
            checked={enabled}
            onChange={(event) => setSpec({ enabled: event.currentTarget.checked })}
            data-ui-lorebook-entry-enabled
          />
          <Checkbox
            size="xs"
            label="transient"
            checked={value.transient === true}
            onChange={(event) => setSpec({ transient: event.currentTarget.checked })}
            data-ui-lorebook-entry-transient
          />
          <Checkbox
            size="xs"
            label="ignore budget"
            checked={value.ignore_budget === true}
            onChange={(event) => setSpec({ ignore_budget: event.currentTarget.checked })}
            data-ui-lorebook-entry-ignore-budget
          />
        </Group>
      </div>

      <Group gap={4} wrap="nowrap" align="stretch" style={{ minWidth: 0 }}>
        <ChangeMarker changed={descriptionChanged} />
        <Textarea
          label="description"
          minRows={6}
          autosize
          error={fields.description}
          style={{ flex: "1 1 auto", minWidth: 0 }}
          value={value.description}
          onChange={(event) => setSpec({ description: event.currentTarget.value })}
          data-ui-lorebook-entry-description
        />
      </Group>

      <details data-ui-lorebook-compression open={value.compressed !== undefined && value.compressed !== ""}>
        <summary style={{ cursor: "pointer" }}>
          <Text span size="sm" fw={600}>
            compressed rendering
          </Text>
          {value.compressed ? (
            <Badge size="xs" variant="light" ml={6} data-ui-lorebook-compressed-active>
              active
            </Badge>
          ) : null}
        </summary>
        <Stack gap="xs" pt="xs">
          <Text size="xs" c="dimmed">
            Shorter text used in the prompt; trigger matching still reads the description.
          </Text>
          <Textarea
            minRows={3}
            autosize
            label="compressed text"
            value={value.compressed ?? ""}
            onChange={(event) => setSpec({ compressed: event.currentTarget.value })}
            data-ui-lorebook-compressed
          />
          <Group gap="xs" align="flex-end">
            <NumberInput
              label="rate"
              size="xs"
              min={0.1}
              max={0.9}
              step={0.05}
              decimalScale={2}
              value={rate}
              onChange={(next) => {
                const parsed = typeof next === "number" ? next : Number(next);
                if (Number.isFinite(parsed) && parsed > 0) setRate(parsed);
              }}
              w={90}
              data-ui-lorebook-compress-rate
            />
            <Button
              size="compact-xs"
              variant="default"
              loading={previewBusy}
              onClick={runPreview}
              data-ui-lorebook-compress-preview
            >
              compress preview
            </Button>
            <Button
              size="compact-xs"
              variant="light"
              disabled={preview === ""}
              onClick={() => {
                setSpec({
                  compressed: preview,
                  compressed_at: Math.floor(Date.now() / 1000),
                  compressed_model: "preview",
                });
                setPreview("");
              }}
              data-ui-lorebook-compress-use
            >
              use
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={preview === ""}
              onClick={() => setPreview("")}
              data-ui-lorebook-compress-discard
            >
              clear preview
            </Button>
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={!value.compressed}
              onClick={() => {
                setSpec({ compressed: "", compressed_at: 0, compressed_model: "" });
                setPreview("");
              }}
              data-ui-lorebook-compress-clear
            >
              clear compression
            </Button>
          </Group>
          {preview === "" ? null : (
            <Alert variant="light" color="gray" title="Preview (not saved)" data-ui-lorebook-compress-candidate>
              <Text size="xs" style={{ whiteSpace: "pre-wrap" }}>
                {preview}
              </Text>
            </Alert>
          )}
          {previewError === null ? null : (
            <Text size="xs" c="red" role="alert" data-ui-lorebook-compress-error>
              {previewError}
            </Text>
          )}
        </Stack>
      </details>

      <details data-ui-lorebook-triggers open>
        <summary style={{ cursor: "pointer" }}>
          <Text span size="sm" fw={600}>
            triggers
          </Text>
          {matchChanged ? <ChangeMarker changed guided={false} /> : null}
          <Text span size="xs" c="dimmed" ml={6} data-ui-lorebook-trigger-summary>
            {enabled ? summary.join(" · ") : "disabled"}
          </Text>
        </summary>
        <Stack gap="sm" pt="xs">
          <Text size="xs" c="dimmed">
            Trigger methods OR in priority order: turn cadence, keyword search, score match,
            probability.
          </Text>
          <div style={FIELD_GRID}>
            <Select
              label="cadence"
              size="xs"
              data={CADENCE_OPTIONS}
              allowDeselect={false}
              value={cadence}
              onChange={(next) => {
                if (next === null) return;
                setSpec({
                  on_turn_count: cadenceCount(next as CadenceMode, value.on_turn_count),
                });
              }}
              data-ui-lorebook-entry-cadence
            />
            {cadence === "custom" ? (
              <NumberInput
                label="N (every N turns)"
                size="xs"
                min={2}
                value={value.on_turn_count ?? 2}
                onChange={(next) => setSpec({ on_turn_count: numberOrUndefined(next) })}
                data-ui-lorebook-entry-turns
              />
            ) : null}
          </div>
          <TagsInput
            label="keywords"
            size="xs"
            placeholder="add a keyword"
            value={keyword.list}
            onChange={(list) => setKeyword({ list })}
            data-ui-lorebook-entry-keywords
          />
          <Group gap="md">
            <Checkbox
              size="xs"
              label="fuzzy keywords"
              checked={keyword.fuzzy}
              onChange={(event) => setKeyword({ fuzzy: event.currentTarget.checked })}
              data-ui-lorebook-entry-fuzzy
            />
            <NumberInput
              label="match turns"
              size="xs"
              min={0}
              value={match.match_turns ?? 4}
              onChange={(next) => setMatch({ match_turns: numberOrUndefined(next) })}
              w={120}
              data-ui-lorebook-entry-match-turns
            />
            <NumberInput
              label="token window"
              size="xs"
              min={0}
              value={match.match_token_window ?? 2000}
              onChange={(next) => setMatch({ match_token_window: numberOrUndefined(next) })}
              w={140}
              data-ui-lorebook-entry-token-window
            />
          </Group>
          <Group gap="md" align="flex-end">
            <Checkbox
              size="xs"
              label="score match"
              checked={score.enabled !== false}
              onChange={(event) => setScore({ enabled: event.currentTarget.checked })}
              data-ui-lorebook-entry-score
            />
            <NumberInput
              label="BM25 k"
              size="xs"
              step={0.1}
              decimalScale={2}
              value={bm25.k ?? 1.2}
              onChange={(next) => setBM25({ k: numberOrUndefined(next) })}
              w={100}
              data-ui-lorebook-entry-bm25-k
            />
            <NumberInput
              label="BM25 b"
              size="xs"
              step={0.1}
              decimalScale={2}
              value={bm25.b ?? 0.4}
              onChange={(next) => setBM25({ b: numberOrUndefined(next) })}
              w={100}
              data-ui-lorebook-entry-bm25-b
            />
            <NumberInput
              label="BM25 top K"
              size="xs"
              min={1}
              value={bm25.tk ?? 4}
              onChange={(next) => setBM25({ tk: numberOrUndefined(next) })}
              w={110}
              data-ui-lorebook-entry-bm25-tk
            />
            <NumberInput
              label="RRF k"
              size="xs"
              min={1}
              value={vector.k ?? 60}
              onChange={(next) => setVector({ k: numberOrUndefined(next) })}
              w={100}
              data-ui-lorebook-entry-rrf
            />
          </Group>
          <Group gap="md" align="flex-end">
            <NumberInput
              label="vector similarity threshold"
              size="xs"
              min={0}
              max={1}
              step={0.05}
              decimalScale={2}
              value={vector.st ?? 0.7}
              onChange={(next) => setVector({ st: numberOrUndefined(next) })}
              w={220}
              data-ui-lorebook-entry-vector-st
            />
            <NumberInput
              label="vector max results"
              size="xs"
              min={1}
              value={vector.tk ?? 8}
              onChange={(next) => setVector({ tk: numberOrUndefined(next) })}
              w={170}
              data-ui-lorebook-entry-vector-tk
            />
          </Group>
          <NumberInput
            label="chance (0-100)"
            size="xs"
            min={0}
            max={100}
            value={value.probability ?? ""}
            onChange={(next) => setSpec({ probability: numberOrUndefined(next) })}
            error={fields.probability}
            w={180}
            data-ui-lorebook-entry-probability
          />
        </Stack>
      </details>

      <details data-ui-lorebook-placement>
        <summary style={{ cursor: "pointer" }}>
          <Text span size="sm" fw={600}>
            placement &amp; scope
          </Text>
          {scopeChanged ? <ChangeMarker changed guided={false} /> : null}
        </summary>
        <Stack gap="sm" pt="xs">
          <div style={FIELD_GRID}>
            <Select
              label="turn type"
              size="xs"
              data={TURN_TYPES}
              allowDeselect={false}
              value={value.turn_type ?? "user"}
              onChange={(next) => {
                if (next === null) return;
                setSpec({ turn_type: next as "user" | "universe" | "any" });
              }}
              data-ui-lorebook-entry-turn-type
            />
            <NumberInput
              label="priority"
              size="xs"
              value={value.priority ?? 1000}
              onChange={(next) => setSpec({ priority: numberOrUndefined(next) })}
              data-ui-lorebook-entry-priority
            />
          </div>
          <Group gap="md" wrap="wrap">
            <Checkbox
              size="xs"
              label="chat"
              checked={scope.chat !== false}
              onChange={(event) =>
                draft.setValue(
                  channelId,
                  "",
                  withScope(value, { chat: event.currentTarget.checked }),
                )
              }
              data-ui-lorebook-entry-scope-chat
            />
            <Checkbox
              size="xs"
              label="instructions"
              checked={scope.instructions === true}
              onChange={(event) =>
                draft.setValue(
                  channelId,
                  "",
                  withScope(value, { instructions: event.currentTarget.checked }),
                )
              }
              data-ui-lorebook-entry-scope-instructions
            />
            <Checkbox
              size="xs"
              label="active party"
              checked={scope.active_party !== false}
              onChange={(event) =>
                draft.setValue(
                  channelId,
                  "",
                  withScope(value, { active_party: event.currentTarget.checked }),
                )
              }
              data-ui-lorebook-entry-scope-party
            />
            <Checkbox
              size="xs"
              label="lorebooks"
              checked={scope.lorebooks === true}
              onChange={(event) =>
                draft.setValue(
                  channelId,
                  "",
                  withScope(value, { lorebooks: event.currentTarget.checked }),
                )
              }
              data-ui-lorebook-entry-scope-lorebooks
            />
          </Group>
          <div style={FIELD_GRID}>
            <NumberInput
              label="recursion max"
              size="xs"
              min={0}
              value={scope.recursion_max ?? 1}
              onChange={(next) =>
                draft.setValue(
                  channelId,
                  "",
                  withScope(value, { recursion_max: numberOrUndefined(next) }),
                )
              }
              data-ui-lorebook-entry-recursion-max
            />
            <NumberInput
              label="recursion only"
              size="xs"
              min={0}
              value={scope.recursion_only ?? 0}
              onChange={(next) =>
                draft.setValue(
                  channelId,
                  "",
                  withScope(value, { recursion_only: numberOrUndefined(next) }),
                )
              }
              data-ui-lorebook-entry-recursion-only
            />
          </div>
        </Stack>
      </details>
    </Stack>
  );
}

/** The editor region's view and compact flag. */
export interface EntryEditorProps {
  view: LorebookView;
  compact: boolean;
}

/** The editor region: `CollectionDetail` with the one action region in its footer. */
export function EntryEditor({ view, compact }: EntryEditorProps): ReactElement {
  const entry =
    view.entrySelection !== null && !view.entryCreate
      ? view.book?.entries[view.entrySelection]
      : undefined;
  const channelId = view.entryChannelId;
  const value = channelId === "" ? undefined : (view.draft.values[channelId] as LorebookEntryValue | undefined);
  const loadError =
    channelId !== "" && view.draft.loadError?.channelId === channelId
      ? view.draft.loadError.message
      : null;
  const title =
    view.entryCreate
      ? "New entry"
      : view.entrySelection ?? (view.book === null ? "Lorebook" : bookLabel(view.book));
  const badges: string[] = [];
  if (view.book !== null) badges.push(view.book.type);
  if (entry !== undefined) {
    if (entry.enabled === false) badges.push("off");
    if (entry.transient === true) badges.push("transient");
  }

  // Duplicate is a secondary command and Delete is the destructive one; both
  // live in the one action region and are hidden when no entry is open
  // (A-20/RM-5). The command-mode footer (book level) keeps them absent.
  const secondary =
    entry === undefined ? undefined : (
      <Group gap="xs" wrap="nowrap">
        <Button
          size="compact-sm"
          variant="subtle"
          onClick={() => view.onDuplicateEntry(entryName(view))}
          data-ui-secondary-command="duplicate"
        >
          Duplicate entry
        </Button>
      </Group>
    );
  const destructive =
    entry === undefined
      ? undefined
      : { label: "Delete entry", onClick: () => view.onDeleteEntry(entryName(view)) };

  const footer: ActionRegionProps =
    view.book === null || (view.entrySelection === null && !view.entryCreate)
      ? { ...view.actions, mode: "command" }
      : {
          ...view.actions,
          ...(secondary === undefined ? {} : { secondary }),
          ...(destructive === undefined ? {} : { destructive }),
        };

  let body: ReactElement;
  if (view.book === null) {
    body = (
      <EmptyStateBlock
        icon={<IconBook size={28} />}
        title="No book selected"
        description="Pick a book to manage its entries."
        action={
          <Button size="compact-sm" variant="light" onClick={view.onCreateBook} data-ui-lorebook-add-book>
            New book
          </Button>
        }
        minHeight={140}
      />
    );
  } else if (loadError !== null) {
    body = (
      <ErrorBlock
        title="Could not load the entry"
        message={loadError}
        retry={() => void view.draft.reload(channelId)}
      />
    );
  } else if (value === undefined) {
    body = <SkeletonBlock variant="panel" label="Loading entry" />;
  } else {
    body = (
      <EntryForm
        key={view.selection}
        draft={view.draft}
        channelId={channelId}
        value={value}
        create={view.entryCreate}
      />
    );
  }

  return (
    <CollectionDetail
      title={title}
      badges={badges}
      onBack={view.onBackToEntries}
      compact={compact}
      selectionKey={view.selection}
      footer={<ActionRegion {...footer} />}
    >
      <Stack gap="sm">
        {view.entrySelection === null && !view.entryCreate && view.book !== null ? (
          <EmptyStateBlock
            icon={<IconPlus size={28} />}
            title="No entry selected"
            description={`${bookLabel(view.book)} has ${view.entries.length} entries.`}
            action={
              <Button
                size="compact-sm"
                variant="light"
                onClick={view.onCreateEntry}
                data-ui-lorebook-add-entry
              >
                New entry
              </Button>
            }
            minHeight={140}
          />
        ) : (
          body
        )}
      </Stack>
    </CollectionDetail>
  );
}

/** The open entry's name, for the row commands (empty when none is open). */
function entryName(view: LorebookView): string {
  return view.entrySelection === null || view.entryCreate ? "" : view.entrySelection;
}
