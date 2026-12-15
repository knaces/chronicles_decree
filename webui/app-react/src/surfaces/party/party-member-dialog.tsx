// Party member config dialog (ui-remaining-surfaces.md 9.1, Phase 2 P5.2a).
// Immediate writes, one control at a time: enable, the four triggers the server
// decodes, the per-member connection override, and the read-only runtime state.
// There is no Save, no draft, and no leave guard -- the rail host has no draft
// host, and the panel's roster query is the only copy of the truth.
//
// `config` is opaque: every commit merges into the raw record the server
// returned (`party-queries.ts` `with*`), so an unknown key round-trips untouched
// and `state.last_spoke_turn` / `triggers.toggle.active` are never authored.
// `state.present` changes through the roster's on/off-stage command, not here.
//
// The dialog body runs outside the chat Query provider (the ModalsProvider is a
// sibling of it), so it takes a `read` thunk from the panel that owns the query
// client instead of calling a query hook.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  Badge,
  Button,
  Group,
  NumberInput,
  Select,
  Stack,
  Switch,
  Text,
  TextInput,
} from "@mantine/core";
import type { PartyTurnBasis } from "../../chat/data/wire";
import type { PartyMemberSnapshot } from "./party-queries";
import {
  hasTriggers,
  isOnStage,
  isToggleActive,
  lastSpokeTurn,
  partyErrorMessage,
  rawConfig,
  readPartyConfig,
  splitKeywords,
  triggerSummary,
  withConnectionOverride,
  withEnabled,
  withKeywords,
  withProbability,
  withToggleKeywords,
  withTriggersCleared,
  withTurnTrigger,
} from "./party-config";
import { dialog } from "../../shell/dialogs";

export interface MemberDialogHost {
  memberId: number;
  /** Display name, resolved by the panel from the one `/characters` map. */
  name: string;
  /** The roster row as the query cache holds it now. */
  read(): PartyMemberSnapshot | undefined;
  /** `PUT /chats/{id}/party/{memberID}`; rejects on failure. */
  write(config: unknown): Promise<void>;
}

/** The six-field member dialog; 640 is the panel's form width, not a surface size. */
const MEMBER_DIALOG_WIDTH = 640;

export function openMemberDialog(host: MemberDialogHost): void {
  dialog({
    title: `Party member: ${host.name}`,
    width: MEMBER_DIALOG_WIDTH,
    body: (close) => <MemberConfigDialog host={host} onClose={close} />,
  });
}

interface Fields {
  enabled: boolean;
  always: boolean;
  every: number;
  basis: PartyTurnBasis;
  chance: number;
  keywords: string;
  toggleKeywords: string;
  connectionId: number;
}

function fieldsFrom(snapshot: PartyMemberSnapshot | undefined): Fields {
  const config = readPartyConfig(snapshot?.config);
  return {
    enabled: config.enabled !== false,
    always: !hasTriggers(snapshot?.config),
    every: config.triggers?.turn?.every ?? 1,
    basis: config.triggers?.turn?.basis ?? "round",
    chance: Math.round((config.triggers?.probability?.chance ?? 0) * 100),
    keywords: (config.triggers?.keywords?.keywords ?? []).join(", "),
    toggleKeywords: (config.triggers?.toggle?.keywords ?? []).join(", "),
    connectionId: config.connection_id ?? 0,
  };
}

const BASIS_OPTIONS: { value: PartyTurnBasis; label: string }[] = [
  { value: "round", label: "User round" },
  { value: "universe", label: "Universe reply" },
  { value: "any", label: "Any turn" },
];

