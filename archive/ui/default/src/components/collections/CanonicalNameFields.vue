<script setup lang="ts">
import { computed, ref, watch } from 'vue';
import { DatePicker, InputText } from 'openvue';
import {
  CANONICAL_NAME_HELP,
  canonicalDisplayError,
  isoDateFromCanonicalName,
  isoDateFromDate,
  isValidIsoDate,
  localDateFromIsoDate,
  stripCanonicalPrefix,
} from '@/stores/canonical-name';

// Shared display-name + creation-date fields for canonical-named library
// entities (universe cards, character sheets, lorebook books). The display
// name binds clean text (canonical prefixes are stripped when drafts are
// populated); the DatePicker parses/encodes the server `created_date`
// (YYYY-MM-DD) which the server turns into the canonical leading date code.

const props = withDefaults(
  defineProps<{
    name: string;
    date: string;
    nameId?: string;
    dateId?: string;
    nameLabel?: string;
    dateLabel?: string;
    disabled?: boolean;
    required?: boolean;
  }>(),
  {
    nameId: 'canonical-name',
    dateId: 'canonical-created-date',
    nameLabel: 'Display name',
    dateLabel: 'Created date',
    disabled: false,
    required: true,
  },
);

const emit = defineEmits<{
  (event: 'update:name', value: string): void;
  (event: 'update:date', value: string): void;
}>();

// Strip a canonical prefix from externally loaded values while preserving
// user-typed text (including an invalid date-code-like prefix) so validation
// can notify instead of silently rewriting the input.
let lastEmittedName: string | null = null;
const displayText = ref(stripCanonicalPrefix(props.name));
watch(
  () => props.name,
  (next) => {
    if (next === lastEmittedName) {
      lastEmittedName = null;
      return;
    }
    displayText.value = stripCanonicalPrefix(next);
  },
);

const effectiveDate = computed(() =>
  isValidIsoDate(props.date) ? props.date : isoDateFromCanonicalName(props.name),
);
const dateValue = computed<Date | null>(() => localDateFromIsoDate(effectiveDate.value));
const prefixError = computed(() => canonicalDisplayError(props.name));

function onNameInput(next: string | undefined): void {
  const value = next ?? '';
  lastEmittedName = value;
  displayText.value = value;
  emit('update:name', value);
}

function onDateInput(
  next: Date | Date[] | Array<Date | null> | null | undefined,
): void {
  const raw = Array.isArray(next) ? (next[0] ?? null) : next ?? null;
  const value = raw instanceof Date ? raw : null;
  emit('update:date', isoDateFromDate(value));
}
</script>

<template>
  <div class="u-col u-gap-1">
    <div class="u-flex u-gap-3" style="flex-wrap: wrap; align-items: flex-start">
      <div class="u-col u-gap-1 u-grow" style="flex: 1 1 14rem; min-width: 11rem">
        <label :for="nameId">
          {{ nameLabel }}
          <span v-if="required" aria-hidden="true">*</span>
        </label>
        <InputText
          :id="nameId"
          data-field="name"
          :model-value="displayText"
          :disabled="disabled"
          :invalid="prefixError !== null"
          placeholder="Display name"
          @update:model-value="onNameInput"
        />
        <small v-if="prefixError" class="field-error" role="alert">{{ prefixError }}</small>
      </div>
      <div class="u-col u-gap-1" style="flex: 0 1 12rem; min-width: 10rem">
        <label :for="dateId">{{ dateLabel }}</label>
        <DatePicker
          :input-id="dateId"
          :model-value="dateValue"
          date-format="yy-mm-dd"
          placeholder="YYYY-MM-DD"
          show-icon
          :disabled="disabled"
          style="width: 100%"
          @update:model-value="onDateInput"
        />
      </div>
    </div>
    <small class="u-muted">{{ CANONICAL_NAME_HELP }}</small>
  </div>
</template>

<style scoped>
.field-error {
  color: var(--p-message-error-color, #dc2626);
  font-size: 0.8rem;
}
</style>
