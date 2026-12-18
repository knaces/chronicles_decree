<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Button,
  Fieldset,
  InputText,
  Message,
  Panel,
  Textarea,
} from 'openvue';
import { ChevronDownIcon, ChevronRightIcon } from '@/design';
import { useCollectionsStore, useGuidedStore } from '@/stores';
import type { InstructionSet, Scenario } from '@/contracts/wire.generated';
import { universeHostContext } from '../../guided/guided-entry';
import type { GuidedHostHint } from '../../guided/guided-entry';
import {
  appendListItem,
  asArray,
  fieldDomId,
  formatTagList,
  isPlainObject,
  moveListItem,
  parseTagList,
  removeListItem,
  toJsonSafeObject,
  updateListItem,
} from '../collection-helpers';
import InstructionSetList from './InstructionSetList.vue';
import { useSyncedTextList } from '../useSyncedTextList';
import CanonicalNameFields from '../CanonicalNameFields.vue';

// Universe General section (real universe.CardData shape): identity/tags on
// the card, note and prompt examples under `data`, instruction sets,
// selectable scenarios (name/note/instruction/post_instruction/image_style/
// greetings; scenarios have no scope field), and the guided generation launch.
// The server ignores removed legacy scenario scope/party_example fields on
// read; neither is edited or preserved by this form.

const collections = useCollectionsStore();
const guided = useGuidedStore();

const value = computed<Record<string, unknown>>(
  () => collections.workspace('universes').draft?.value ?? {},
);
const data = computed<Record<string, unknown>>(() =>
  isPlainObject(value.value.data) ? (value.value.data as Record<string, unknown>) : {},
);
const scenarios = computed<Scenario[]>(() => asArray<Scenario>(data.value.scenarios));
const instructionSets = computed<InstructionSet[]>(() => asArray<InstructionSet>(data.value.instructions));
const postInstructions = computed<InstructionSet[]>(() => asArray<InstructionSet>(data.value.post_instructions));
const instructionSetsCollapsed = ref(false);
const postInstructionsCollapsed = ref(false);
const displayName = computed(() => (typeof value.value.name === 'string' ? value.value.name : ''));
const createdDate = computed(() =>
  typeof value.value.created_date === 'string' ? value.value.created_date : '',
);

function setDisplayName(next: string): void {
  setField('name', next);
}

function setCreatedDate(next: string): void {
  setField('created_date', next);
}

function setField(path: string, next: unknown): void {
  collections.setField('universes', path, next);
}

// Tags text is local while typing; external changes (JSON mode/reload/guided)
// resync into the text field.
const {
  text: tagsText,
  onInput: onTagsInput,
} = useSyncedTextList({
  initial: value.value.tags,
  read: () => value.value.tags,
  format: formatTagList,
  parse: (text) => parseTagList(text),
  normalize: (raw) => asArray<unknown>(raw).filter((entry): entry is string => typeof entry === 'string'),
  write: (next) => setField('tags', next),
});

// Scenarios have no server id, so keep stable local keys: expansion follows the
// same scenario across reorder/remove instead of resetting by index.
const expandedKey = ref<string | null>(null);
const scenarioKeys = ref<string[]>([]);
let nextScenarioKey = 0;

function makeScenarioKey(): string {
  nextScenarioKey += 1;
  return `scenario-${nextScenarioKey}`;
}

function scenarioKey(index: number): string {
  return scenarioKeys.value[index] ?? `scenario-index-${index}`;
}

function ensureScenarioKeys(count: number): void {
  if (scenarioKeys.value.length === count) return;
  if (scenarioKeys.value.length > count) {
    const trimmed = scenarioKeys.value.slice(0, count);
    scenarioKeys.value = trimmed;
    if (expandedKey.value && !trimmed.includes(expandedKey.value)) expandedKey.value = null;
    return;
  }
  const appended = [...scenarioKeys.value];
  while (appended.length < count) appended.push(makeScenarioKey());
  scenarioKeys.value = appended;
}

ensureScenarioKeys(scenarios.value.length);
if (scenarios.value.length > 0) expandedKey.value = scenarioKey(0);
watch(
  () => scenarios.value.length,
  (count) => ensureScenarioKeys(count),
);

function onScenarioCollapsed(index: number, collapsed: boolean): void {
  const key = scenarioKey(index);
  if (collapsed) {
    if (expandedKey.value === key) expandedKey.value = null;
  } else {
    expandedKey.value = key;
  }
}

function setScenarios(next: Scenario[]): void {
  setField('data.scenarios', next);
}

function addScenario(): void {
  const next: Scenario = {
    name: '',
    note: '',
    instruction: '',
    post_instruction: '',
    image_style: '',
    greetings: [],
  };
  const list = appendListItem(scenarios.value, next);
  const key = makeScenarioKey();
  scenarioKeys.value = [...scenarioKeys.value, key];
  setScenarios(list);
  expandedKey.value = key;
}