function MemberConfigDialog(props: {
  host: MemberDialogHost;
  onClose(): void;
}): ReactElement {
  const { host } = props;
  const [row, setRow] = useState<PartyMemberSnapshot | undefined>(() => host.read());
  const [fields, setFields] = useState<Fields>(() => fieldsFrom(row));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settle = (next: PartyMemberSnapshot | undefined): void => {
    setRow(next);
    setFields(fieldsFrom(next));
  };

  /**
   * Merge one leaf into the stored blob and PUT it. A success re-reads the cache
   * (the server normalizes the blob); a failure shows the copy inline and drops
   * the local field mirror back to the stored value, which never moved.
   */
  const commit = (step: (raw: Record<string, unknown>) => Record<string, unknown>): void => {
    if (row === undefined || busy) return;
    setBusy(true);
    setError(null);
    void host
      .write(step(rawConfig(row.config)))
      .then(() => settle(host.read()))
      .catch((failure: unknown) => {
        setError(partyErrorMessage(failure));
        settle(host.read());
      })
      .finally(() => setBusy(false));
  };

  // No live re-seed effect: every commit re-reads the cache, so a remote change
  // lands on the next edit. A member removed elsewhere is caught by the
  // `row === undefined` branch once this dialog re-reads.

  if (row === undefined) {
    return (
      <Stack gap="xs" data-ui-party-dialog="member">
        <Text size="sm">This member is no longer on the roster.</Text>
      </Stack>
    );
  }

  const config = readPartyConfig(row.config);

  return (
    <Stack gap="sm" data-ui-party-dialog="member">
      <Switch
        label="Enabled"
        description="A disabled member never reacts."
        checked={fields.enabled}
        disabled={busy}
        data-ui-party-field="enabled"
        onChange={(event) => {
          const enabled = event.currentTarget.checked;
          setFields((current) => ({ ...current, enabled }));
          commit((raw) => withEnabled(raw, enabled));
        }}
      />

      <Stack gap="xs">
        <Text size="sm" fw={500}>
          Triggers
        </Text>
        <Text size="xs" c="dimmed">
          Which turns this member reacts on. {triggerSummary(row.config)}.
        </Text>
        <Switch
          label="Always speaks"
          description="Off means the trigger set below decides; every trigger is ORed."
          checked={fields.always}
          disabled={busy}
          data-ui-party-field="always"
          onChange={(event) => {
            const always = event.currentTarget.checked;
            setFields((current) => ({ ...current, always }));
            commit((raw) =>
              always
                ? withTriggersCleared(raw)
                : withTurnTrigger(raw, fields.every > 0 ? fields.every : 1, fields.basis),
            );
          }}
        />
        {fields.always ? null : (
          <>
            <Group gap="xs" grow align="flex-end">
              <NumberInput
                label="Every N turns"
                min={0}
                step={1}
                value={fields.every}
                disabled={busy}
                data-ui-party-field="turnEvery"
                onChange={(value) =>
                  setFields((current) => ({
                    ...current,
                    every: typeof value === "number" ? value : Number(value) || 0,
                  }))
                }
                onBlur={() => commit((raw) => withTurnTrigger(raw, fields.every, fields.basis))}
              />
              <Select
                label="Counting by"
                data={BASIS_OPTIONS}
                value={fields.basis}
                allowDeselect={false}
                disabled={busy}
                data-ui-party-field="turnBasis"
                onChange={(value) => {
                  const basis = (value as PartyTurnBasis | null) ?? fields.basis;
                  setFields((current) => ({ ...current, basis }));
                  commit((raw) => withTurnTrigger(raw, fields.every, basis));
                }}
              />
            </Group>
            <NumberInput
              label="Chance per turn (%)"
              min={0}
              max={100}
              step={5}
              value={fields.chance}
              disabled={busy}
              data-ui-party-field="probability"
              onChange={(value) =>
                setFields((current) => ({
                  ...current,
                  chance: typeof value === "number" ? value : Number(value) || 0,
                }))
              }
              onBlur={() => commit((raw) => withProbability(raw, fields.chance / 100))}
            />
            <TextInput
              label="Keywords"
              description="Comma separated; a match makes this member speak."
              value={fields.keywords}
              disabled={busy}
              data-ui-party-field="keywords"
              onChange={(event) =>
                setFields((current) => ({ ...current, keywords: event.currentTarget.value }))
              }
              onBlur={() => commit((raw) => withKeywords(raw, splitKeywords(fields.keywords)))}
            />
            <TextInput
              label="Toggle keywords"
              description="A match keeps this member speaking until toggled off or sent offstage."
              value={fields.toggleKeywords}
              disabled={busy}
              data-ui-party-field="toggleKeywords"
              onChange={(event) =>
                setFields((current) => ({
                  ...current,
                  toggleKeywords: event.currentTarget.value,
                }))
              }
              onBlur={() =>
                commit((raw) => withToggleKeywords(raw, splitKeywords(fields.toggleKeywords)))
              }
            />
            {isToggleActive(row.config) ? (
              <Badge size="xs" variant="light" data-ui-party-field="toggleActive">
                toggle currently on
              </Badge>
            ) : null}
          </>
        )}
      </Stack>

      <NumberInput
        label="Connection override"
        description="0 inherits the chat or profile party connection."
        min={0}
        step={1}
        value={fields.connectionId}
        disabled={busy}
        data-ui-party-field="connection"
        onChange={(value) =>
          setFields((current) => ({
            ...current,
            connectionId: typeof value === "number" ? value : Number(value) || 0,
          }))
        }
        onBlur={() => commit((raw) => withConnectionOverride(raw, fields.connectionId))}
      />

      {/* Server-owned runtime: shown, never authored here. */}
      <Stack gap={2} data-ui-party-field="state">
        <Text size="xs" c="dimmed">
          State (server-owned): {isOnStage(row.config) ? "present" : "offstage"}
          {lastSpokeTurn(row.config) > 0 ? ` · last spoke turn ${lastSpokeTurn(row.config)}` : ""}
        </Text>
        {config.state === undefined ? null : (
          <Text size="xs" c="dimmed" data-ui-party-field="stateKeys">
            {Object.keys(config.state).join(", ")}
          </Text>
        )}
      </Stack>

      {busy ? (
        <Text size="xs" c="dimmed" data-ui-party-dialog-pending="true">
          Saving...
        </Text>
      ) : null}
      {error === null ? null : (
        <Text size="xs" c="red" data-ui-party-dialog-error="true">
          {error}
        </Text>
      )}
      <Group justify="flex-end">
        <Button variant="default" size="sm" data-ui-party-dialog-close="true" onClick={props.onClose}>
          Done
        </Button>
      </Group>
    </Stack>
  );
}
