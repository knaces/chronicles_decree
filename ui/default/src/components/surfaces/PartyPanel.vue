<script setup lang="ts">
import { computed, onMounted, ref, watch } from 'vue';
import {
  Button,
  Message,
  Select,
  Skeleton,
  Tag,
  ToggleSwitch,
  useConfirm,
  useToast,
} from 'openvue';
import { useChatStore, useCollectionsStore, useSettingsStore } from '@/stores';
import type { PartyPutInput } from '@/stores';
import type {
  Party,
  PartyMember,
  PartyMemberInputStrict,
  PartyUserInputStrict,
} from '@/contracts/wire.generated';
import type { SurfaceContext } from '@/surfaces';
import { useSurfaceChat } from './useSurfaceChat';

// Party panel surface: chat party roster with enabled/presence toggles, member
// add/remove, connection/trigger/presence info, party behavior controls, and
// party regeneration/generation actions. Writes send a full PUT roster built
// from the real Party/PartyMember fields.

const props = defineProps<{ context?: SurfaceContext }>();

const chat = useChatStore();
const settings = useSettingsStore();
const collections = useCollectionsStore();
const confirm = useConfirm();
const toast = useToast();
const { resolvedChatId, activeMatches, ensureChat } = useSurfaceChat(props.context);

const localRoster = ref<Party | null>(null);
const loading = ref(false);
const busy = ref(false);
const actionError = ref<string | null>(null);
const regenBusy = ref(false);
const genBusy = ref(false);
const selectedCharacterId = ref<string | null>(null);

const party = computed<Party | null>(() =>
  activeMatches.value ? (chat.party ?? localRoster.value) : localRoster.value,
);
const members = computed<PartyMember[]>(() => party.value?.members ?? []);
const userName = computed(() => party.value?.user?.name || 'User');
const readOnly = computed(() => !activeMatches.value);

const orderOptions = [
  { value: 'roster', label: 'Roster order' },
  { value: 'random', label: 'Random order' },
];
const responseModeOptions = [
  { value: 'individual', label: 'Individual' },
  { value: 'individual-turn', label: 'Individual per turn' },
  { value: 'grouped', label: 'Grouped' },
];
const universeReactionOptions = [
  { value: 'off', label: 'Off' },
  { value: 'user', label: 'User' },
  { value: 'grouped', label: 'Grouped' },
  { value: 'individual', label: 'Individual' },
];

const characterOptions = computed(() =>
  collections.listFor('characters').map((entity) => ({
    value: entity.id,
    label: String(entity.display_name ?? entity.name ?? entity.id),
  })),
);

const addableCharacterOptions = computed(() => {
  const inParty = new Set(
    members.value
      .map((member) => member.character_id)
      .filter((id): id is string => typeof id === 'string' && id.length > 0),
  );
  return characterOptions.value.filter((option) => !inParty.has(option.value));
});

watch(addableCharacterOptions, (options) => {
  if (selectedCharacterId.value && !options.some((option) => option.value === selectedCharacterId.value)) {
    selectedCharacterId.value = null;
  }
});

async function loadRoster(): Promise<void> {
  const id = resolvedChatId.value;
  if (!id) return;
  loading.value = true;
  actionError.value = null;
  try {
    const opened = await ensureChat();
    if (opened) {
      await chat.loadParty(id);
    } else {
      const roster = await chat.loadParty(id);
      localRoster.value = roster;
    }
  } finally {
    loading.value = false;
  }
}

onMounted(() => {
  void loadRoster();
  void settings.ensureLoaded();
  void collections.ensureLoaded('characters');
});

function connectionLabel(member: PartyMember): string {
  const id = member.connection_id;
  if (!id) return 'Inherited connection';
  const connection = settings.connectionById(id);
  return connection ? connection.name : `Connection ${id}`;
}

function presenceLabel(member: PartyMember): string {
  return member.present ? 'Present' : 'Offstage';
}

function triggerModeLabel(member: PartyMember): string {
  switch (member.trigger_mode) {
    case 'sticky':
      return 'Sticky';
    case 'normal':
      return 'Normal';
    default:
      return member.trigger_mode || 'Normal';
  }
}

function lastSpokeLabel(member: PartyMember): string {
  const turn = member.last_spoke_turn;
  if (typeof turn !== 'number' || turn <= 0) return 'has not spoken';
  return `last spoke turn ${turn}`;
}

function triggersLabel(member: PartyMember): string | null {
  const triggers = member.triggers ?? [];
  return triggers.length > 0 ? triggers.join(', ') : null;
}