function updateScenario(index: number, patch: Partial<Scenario>): void {
  setScenarios(updateListItem(scenarios.value, index, patch));
}

function removeScenario(index: number): void {
  const removedKey = scenarioKey(index);
  scenarioKeys.value = scenarioKeys.value.filter((_, i) => i !== index);
  setScenarios(removeListItem(scenarios.value, index));
  if (expandedKey.value === removedKey) expandedKey.value = null;
}

function moveScenario(index: number, dir: -1 | 1): void {
  const target = index + dir;
  const keys = [...scenarioKeys.value];
  if (index >= 0 && target >= 0 && index < keys.length && target < keys.length) {
    const swap = keys[index] as string;
    keys[index] = keys[target] as string;
    keys[target] = swap;
    scenarioKeys.value = keys;
  }
  setScenarios(moveListItem(scenarios.value, index, dir));
}

function greetingsFor(scenario: Scenario): string[] {
  return asArray<unknown>(scenario.greetings).map((entry) => (typeof entry === 'string' ? entry : ''));
}

function setGreetings(scenarioIndex: number, greetings: string[]): void {
  updateScenario(scenarioIndex, { greetings });
}

function addGreeting(scenarioIndex: number): void {
  const scenario = scenarios.value[scenarioIndex];
  if (!scenario) return;
  setGreetings(scenarioIndex, [...greetingsFor(scenario), '']);
}

function updateGreeting(scenarioIndex: number, greetingIndex: number, text: string | undefined): void {
  const scenario = scenarios.value[scenarioIndex];
  if (!scenario) return;
  const next = [...greetingsFor(scenario)];
  next[greetingIndex] = text ?? '';
  setGreetings(scenarioIndex, next);
}

function removeGreeting(scenarioIndex: number, greetingIndex: number): void {
  const scenario = scenarios.value[scenarioIndex];
  if (!scenario) return;
  setGreetings(scenarioIndex, removeListItem(greetingsFor(scenario), greetingIndex));
}

function moveGreeting(scenarioIndex: number, greetingIndex: number, dir: -1 | 1): void {
  const scenario = scenarios.value[scenarioIndex];
  if (!scenario) return;
  setGreetings(scenarioIndex, moveListItem(greetingsFor(scenario), greetingIndex, dir));
}

function openGuided(hint?: GuidedHostHint): void {
  guided.openDialog(
    universeHostContext(
      toJsonSafeObject(value.value),
      typeof value.value.id === 'string' ? value.value.id : null,
      'library:universes',
      hint,
    ),
  );
}
</script>

