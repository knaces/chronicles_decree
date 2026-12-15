// One lorebook entry form (ui-collections-guided.md 6.5/6.7; Lit
// `lorebook-entry-editor.ts` + `universe-lorebook-tab.ts` defaults). Shared by
// the universe Lorebook tab, the character Content sheet, and the character
// Extra Lore tab: the same triggers, cadence, keyword/BM25 score match,
// probability, and placement/scope fields. Pure + presentational: the owner
// supplies `spec` and receives the whole next spec.

import type { ReactElement } from "react";
import {
  Badge,
  Button,
  Checkbox,
  Group,
  Select,
  Stack,
  TagsInput,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import type {
  LorebookBM25,
  LorebookMatch,
  LorebookScope,
  LorebookScoreMatch,
  LorebookSpec,
  LorebookVector,
} from "../../../api/entities";

/** Card lorebook tab defaults (Lit `blankEntry`). */
export function blankLoreEntry(): LorebookSpec {
  return {
    description: "",
    enabled: true,
    match: { keyword: { list: [], fuzzy: true } },
    scope: { chat: true, active_party: true },
  };
}

/** Canonical matcher view: matcher config lives only under `match`. */
export function lorebookMatch(spec: LorebookSpec): LorebookMatch {
  return spec.match ?? {};
}

/** Trigger methods present on one entry (filter tags). */
export function entryTags(spec: LorebookSpec): string[] {
  const tags: string[] = [];
  if ((spec.on_turn_count ?? 0) > 0) tags.push("turn");
  const match = lorebookMatch(spec);
  const keyword = match.keyword;
  const score = match.score_match;
  if ((keyword?.list?.length ?? 0) > 0 || score?.enabled === true) tags.push("keyword");
  if ((spec.probability ?? 0) > 0) tags.push("probability");
  return tags;
}

/** Compact trigger summary for one entry row. */
export function entryMeta(spec: LorebookSpec): string {
  const parts: string[] = [];
  const cadence = spec.on_turn_count ?? 0;
  if (cadence === 1) parts.push("every turn");
  else if (cadence > 1) parts.push(`every ${cadence} turns`);
  const match = lorebookMatch(spec);
  const keyword = match.keyword;
  const score = match.score_match;
  const words = keyword?.list?.length ?? 0;
  if (words > 0) parts.push(`${words} keyword${words === 1 ? "" : "s"}`);
  if (score?.enabled === true) parts.push("BM25");
  if ((spec.probability ?? 0) > 0) parts.push(`${spec.probability}% chance`);
  return parts.length > 0 ? parts.join(" / ") : "always on (no trigger)";
}

/** Human summary of the configured trigger methods, in engine priority order. */
export function lorebookTriggerSummary(spec: LorebookSpec): string[] {
  const match = lorebookMatch(spec);
  const parts: string[] = [];
  const cadence = spec.on_turn_count ?? 0;
  if (cadence === 1) parts.push("every turn");
  else if (cadence > 1) parts.push(`every ${cadence} turns`);
  const keywords = match.keyword?.list ?? [];
  if (keywords.length > 0) {
    parts.push(`${keywords.length} keyword${keywords.length === 1 ? "" : "s"}`);
  }
  if ((spec.probability ?? 0) > 0) parts.push(`${spec.probability}% chance`);
  return parts.length > 0 ? parts : ["always on (no trigger)"];
}

/** Applies a matcher patch and rewrites the canonical nested shape. */
function withMatch(spec: LorebookSpec, patch: Partial<LorebookMatch>): LorebookSpec {
  return { ...spec, match: { ...lorebookMatch(spec), ...patch } };
}

/** Canonical score block: nested BM25 knobs only. */
function canonicalScore(score: LorebookScoreMatch): LorebookScoreMatch {
  return {
    ...score,
    BM25: { k: score.BM25?.k, b: score.BM25?.b, tk: score.BM25?.tk },
  };
}

type CadenceMode = "off" | "every" | "custom";

function cadenceMode(spec: LorebookSpec): CadenceMode {
  const count = spec.on_turn_count ?? 0;
  if (count <= 0) return "off";
  return count === 1 ? "every" : "custom";
}

interface NumberFieldProps {
  label: string;
  value: number | undefined;
  onChange(value: number | undefined): void;
  min?: number;
  max?: number;
  placeholder?: string;
}

/** A numeric text field; blank clears the value, junk is ignored. */
function NumberField({
  label,
  value,
  onChange,
  min,
  max,
  placeholder,
}: NumberFieldProps): ReactElement {
  return (
    <TextInput
      label={label}
      inputMode="decimal"
      placeholder={placeholder}
      value={value === undefined ? "" : String(value)}
      size="xs"
      onChange={(event) => {
        const raw = event.currentTarget.value.trim();
        if (raw === "") {
          onChange(undefined);
          return;
        }
        const parsed = Number(raw);
        if (!Number.isFinite(parsed)) return;
        if (min !== undefined && parsed < min) return;
        if (max !== undefined && parsed > max) return;
        onChange(parsed);
      }}
    />
  );
}

/** Everything the shared entry form binds and emits. */
export interface LoreEntryFormProps {
  spec: LorebookSpec;
  onChange(next: LorebookSpec): void;
  /** Textarea label; the Content sheet uses "description" / "notes". */
  textLabel?: string;
  /** Omits the trigger-summary head (the Content section owns its own head). */
  hideHead?: boolean;
  /** Opens the triggers disclosure; default open (the lorebook tab). */
  triggersCollapsed?: boolean;
  disabled?: boolean;
}

/** The shared entry field set; every change emits the whole next spec. */
export function LoreEntryForm({
  spec,
  onChange,
  textLabel = "description",
  hideHead = false,
  triggersCollapsed = false,
  disabled = false,
}: LoreEntryFormProps): ReactElement {
  const scope = spec.scope ?? {};
  const match = lorebookMatch(spec);
  const keyword = match.keyword ?? { list: [] as string[] };
  const score = match.score_match ?? {};
  const bm25: LorebookBM25 = score.BM25 ?? {};
  const vector: LorebookVector = score.vector ?? {};
  const cadence = cadenceMode(spec);
  const summary = lorebookTriggerSummary(spec);
  const enabled = spec.enabled !== false;

  const setSpec = (patch: Partial<LorebookSpec>): void => onChange({ ...spec, ...patch });
  const setMatch = (patch: Partial<LorebookMatch>): void =>
    onChange(withMatch(spec, patch));
  const setScope = (patch: Partial<LorebookScope>): void =>
    onChange({ ...spec, scope: { ...spec.scope, ...patch } });
  const setKeyword = (patch: Partial<NonNullable<LorebookMatch["keyword"]>>): void => {
    const current = lorebookMatch(spec);
    setMatch({ keyword: { list: [], fuzzy: true, ...current.keyword, ...patch } });
  };
  const setScore = (patch: Partial<LorebookScoreMatch>): void => {
    const current = lorebookMatch(spec);
    setMatch({ score_match: { enabled: true, ...current.score_match, ...patch } });
  };
  const setBM25 = (patch: Partial<LorebookBM25>): void => {
    const current = lorebookMatch(spec).score_match ?? {};
    setMatch({
      score_match: canonicalScore({ ...current, BM25: { ...current.BM25, ...patch } }),
    });
  };
  const setVector = (patch: Partial<LorebookVector>): void => {
    const current = lorebookMatch(spec).score_match ?? {};
    setMatch({
      score_match: canonicalScore({ ...current, vector: { ...current.vector, ...patch } }),
    });
  };

  return (
    <Stack gap="sm" data-ui-lore-entry>
      {hideHead ? null : (
        <Group gap="xs" wrap="nowrap" justify="space-between" data-ui-lore-head>
          <Badge size="xs" variant="light" color={enabled ? "blue" : "red"}>
            {enabled ? summary.join(" / ") : "disabled"}
          </Badge>
          {spec.transient ? (
            <Badge size="xs" variant="light">
              transient
            </Badge>
          ) : null}
        </Group>
      )}

      <Group gap="md" wrap="wrap">
        <Checkbox
          size="xs"
          label="transient"
          checked={spec.transient === true}
          disabled={disabled}
          onChange={(event) => setSpec({ transient: event.currentTarget.checked })}
          data-ui-lore-transient
        />
        <Checkbox
          size="xs"
          label="ignore budget"
          checked={spec.ignore_budget === true}
          disabled={disabled}
          onChange={(event) => setSpec({ ignore_budget: event.currentTarget.checked })}
        />
      </Group>

      <Textarea
        label={textLabel}
        autosize
        minRows={4}
        value={spec.description ?? ""}
        disabled={disabled}
        onChange={(event) => setSpec({ description: event.currentTarget.value })}
        data-ui-lore-description
      />

      <details data-ui-lore-compressed>
        <summary>
          <Text component="span" size="xs" fw={600}>
            compressed rendering
          </Text>{" "}
          {spec.compressed ? (
            <Badge size="xs" variant="light">
              active
            </Badge>
          ) : null}
        </summary>
        <Stack gap="xs" mt="xs">
          <Text size="xs" c="dimmed">
            Optional shorter text used in prompts; matching still uses the description.
          </Text>
          <Textarea
            label="compressed text"
            autosize
            minRows={2}
            value={spec.compressed ?? ""}
            disabled={disabled}
            onChange={(event) => setSpec({ compressed: event.currentTarget.value })}
          />
          <Group justify="flex-end">
            <Button
              size="compact-xs"
              variant="subtle"
              disabled={disabled || !spec.compressed}
              onClick={() =>
                setSpec({ compressed: "", compressed_at: 0, compressed_model: "" })
              }
            >
              Clear compression
            </Button>
          </Group>
        </Stack>
      </details>

      <details open={!triggersCollapsed} data-ui-lore-triggers>
        <summary>
          <Text component="span" size="xs" fw={600}>
            triggers
          </Text>{" "}
          <Text component="span" size="xs" c="dimmed">
            {enabled ? summary.join(" / ") : "disabled"}
          </Text>
        </summary>
        <Stack gap="sm" mt="xs">
          <Stack gap={4}>
            <Text size="xs" fw={600}>
              1. turn cadence
            </Text>
            <Group gap="xs" align="flex-end">
              <Select
                size="xs"
                label="cadence"
                data={[
                  { value: "off", label: "off" },
                  { value: "every", label: "every turn" },
                  { value: "custom", label: "every N turns" },
                ]}
                value={cadence}
                disabled={disabled}
                onChange={(next) => {
                  const current = spec.on_turn_count ?? 0;
                  const count =
                    next === "off" ? 0 : next === "every" ? 1 : current > 1 ? current : 2;
                  setSpec({ on_turn_count: count });
                }}
                data-ui-lore-cadence
              />
              {cadence === "custom" ? (
                <NumberField
                  label="N"
                  min={2}
                  value={spec.on_turn_count ?? 2}
                  onChange={(next) => setSpec({ on_turn_count: next })}
                />
              ) : null}
            </Group>
            <Text size="xs" c="dimmed">
              off = no turn trigger (stored as 0). Every turn fires at turn 0 and on every
              universe response; N fires at 0, N, 2N.
            </Text>
          </Stack>

          <Stack gap={4}>
            <Text size="xs" fw={600}>
              2. keyword search
            </Text>
            <TagsInput
              label="keywords"
              size="xs"
              value={keyword.list ?? []}
              disabled={disabled}
              placeholder="add a keyword"
              onChange={(next) => setKeyword({ list: next })}
            />
            <Checkbox
              size="xs"
              label="fuzzy keywords"
              checked={keyword.fuzzy !== false}
              disabled={disabled}
              onChange={(event) => setKeyword({ fuzzy: event.currentTarget.checked })}
            />
            <Group gap="xs" grow>
              <NumberField
                label="match turns"
                min={0}
                value={match.match_turns ?? 4}
                onChange={(next) => setMatch({ match_turns: next })}
              />
              <NumberField
                label="token window"
                min={0}
                value={match.match_token_window ?? 2000}
                onChange={(next) => setMatch({ match_token_window: next })}
              />
            </Group>
            <Text size="xs" c="dimmed">
              The scan window is shared by keyword and score matching.
            </Text>
          </Stack>

          <Stack gap={4}>
            <Group gap="xs">
              <Checkbox
                size="xs"
                label="score match enabled"
                checked={score.enabled !== false}
                disabled={disabled}
                onChange={(event) => setScore({ enabled: event.currentTarget.checked })}
              />
            </Group>
            <Text size="xs" fw={600}>
              3. BM25 / RRF
            </Text>
            <Group gap="xs" grow>
              <NumberField
                label="k"
                value={bm25.k ?? 1.2}
                onChange={(next) => setBM25({ k: next })}
              />
              <NumberField
                label="b"
                value={bm25.b ?? 0.4}
                onChange={(next) => setBM25({ b: next })}
              />
              <NumberField
                label="top K"
                min={1}
                value={bm25.tk ?? 4}
                onChange={(next) => setBM25({ tk: next })}
              />
              <NumberField
                label="RRF k"
                min={1}
                value={vector.k ?? 60}
                onChange={(next) => setVector({ k: next })}
              />
            </Group>
            <Text size="xs" c="dimmed">
              Vector retrieval is stored per entry and not evaluated yet.
            </Text>
            <Group gap="xs" grow>
              <NumberField
                label="similarity threshold"
                min={0}
                max={1}
                value={vector.st ?? 0.7}
                onChange={(next) => setVector({ st: next })}
              />
              <NumberField
                label="max results"
                min={1}
                value={vector.tk ?? 8}
                onChange={(next) => setVector({ tk: next })}
              />
            </Group>
          </Stack>

          <Stack gap={4}>
            <Text size="xs" fw={600}>
              4. probability
            </Text>
            <NumberField
              label="chance (0-100)"
              min={0}
              max={100}
              value={spec.probability}
              placeholder="not configured"
              onChange={(next) => setSpec({ probability: next })}
            />
            <Text size="xs" c="dimmed">
              0 disables the method; blank means not configured. Rolled only when cadence
              and keywords miss.
            </Text>
          </Stack>
        </Stack>
      </details>

      <details data-ui-lore-placement>
        <summary>
          <Text component="span" size="xs" fw={600}>
            placement and scope
          </Text>
        </summary>
        <Stack gap="sm" mt="xs">
          <Group gap="xs" align="flex-end" grow>
            <Select
              size="xs"
              label="turn type"
              data={[
                { value: "user", label: "user" },
                { value: "universe", label: "universe" },
                { value: "any", label: "any" },
              ]}
              value={spec.turn_type ?? "user"}
              disabled={disabled}
              onChange={(next) =>
                setSpec({ turn_type: (next ?? "user") as LorebookSpec["turn_type"] })
              }
            />
            <NumberField
              label="priority"
              value={spec.priority ?? 1000}
              onChange={(next) => setSpec({ priority: next })}
            />
          </Group>
          <Group gap="md" wrap="wrap">
            <Checkbox
              size="xs"
              label="chat"
              checked={scope.chat !== false}
              disabled={disabled}
              onChange={(event) => setScope({ chat: event.currentTarget.checked })}
            />
            <Checkbox
              size="xs"
              label="instructions"
              checked={scope.instructions === true}
              disabled={disabled}
              onChange={(event) => setScope({ instructions: event.currentTarget.checked })}
            />
            <Checkbox
              size="xs"
              label="active party"
              checked={scope.active_party !== false}
              disabled={disabled}
              onChange={(event) => setScope({ active_party: event.currentTarget.checked })}
            />
            <Checkbox
              size="xs"
              label="lorebooks"
              checked={scope.lorebooks === true}
              disabled={disabled}
              onChange={(event) => setScope({ lorebooks: event.currentTarget.checked })}
            />
          </Group>
          <Group gap="xs" grow>
            <NumberField
              label="recursion max"
              min={0}
              value={scope.recursion_max ?? 1}
              onChange={(next) => setScope({ recursion_max: next })}
            />
            <NumberField
              label="recursion only"
              min={0}
              value={scope.recursion_only ?? 0}
              onChange={(next) => setScope({ recursion_only: next })}
            />
          </Group>
          <Text size="xs" c="dimmed">
            Scanned sections are OR'ed: chat history, instruction text, the active party
            cast, and other lorebook text.
          </Text>
        </Stack>
      </details>
    </Stack>
  );
}