function toMemberInput(member: PartyMember): PartyMemberInputStrict {
  return {
    id: member.id,
    character_id: member.character_id,
    name: member.name,
    enabled: member.enabled,
    present: member.present,
    trigger_mode: member.trigger_mode,
    triggers: [...member.triggers],
    toggles: { ...member.toggles },
    toggle_state: { ...member.toggle_state },
    last_spoke_turn: member.last_spoke_turn,
    connection_id: member.connection_id,
    overrides: { ...member.overrides },
  };
}

interface PartyPatchInput {
  members?: PartyMemberInputStrict[];
  order?: string;
  response_mode?: string;
  universe_reaction?: string;
  user?: PartyUserInputStrict;
}

async function patchParty(patch: PartyPatchInput): Promise<boolean> {
  if (readOnly.value) {
    actionError.value = 'This view is pinned to another chat. Open that chat to edit its party.';
    return false;
  }
  if (busy.value) return false;
  const current = party.value;
  if (!current) {
    actionError.value = 'Party roster is not loaded yet';
    return false;
  }
  busy.value = true;
  actionError.value = null;
  try {
    const body: PartyPutInput = {
      expected_revision: current.revision,
      user: {
        character_id: current.user.character_id,
        name: current.user.name,
      },
      members: patch.members ?? current.members.map(toMemberInput),
      order: patch.order ?? current.order,
      response_mode: patch.response_mode ?? current.response_mode,
      universe_reaction: patch.universe_reaction ?? current.universe_reaction,
    };
    if (patch.user) body.user = patch.user;
    const roster = await chat.updateParty(body);
    if (!roster) {
      actionError.value = chat.partyError?.message ?? 'Failed to update party';
      return false;
    }
    return true;
  } finally {
    busy.value = false;
  }
}

async function onToggleMember(member: PartyMember, value: boolean | string): Promise<void> {
  const enabled = value === true;
  if (enabled === member.enabled) return;
  const next = members.value.map((entry) => {
    const input = toMemberInput(entry);
    if (entry.id === member.id) input.enabled = enabled;
    return input;
  });
  await patchParty({ members: next });
}

async function onTogglePresent(member: PartyMember, value: boolean | string): Promise<void> {
  const present = value === true;
  if (present === member.present) return;
  const next = members.value.map((entry) => {
    const input = toMemberInput(entry);
    if (entry.id === member.id) input.present = present;
    return input;
  });
  await patchParty({ members: next });
}

function removeMember(member: PartyMember): void {
  confirm.require({
    header: 'Remove party member',
    message: `Remove ${member.name} from this chat's party?`,
    acceptLabel: 'Remove',
    rejectLabel: 'Cancel',
    accept: () => {
      void (async () => {
        const next = members.value
          .filter((entry) => entry.id !== member.id)
          .map(toMemberInput);
        if (await patchParty({ members: next })) {
          toast.add({
            severity: 'success',
            summary: 'Party member removed',
            detail: member.name,
            life: 2200,
            group: 'party',
          });
        }
      })();
    },
  });
}

function onAddCharacterSelect(value: unknown): void {
  selectedCharacterId.value = typeof value === 'string' && value.length > 0 ? value : null;
}

async function addMember(): Promise<void> {
  const characterId = selectedCharacterId.value;
  if (!characterId) return;
  const entity = collections.listFor('characters').find((item) => item.id === characterId);
  if (!entity) {
    actionError.value = 'The selected character is no longer available';
    return;
  }
  if (members.value.some((member) => member.character_id === characterId)) {
    toast.add({
      severity: 'info',
      summary: 'Already in party',
      detail: String(entity.display_name ?? entity.name ?? characterId),
      life: 2200,
      group: 'party',
    });
    return;
  }
  const newMember: PartyMemberInputStrict = {
    id: '',
    character_id: characterId,
    name: String(entity.display_name ?? entity.name ?? characterId),
    enabled: true,
    present: true,
    trigger_mode: 'normal',
    triggers: [],
    toggles: {},
    toggle_state: {},
    last_spoke_turn: null,
    connection_id: '',
    overrides: {},
  };
  const next = [...members.value.map(toMemberInput), newMember];
  if (await patchParty({ members: next })) {
    selectedCharacterId.value = null;
    toast.add({
      severity: 'success',
      summary: 'Party member added',
      detail: newMember.name,
      life: 2200,
      group: 'party',
    });
  }
}

function onOrderChange(value: unknown): void {
  if (value === 'roster' || value === 'random') void patchParty({ order: value });
}

function onResponseModeChange(value: unknown): void {
  if (value === 'individual' || value === 'individual-turn' || value === 'grouped') {
    void patchParty({ response_mode: value });
  }
}

function onUniverseReactionChange(value: unknown): void {
  if (value === 'off' || value === 'user' || value === 'grouped' || value === 'individual') {
    void patchParty({ universe_reaction: value });
  }
}

