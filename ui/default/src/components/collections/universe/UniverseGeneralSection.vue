<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Button,
  Fieldset,
  InputText,
  MultiSelect,
  Textarea,
} from 'openvue';
import { useCollectionsStore, useGuidedStore } from '@/stores';
import type { InstructionSet, Scenario } from '@/contracts/wire.generated';
import {
  PROMPT_SCOPE_OPTIONS,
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

// Universe General section (real universe.CardData shape): identity/tags on
// the card, note/example/party_example and instruction sets under `data`,
// selectable scenarios (name/note/instruction/post_instruction/image_style/
// scope/greeting strings), and the guided generation launch.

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

function toggleScenario(index: number): void {
  const key = scenarioKey(index);
  expandedKey.value = expandedKey.value === key ? null : key;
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
    scope: [],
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

function scenarioScope(scenario: Scenario): string[] {
  return asArray<unknown>(scenario.scope).filter((entry): entry is string => typeof entry === 'string');
}

function setScenarioScope(index: number, next: unknown): void {
  const scope = asArray<unknown>(next).filter((entry): entry is string => typeof entry === 'string');
  updateScenario(index, { scope });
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

function openGuided(): void {
  guided.openDialog({
    surface: 'library:universes',
    entityKind: 'universes',
    entityId: typeof value.value.id === 'string' ? value.value.id : null,
    draft: toJsonSafeObject(value.value),
  });
}
</script>

<template>
  <div class="u-col u-gap-3">
    <Fieldset legend="General">
      <div class="u-col u-gap-3">
        <div class="u-col u-gap-1">
          <label :for="fieldDomId('name')">Name <span aria-hidden="true">*</span></label>
          <InputText
            :id="fieldDomId('name')"
            data-field="name"
            :model-value="String(value.name ?? '')"
            @update:model-value="(next: string | undefined) => setField('name', next ?? '')"
          />
          <small class="u-muted">
            On save the server stamps the canonical date-code name; display names never start
            with a date code.
          </small>
        </div>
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

        <Fieldset legend="Advanced" toggleable :collapsed="true">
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
            </div>
            <div class="u-col u-gap-1">
              <label :for="fieldDomId('data.party_example')">Party example text</label>
              <Textarea
                :id="fieldDomId('data.party_example')"
                data-field="data.party_example"
                :model-value="typeof data.party_example === 'string' ? data.party_example : ''"
                :rows="3"
                style="width: 100%"
                @update:model-value="(next: string | undefined) => setField('data.party_example', next ?? '')"
              />
            </div>
          </div>
        </Fieldset>
      </div>
    </Fieldset>

    <Fieldset legend="Instruction sets">
      <InstructionSetList
        :model-value="instructionSets"
        label="Instruction sets"
        add-label="Add instruction set"
        path-prefix="data.instructions"
        @update:model-value="(next) => setField('data.instructions', next)"
      />
    </Fieldset>

    <Fieldset legend="Post instructions">
      <InstructionSetList
        :model-value="postInstructions"
        label="Post instructions"
        add-label="Add post instruction"
        empty-text="No post instructions yet."
        path-prefix="data.post_instructions"
        @update:model-value="(next) => setField('data.post_instructions', next)"
      />
    </Fieldset>

    <Fieldset legend="Scenarios">
      <div class="u-col u-gap-2">
        <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
          <span class="u-muted" style="font-size: 0.85rem">
            Selectable overlays with their own instruction, post instruction, image style, scope,
            and opening greetings.
          </span>
          <Button label="Add scenario" size="small" severity="secondary" outlined @click="addScenario" />
        </div>
        <p v-if="scenarios.length === 0" class="u-muted" style="margin: 0">
          No scenarios yet. The universe instructions serve chats started without a scenario.
        </p>

        <div
          v-for="(scenario, scenarioIndex) in scenarios"
          :key="scenarioKey(scenarioIndex)"
          class="u-col u-gap-2"
          style="border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25)); border-radius: 8px; padding: 0.5rem"
        >
          <div class="u-flex u-gap-2" style="align-items: center; flex-wrap: wrap">
            <Button
              :label="expandedKey === scenarioKey(scenarioIndex) ? 'Collapse' : 'Expand'"
              size="small"
              severity="secondary"
              text
              :aria-expanded="expandedKey === scenarioKey(scenarioIndex)"
              @click="toggleScenario(scenarioIndex)"
            />
            <strong class="u-truncate u-grow">{{ scenario.name || `Scenario ${scenarioIndex + 1}` }}</strong>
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
          </div>

          <div v-if="expandedKey === scenarioKey(scenarioIndex)" class="u-col u-gap-3">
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
            <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
              <div class="u-col u-gap-1" style="min-width: 12rem">
                <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.image_style`)">Image style</label>
                <InputText
                  :id="fieldDomId(`data.scenarios.${scenarioIndex}.image_style`)"
                  :data-field="`data.scenarios.${scenarioIndex}.image_style`"
                  :model-value="scenario.image_style ?? ''"
                  placeholder="Overrides profile image style"
                  @update:model-value="(next: string | undefined) => updateScenario(scenarioIndex, { image_style: next ?? '' })"
                />
              </div>
              <div class="u-col u-gap-1" style="min-width: 12rem">
                <label :for="fieldDomId(`data.scenarios.${scenarioIndex}.scope`)">Surfaces / scopes</label>
                <MultiSelect
                  :input-id="fieldDomId(`data.scenarios.${scenarioIndex}.scope`)"
                  :model-value="scenarioScope(scenario)"
                  :options="PROMPT_SCOPE_OPTIONS"
                  option-label="label"
                  option-value="value"
                  display="chip"
                  placeholder="All surfaces"
                  size="small"
                  @update:model-value="(next: unknown) => setScenarioScope(scenarioIndex, next)"
                />
              </div>
            </div>

            <Fieldset legend="Greetings">
              <div class="u-col u-gap-2">
                <div class="u-flex" style="justify-content: flex-end">
                  <Button label="Add greeting" size="small" severity="secondary" outlined @click="addGreeting(scenarioIndex)" />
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
        </div>
      </div>
    </Fieldset>

    <Fieldset legend="Guided generation">
      <div class="u-col u-gap-2">
        <p class="u-muted" style="margin: 0; font-size: 0.85rem">
          Opens the guided dialog with the current draft as host context. Accepted universe,
          scenario, and greeting results merge into this draft; Save is the only write.
        </p>
        <div class="u-flex u-gap-2" style="flex-wrap: wrap">
          <Button label="Open guided generation" size="small" severity="secondary" outlined @click="openGuided" />
        </div>
      </div>
    </Fieldset>
  </div>
</template>