<template>
  <div class="u-col u-gap-3">
    <Fieldset legend="General">
      <div class="u-col u-gap-3">
        <CanonicalNameFields
          :name="displayName"
          :date="createdDate"
          :name-id="fieldDomId('name')"
          :date-id="fieldDomId('created_date')"
          @update:name="setDisplayName"
          @update:date="setCreatedDate"
        />
        <div class="u-col u-gap-1">
          <label :for="fieldDomId('tags')">Tags</label>
          <InputText
            :id="fieldDomId('tags')"
            data-field="tags"
            :model-value="tagsText"
            placeholder="fantasy, cozy, mystery"
            @update:model-value="onTagsInput"
          />
        </div>
        <div class="u-col u-gap-1">
          <label :for="fieldDomId('data.note')">Note</label>
          <InputText
            :id="fieldDomId('data.note')"
            data-field="data.note"
            :model-value="typeof data.note === 'string' ? data.note : ''"
            placeholder="Optional one-line card note"
            @update:model-value="(next: string | undefined) => setField('data.note', next ?? '')"
          />
        </div>

      </div>
    </Fieldset>

    <Fieldset legend="Prompt examples">
      <div class="u-col u-gap-3">
        <div class="u-col u-gap-1">
          <label :for="fieldDomId('data.example')">Example text</label>
          <Textarea
            :id="fieldDomId('data.example')"
            data-field="data.example"
            :model-value="typeof data.example === 'string' ? data.example : ''"
            :rows="3"
            style="width: 100%"
            @update:model-value="(next: string | undefined) => setField('data.example', next ?? '')"
          />
          <small class="u-muted">Universe-level example text included with the card prompt.</small>
        </div>
      </div>
    </Fieldset>

    <Fieldset legend="Instruction sets">
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-2" style="align-items: center; justify-content: flex-end; flex-wrap: wrap">
          <Button
            :label="instructionSetsCollapsed ? 'Expand all' : 'Collapse all'"
            :aria-label="instructionSetsCollapsed ? 'Expand all instruction sets' : 'Collapse all instruction sets'"
            size="small"
            severity="secondary"
            text
            @click="instructionSetsCollapsed = !instructionSetsCollapsed"
          />
        </div>
        <InstructionSetList
          :model-value="instructionSets"
          label="Instruction sets"
          add-label="Add instruction set"
          path-prefix="data.instructions"
          :all-collapsed="instructionSetsCollapsed"
          @update:all-collapsed="(value) => (instructionSetsCollapsed = value)"
          @update:model-value="(next) => setField('data.instructions', next)"
        />
      </div>
    </Fieldset>

    <Fieldset legend="Post instructions">
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-2" style="align-items: center; justify-content: flex-end; flex-wrap: wrap">
          <Button
            :label="postInstructionsCollapsed ? 'Expand all' : 'Collapse all'"
            :aria-label="postInstructionsCollapsed ? 'Expand all post instructions' : 'Collapse all post instructions'"
            size="small"
            severity="secondary"
            text
            @click="postInstructionsCollapsed = !postInstructionsCollapsed"
          />
        </div>
        <InstructionSetList
          :model-value="postInstructions"
          label="Post instructions"
          add-label="Add post instruction"
          empty-text="No post instructions yet."
          path-prefix="data.post_instructions"
          :all-collapsed="postInstructionsCollapsed"
          @update:all-collapsed="(value) => (postInstructionsCollapsed = value)"
          @update:model-value="(next) => setField('data.post_instructions', next)"
        />
      </div>
    </Fieldset>

    <Fieldset legend="Scenarios">
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
          <span class="u-muted" style="font-size: 0.85rem">
            Selectable overlays with their own instruction, post instruction, layered image style,
            and opening greetings. Scenarios apply to the chat they are selected in.
          </span>
          <div class="u-flex u-gap-2" style="flex-wrap: wrap">
            <Button label="Add scenario" size="small" severity="secondary" outlined @click="addScenario" />
            <Button
              label="Generate scenario"
              size="small"
              severity="secondary"
              outlined
              @click="openGuided({ step: 'scenario' })"
            />
          </div>
        </div>
        <p v-if="scenarios.length === 0" class="u-muted" style="margin: 0">
          No scenarios yet. The universe instructions serve chats started without a scenario.
        </p>

        <Panel
          v-for="(scenario, scenarioIndex) in scenarios"
          :key="scenarioKey(scenarioIndex)"
          :header="scenario.name || `Scenario ${scenarioIndex + 1}`"
          :toggleable="true"
          :collapsed="expandedKey !== scenarioKey(scenarioIndex)"
          @update:collapsed="(collapsed: boolean) => onScenarioCollapsed(scenarioIndex, collapsed)"
        >
          <template #toggleicon="{ collapsed }">
            <ChevronRightIcon v-if="collapsed" width="14" height="14" aria-hidden="true" />
            <ChevronDownIcon v-else width="14" height="14" aria-hidden="true" />
          </template>
          <template #header>
            <strong class="u-truncate u-grow">{{ scenario.name || `Scenario ${scenarioIndex + 1}` }}</strong>
          </template>
          <template #icons>
            <Button
              label="Up"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move scenario ${scenarioIndex + 1} up`"
              :disabled="scenarioIndex === 0"
              @click="moveScenario(scenarioIndex, -1)"
            />
            <Button
              label="Down"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move scenario ${scenarioIndex + 1} down`"
              :disabled="scenarioIndex === scenarios.length - 1"
              @click="moveScenario(scenarioIndex, 1)"
            />
            <Button
              label="Remove"
              size="small"
              severity="danger"
              text
              :aria-label="`Remove scenario ${scenarioIndex + 1}`"
              @click="removeScenario(scenarioIndex)"
            />
          </template>

          <div class="u-col u-gap-3">
            <div class="u-col u-gap-1">
              <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.name`)">Scenario name <span aria-hidden="true">*</span></label>
              <InputText
                :id="fieldDomId(`data.scenarios.${scenarioIndex}.name`)"
                :data-field="`data.scenarios.${scenarioIndex}.name`"
                :model-value="scenario.name ?? ''"
                @update:model-value="(next: string | undefined) => updateScenario(scenarioIndex, { name: next ?? '' })"
              />
            </div>
            <div class="u-col u-gap-1">
              <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.note`)">Note</label>
              <InputText
                :id="fieldDomId(`data.scenarios.${scenarioIndex}.note`)"
                :data-field="`data.scenarios.${scenarioIndex}.note`"
                :model-value="scenario.note ?? ''"
                placeholder="Optional one-line note"
                @update:model-value="(next: string | undefined) => updateScenario(scenarioIndex, { note: next ?? '' })"
              />
            </div>
            <div class="u-col u-gap-1">
              <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.instruction`)">Instruction</label>
              <Textarea
                :id="fieldDomId(`data.scenarios.${scenarioIndex}.instruction`)"
                :data-field="`data.scenarios.${scenarioIndex}.instruction`"
                :model-value="scenario.instruction ?? ''"
                :rows="4"
                style="width: 100%"
                @update:model-value="(next: string | undefined) => updateScenario(scenarioIndex, { instruction: next ?? '' })"
              />
            </div>
            <div class="u-col u-gap-1">
              <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.post_instruction`)">Post instruction</label>
              <Textarea
                :id="fieldDomId(`data.scenarios.${scenarioIndex}.post_instruction`)"
                :data-field="`data.scenarios.${scenarioIndex}.post_instruction`"
                :model-value="scenario.post_instruction ?? ''"
                :rows="3"
                style="width: 100%"
                @update:model-value="(next: string | undefined) => updateScenario(scenarioIndex, { post_instruction: next ?? '' })"
              />
            </div>
            <div class="u-col u-gap-1" style="min-width: 12rem">
              <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.image_style`)">Image style</label>
              <InputText
                :id="fieldDomId(`data.scenarios.${scenarioIndex}.image_style`)"
                :data-field="`data.scenarios.${scenarioIndex}.image_style`"
                :model-value="scenario.image_style ?? ''"
                placeholder="Layered over profile image style"
                @update:model-value="(next: string | undefined) => updateScenario(scenarioIndex, { image_style: next ?? '' })"
              />
              <small class="u-muted">
                Scenario image style is layered over the profile image style and injected alongside
                the image generation prompt (built-in -> profile -> scenario -> target connection ->
                chat override).
              </small>
            </div>

            <Fieldset legend="Greetings">
              <div class="u-col u-gap-2">
                <div class="u-flex u-gap-2" style="justify-content: flex-end; flex-wrap: wrap">
                  <Button label="Add greeting" size="small" severity="secondary" outlined @click="addGreeting(scenarioIndex)" />
                  <Button
                    label="Generate greetings"
                    size="small"
                    severity="secondary"
                    outlined
                    @click="
                      openGuided({
                        step: 'greeting',
                        targetScenario: (scenario.name ?? '').trim() || null,
                      })
                    "
                  />
                </div>
                <p v-if="greetingsFor(scenario).length === 0" class="u-muted" style="margin: 0">
                  No greetings yet. The first greeting seeds the chat's opening message.
                </p>
                <div
                  v-for="(greeting, greetingIndex) in greetingsFor(scenario)"
                  :key="greetingIndex"
                  class="u-col u-gap-2"
                  style="border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.2)); border-radius: 6px; padding: 0.5rem"
                >
                  <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
                    <strong style="font-size: 0.85rem">Greeting {{ greetingIndex + 1 }}</strong>
                    <div class="u-flex u-gap-1">
                      <Button
                        label="Up"
                        size="small"
                        severity="secondary"
                        text
                        :aria-label="`Move greeting ${greetingIndex + 1} up`"
                        :disabled="greetingIndex === 0"
                        @click="moveGreeting(scenarioIndex, greetingIndex, -1)"
                      />
                      <Button
                        label="Down"
                        size="small"
                        severity="secondary"
                        text
                        :aria-label="`Move greeting ${greetingIndex + 1} down`"
                        :disabled="greetingIndex === greetingsFor(scenario).length - 1"
                        @click="moveGreeting(scenarioIndex, greetingIndex, 1)"
                      />
                      <Button
                        label="Remove"
                        size="small"
                        severity="danger"
                        text
                        :aria-label="`Remove greeting ${greetingIndex + 1}`"
                        @click="removeGreeting(scenarioIndex, greetingIndex)"
                      />
                    </div>
                  </div>
                  <div class="u-col u-gap-1">
                    <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.greetings.${greetingIndex}`)">
                      First message text
                    </label>
                    <Textarea
                      :id="fieldDomId(`data.scenarios.${scenarioIndex}.greetings.${greetingIndex}`)"
                      :data-field="`data.scenarios.${scenarioIndex}.greetings.${greetingIndex}`"
                      :model-value="greeting"
                      :rows="3"
                      style="width: 100%"
                      @update:model-value="(next: string | undefined) => updateGreeting(scenarioIndex, greetingIndex, next)"
                    />
                  </div>
                </div>
              </div>
            </Fieldset>
          </div>
        </Panel>
      </div>
    </Fieldset>

    <Fieldset legend="Guided generation">
      <div class="u-col u-gap-2">
        <p class="u-muted" style="margin: 0; font-size: 0.85rem">
          Opens the guided dialog with the current draft as host context. Accepted universe,
          scenario, and greeting results merge into this draft; Save is the only write.
        </p>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap">
          <Button
            label="Open guided generation"
            size="small"
            severity="secondary"
            outlined
            @click="openGuided()"
          />
        </div>
      </div>
    </Fieldset>
  </div>
</template>