async function regeneratePartyBlock(): Promise<void> {
  if (readOnly.value || regenBusy.value) return;
  regenBusy.value = true;
  actionError.value = null;
  try {
    const result = await chat.regenerateParty();
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Failed to regenerate party block';
      return;
    }
    toast.add({
      severity: 'info',
      summary: 'Party block regenerate queued',
      life: 2500,
      group: 'party',
    });
  } finally {
    regenBusy.value = false;
  }
}

async function generatePartyTurn(): Promise<void> {
  if (readOnly.value || genBusy.value) return;
  genBusy.value = true;
  actionError.value = null;
  try {
    const result = await chat.generateParty();
    if (!result.ok) {
      actionError.value = result.error?.message ?? result.reason ?? 'Failed to generate party turn';
      return;
    }
    toast.add({
      severity: 'info',
      summary: 'Party generation queued',
      life: 2500,
      group: 'party',
    });
  } finally {
    genBusy.value = false;
  }
}
</script>

<template>
  <section class="party-panel u-col u-gap-3 u-grow u-scroll-y" style="padding: 0.55rem" aria-label="Party panel">
    <header class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap; justify-content: space-between">
      <div class="u-flex u-gap-2" style="align-items: center; min-width: 0">
        <strong class="u-truncate">Party</strong>
        <span v-if="resolvedChatId" class="u-muted" style="font-size: 0.78rem">
          chat {{ resolvedChatId }}
        </span>
      </div>
      <Button
        label="Refresh"
        size="small"
        text
        :loading="loading || chat.partyLoading"
        :disabled="!resolvedChatId"
        @click="loadRoster"
      />
    </header>

    <Message v-if="!resolvedChatId" severity="info" :closable="false">
      Open a chat to manage its party roster.
    </Message>

    <template v-else>
      <Message v-if="readOnly" severity="info" :closable="false">
        This view is pinned to chat {{ resolvedChatId }}, which is not the active chat in this
        window. Roster edits run against the active chat, so this view is read-only here.
      </Message>

      <Message v-if="actionError" severity="error" :closable="false">{{ actionError }}</Message>

      <div v-if="loading && !party" class="u-col u-gap-2">
        <Skeleton width="50%" height="1rem" />
        <Skeleton width="100%" height="3rem" />
        <Skeleton width="100%" height="3rem" />
      </div>

      <template v-else>
        <div class="party-user u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
          <span class="u-muted" style="font-size: 0.78rem">User</span>
          <strong style="font-size: 0.84rem">{{ userName }}</strong>
        </div>

        <div v-if="members.length === 0" class="u-muted party-empty">
          No party members yet. Add a character below.
        </div>

        <div v-else class="u-col u-gap-2">
          <article
            v-for="member in members"
            :key="member.id"
            class="party-member u-col u-gap-2"
          >
            <div class="u-flex u-gap-2" style="align-items: flex-start; justify-content: space-between">
              <div class="u-col" style="min-width: 0; gap: 0.1rem">
                <strong class="u-truncate" style="font-size: 0.84rem">{{ member.name }}</strong>
                <span class="u-muted" style="font-size: 0.72rem">
                  {{ member.character_id ? `character ${member.character_id}` : 'custom member' }}
                </span>
              </div>
              <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
                <span class="u-flex u-gap-1" style="align-items: center">
                  <ToggleSwitch
                    :model-value="member.enabled"
                    :disabled="readOnly || busy"
                    :aria-label="`Enable ${member.name}`"
                    @update:model-value="onToggleMember(member, $event)"
                  />
                  <span class="u-muted" style="font-size: 0.7rem">Enabled</span>
                </span>
                <span class="u-flex u-gap-1" style="align-items: center">
                  <ToggleSwitch
                    :model-value="member.present"
                    :disabled="readOnly || busy"
                    :aria-label="`Present ${member.name}`"
                    @update:model-value="onTogglePresent(member, $event)"
                  />
                  <span class="u-muted" style="font-size: 0.7rem">Present</span>
                </span>
                <Button
                  label="Remove"
                  size="small"
                  text
                  severity="danger"
                  :disabled="readOnly || busy"
                  :aria-label="`Remove ${member.name}`"
                  @click="removeMember(member)"
                />
              </div>
            </div>
            <div class="u-flex u-gap-1" style="flex-wrap: wrap; align-items: center">
              <Tag
                :value="triggerModeLabel(member)"
                :severity="member.trigger_mode === 'sticky' ? 'info' : 'secondary'"
              />
              <Tag
                :value="presenceLabel(member)"
                :severity="member.present ? 'success' : 'warn'"
              />
              <Tag v-if="!member.enabled" value="Disabled" severity="secondary" />
            </div>
            <dl class="party-meta">
              <dt>Connection</dt>
              <dd>{{ connectionLabel(member) }}</dd>
              <dt>Status</dt>
              <dd>{{ presenceLabel(member) }} - {{ lastSpokeLabel(member) }}</dd>
              <dt>Trigger mode</dt>
              <dd>{{ member.trigger_mode || 'normal' }}</dd>
              <dt v-if="triggersLabel(member)">Triggers</dt>
              <dd v-if="triggersLabel(member)">{{ triggersLabel(member) }}</dd>
            </dl>
          </article>
        </div>

        <div class="u-col u-gap-2 party-add">
          <span class="party-label">Add member from characters</span>
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Select
              :model-value="selectedCharacterId"
              :options="addableCharacterOptions"
              option-label="label"
              option-value="value"
              placeholder="Choose a character"
              :show-clear="true"
              :disabled="readOnly || busy"
              style="min-width: 10rem; flex: 1"
              @update:model-value="onAddCharacterSelect"
            />
            <Button
              label="Add member"
              size="small"
              :disabled="!selectedCharacterId || readOnly || busy"
              :loading="busy"
              @click="addMember"
            />
          </div>
          <span v-if="characterOptions.length === 0" class="u-muted" style="font-size: 0.74rem">
            No characters loaded. Create characters in the library first.
          </span>
          <span
            v-else-if="addableCharacterOptions.length === 0"
            class="u-muted"
            style="font-size: 0.74rem"
          >
            All loaded characters are already in this party. Remove a member to add another or
            create a new character in the library.
          </span>
        </div>

        <div class="u-col u-gap-2 party-settings">
          <span class="party-label">Party settings</span>
          <div class="party-settings-grid">
            <div class="u-col u-gap-1">
              <label class="party-sublabel" for="party-order">Order</label>
              <Select
                input-id="party-order"
                :model-value="party?.order ?? 'roster'"
                :options="orderOptions"
                option-label="label"
                option-value="value"
                :disabled="readOnly || busy"
                fluid
                @update:model-value="onOrderChange"
              />
            </div>
            <div class="u-col u-gap-1">
              <label class="party-sublabel" for="party-response-mode">Response mode</label>
              <Select
                input-id="party-response-mode"
                :model-value="party?.response_mode ?? 'individual'"
                :options="responseModeOptions"
                option-label="label"
                option-value="value"
                :disabled="readOnly || busy"
                fluid
                @update:model-value="onResponseModeChange"
              />
            </div>
            <div class="u-col u-gap-1">
              <label class="party-sublabel" for="party-universe-reaction">Universe reaction</label>
              <Select
                input-id="party-universe-reaction"
                :model-value="party?.universe_reaction ?? 'off'"
                :options="universeReactionOptions"
                option-label="label"
                option-value="value"
                :disabled="readOnly || busy"
                fluid
                @update:model-value="onUniverseReactionChange"
              />
            </div>
          </div>
        </div>

        <div class="u-col u-gap-2 party-actions">
          <span class="party-label">Party generation</span>
          <div class="u-flex u-gap-2" style="flex-wrap: wrap">
            <Button
              label="Regenerate party block"
              size="small"
              severity="secondary"
              :disabled="readOnly || chat.isGenerating || regenBusy"
              :loading="regenBusy"
              @click="regeneratePartyBlock"
            />
            <Button
              label="Generate party turn"
              size="small"
              :disabled="readOnly || chat.isGenerating || genBusy"
              :loading="genBusy"
              @click="generatePartyTurn"
            />
          </div>
          <span class="u-muted" style="font-size: 0.74rem">
            Regenerate replaces the party block of the current turn; Generate starts an out-of-turn
            party response.
          </span>
        </div>
      </template>
    </template>
  </section>
</template>

<style scoped>
.party-panel {
  min-width: 0;
  min-height: 0;
}
.party-empty {
  padding: 0.5rem 0.25rem;
  font-size: 0.82rem;
}
.party-member {
  padding: 0.5rem 0.6rem;
  border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.22));
  border-radius: 8px;
  min-width: 0;
}
.party-meta {
  display: grid;
  grid-template-columns: auto minmax(0, 1fr);
  gap: 0.1rem 0.5rem;
  margin: 0;
  font-size: 0.75rem;
}
.party-meta dt {
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.party-meta dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.party-label {
  font-size: 0.78rem;
  font-weight: 600;
}
.party-sublabel {
  font-size: 0.74rem;
  color: var(--p-text-muted-color, rgba(127, 127, 127, 0.9));
}
.party-settings-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(9rem, 1fr));
  gap: 0.5rem;
}
.party-add,
.party-settings,
.party-actions {
  padding-top: 0.4rem;
  border-top: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.18));
  min-width: 0;
}
</style>
