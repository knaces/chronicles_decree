<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import {
  Button,
  Fieldset,
  InputText,
  Textarea,
} from 'openvue';
import { useCollectionsStore } from '@/stores';
import type { CastRow } from '@/contracts/wire.generated';
import {
  asArray,
  fieldDomId,
  formatTagList,
  isPlainObject,
  moveListItem,
  parseTagList,
  removeListItem,
  updateListItem,
} from '../collection-helpers';

// Universe Cast section over the real universe.CastRow shape: key, name,
// tags, note, personality, example, description/notes insertion blocks
// (lore.Spec shape, triggers preserved in JSON mode), and owned lore entries
// preserved in JSON mode. Reorder/remove controls keep `data.cast` ordered.

const collections = useCollectionsStore();

const value = computed<Record<string, unknown>>(
  () => collections.workspace('universes').draft?.value ?? {},
);
const data = computed<Record<string, unknown>>(() =>
  isPlainObject(value.value.data) ? (value.value.data as Record<string, unknown>) : {},
);
const cast = computed<Record<string, unknown>[]>(() => asArray<Record<string, unknown>>(data.value.cast));

// Per-member tags text while typing (keys are indexes; reorder resets text).
const tagTexts = ref<Record<string, string>>({});
watch(
  () => cast.value.map((member) => formatTagList(member.tags)),
  (formatted) => {
    for (const [index, text] of formatted.entries()) {
      const key = String(index);
      if (tagTexts.value[key] === undefined) tagTexts.value[key] = text;
    }
  },
  { immediate: true },
);

function writeCast(next: Record<string, unknown>[]): void {
  collections.setField('universes', 'data.cast', next);
}

function update(index: number, patch: Partial<CastRow> & Record<string, unknown>): void {
  writeCast(updateListItem(cast.value, index, patch));
}

function resetList(next: Record<string, unknown>[]): void {
  tagTexts.value = {};
  writeCast(next);
}

function add(): void {
  const row: Record<string, unknown> = {
    key: '',
    name: '',
    tags: [],
    note: '',
    personality: '',
    example: '',
    description: { description: '' },
    notes: { description: '' },
  };
  resetList([...cast.value, row]);
}

function remove(index: number): void {
  resetList(removeListItem(cast.value, index));
}

function move(index: number, dir: -1 | 1): void {
  resetList(moveListItem(cast.value, index, dir));
}

function textOf(member: Record<string, unknown>, key: string): string {
  const raw = member[key];
  return typeof raw === 'string' ? raw : '';
}

function contentOf(member: Record<string, unknown>, key: 'description' | 'notes'): string {
  const block = member[key];
  return isPlainObject(block) && typeof block.description === 'string' ? block.description : '';
}

function setContent(index: number, key: 'description' | 'notes', content: string): void {
  const member = cast.value[index];
  if (!member) return;
  const existing = isPlainObject(member[key]) ? (member[key] as Record<string, unknown>) : {};
  update(index, { [key]: { ...existing, description: content } });
}

function onTagsInput(index: number, text: string | undefined): void {
  const key = String(index);
  tagTexts.value[key] = text ?? '';
  update(index, { tags: parseTagList(tagTexts.value[key] ?? '') });
}
</script>

<template>
  <Fieldset legend="Cast">
    <div class="u-col u-gap-2">
      <div class="u-flex u-gap-2" style="align-items: center; justify-content: space-between; flex-wrap: wrap">
        <span class="u-muted" style="font-size: 0.85rem">
          Universe-local cast rows. Each row carries its own description/notes blocks and lore
          entries; edit nested trigger fields and entries in JSON mode.
        </span>
        <Button label="Add cast member" size="small" severity="secondary" outlined @click="add" />
      </div>

      <p v-if="cast.length === 0" class="u-muted" style="margin: 0">No cast members yet.</p>

      <div
        v-for="(member, index) in cast"
        :key="index"
        class="u-col u-gap-2"
        style="border: 1px solid var(--p-content-border-color, rgba(127, 127, 127, 0.25)); border-radius: 8px; padding: 0.5rem"
      >
        <div class="u-flex u-gap-2" style="align-items: flex-end; flex-wrap: wrap">
          <div class="u-col u-gap-1 u-grow" style="min-width: 9rem">
            <label :for="fieldDomId(`data.cast.${index}.name`)">Name <span aria-hidden="true">*</span></label>
            <InputText
              :id="fieldDomId(`data.cast.${index}.name`)"
              :data-field="`data.cast.${index}.name`"
              :model-value="textOf(member, 'name')"
              size="small"
              @update:model-value="(next: string | undefined) => update(index, { name: next ?? '' })"
            />
          </div>
          <div class="u-col u-gap-1" style="min-width: 8rem">
            <label :for="fieldDomId(`data.cast.${index}.key`)">Key <span aria-hidden="true">*</span></label>
            <InputText
              :id="fieldDomId(`data.cast.${index}.key`)"
              :data-field="`data.cast.${index}.key`"
              :model-value="textOf(member, 'key')"
              size="small"
              placeholder="unique key"
              @update:model-value="(next: string | undefined) => update(index, { key: next ?? '' })"
            />
          </div>
          <div class="u-col u-gap-1" style="min-width: 8rem">
            <label :for="fieldDomId(`data.cast.${index}.tags`)">Tags</label>
            <InputText
              :id="fieldDomId(`data.cast.${index}.tags`)"
              :data-field="`data.cast.${index}.tags`"
              :model-value="tagTexts[String(index)] ?? formatTagList(member.tags)"
              size="small"
              placeholder="ally, tavern"
              @update:model-value="(next: string | undefined) => onTagsInput(index, next)"
            />
          </div>
          <div class="u-flex u-gap-1">
            <Button
              label="Up"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move cast member ${index + 1} up`"
              :disabled="index === 0"
              @click="move(index, -1)"
            />
            <Button
              label="Down"
              size="small"
              severity="secondary"
              text
              :aria-label="`Move cast member ${index + 1} down`"
              :disabled="index === cast.length - 1"
              @click="move(index, 1)"
            />
            <Button
              label="Remove"
              size="small"
              severity="danger"
              text
              :aria-label="`Remove cast member ${index + 1}`"
              @click="remove(index)"
            />
          </div>
        </div>

        <div class="u-col u-gap-1">
          <label :for="fieldDomId(`data.cast.${index}.description.description`)">Description</label>
          <Textarea
            :id="fieldDomId(`data.cast.${index}.description.description`)"
            :data-field="`data.cast.${index}.description.description`"
            :model-value="contentOf(member, 'description')"
            :rows="3"
            style="width: 100%"
            @update:model-value="(next: string | undefined) => setContent(index, 'description', next ?? '')"
          />
        </div>
        <div class="u-col u-gap-1">
          <label :for="fieldDomId(`data.cast.${index}.notes.description`)">Notes</label>
          <Textarea
            :id="fieldDomId(`data.cast.${index}.notes.description`)"
            :data-field="`data.cast.${index}.notes.description`"
            :model-value="contentOf(member, 'notes')"
            :rows="2"
            style="width: 100%"
            @update:model-value="(next: string | undefined) => setContent(index, 'notes', next ?? '')"
          />
        </div>

        <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-end">
          <div class="u-col u-gap-1" style="min-width: 9rem">
            <label :for="fieldDomId(`data.cast.${index}.note`)">Note</label>
            <InputText
              :id="fieldDomId(`data.cast.${index}.note`)"
              :data-field="`data.cast.${index}.note`"
              :model-value="textOf(member, 'note')"
              size="small"
              placeholder="one-line note"
              @update:model-value="(next: string | undefined) => update(index, { note: next ?? '' })"
            />
          </div>
          <div class="u-col u-gap-1" style="min-width: 10rem">
            <label :for="fieldDomId(`data.cast.${index}.personality`)">Personality</label>
            <InputText
              :id="fieldDomId(`data.cast.${index}.personality`)"
              :data-field="`data.cast.${index}.personality`"
              :model-value="textOf(member, 'personality')"
              size="small"
              @update:model-value="(next: string | undefined) => update(index, { personality: next ?? '' })"
            />
          </div>
          <div class="u-col u-gap-1 u-grow" style="min-width: 12rem">
            <label :for="fieldDomId(`data.cast.${index}.example`)">Example</label>
            <InputText
              :id="fieldDomId(`data.cast.${index}.example`)"
              :data-field="`data.cast.${index}.example`"
              :model-value="textOf(member, 'example')"
              size="small"
              @update:model-value="(next: string | undefined) => update(index, { example: next ?? '' })"
            />
          </div>
        </div>
      </div>
    </div>
  </Fieldset>
</template>
