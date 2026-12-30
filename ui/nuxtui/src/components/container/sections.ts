// Shared state of the collapsible sections of a page or long form: which are
// open (kept in this browser), what a closed one says about its fields, and
// opening one that holds an error.
import { computed, inject, onScopeDispose, provide, reactive, ref, shallowReactive, toValue, watch } from 'vue';
import type { ComputedRef, InjectionKey, MaybeRefOrGetter } from 'vue';
import { useLocalStorage } from '@vueuse/core';
import { ownKey } from '@/shared/ui-id';

interface SectionHandle {
  isOpen: () => boolean;
  setOpen: (open: boolean) => void;
}

export interface SectionGroupContext {
  id: string;
  sections: Set<SectionHandle>;
  /** The last word was "Expand all": rows of a long list that come later open too. */
  allOpen: boolean;
  setAll: (open: boolean) => void;
}

/** What one field tells its section. */
export interface SectionField {
  label?: string | undefined;
  /** Current value in words; left out of the summary when empty. */
  value?: string | undefined;
  changed?: boolean | undefined;
  error?: boolean | undefined;
  /** Name a link can ask for (see `wantedField`). */
  path?: string | undefined;
}

/** The field a link leads to: its section opens, and the field takes the focus. */
export const wantedField = ref('');
/** The section a link leads to, by its name or title: it opens and comes into view. */
export const wantedSection = ref('');

interface SectionContext {
  fields: Map<symbol, SectionField>;
}

const GROUP: InjectionKey<SectionGroupContext> = Symbol('section-group');
const SECTION: InjectionKey<SectionContext> = Symbol('section');
/** Longer values are texts; the summary says only that they are there. */
const LONGEST_VALUE = 32;

const openSections = useLocalStorage<Record<string, boolean>>(ownKey('chronicles-open-sections'), {});

export function provideSectionGroup(id: string): SectionGroupContext {
  const sections = shallowReactive(new Set<SectionHandle>());
  const group: SectionGroupContext = {
    id,
    sections,
    allOpen: false,
    setAll: (open) => {
      group.allOpen = open;
      sections.forEach((section) => section.setOpen(open));
    },
  };
  provide(GROUP, group);
  return group;
}

export function injectSectionGroup(): SectionGroupContext | undefined {
  return inject(GROUP, undefined);
}

export interface SectionOptions {
  key: MaybeRefOrGetter<string>;
  defaultOpen: MaybeRefOrGetter<boolean>;
  /** List items move and change names: their state lasts while they show. */
  forget?: boolean;
}

export function useSection(options: SectionOptions): {
  open: ComputedRef<boolean>;
  setOpen: (open: boolean) => void;
  summary: ComputedRef<string>;
  changed: ComputedRef<boolean>;
  error: ComputedRef<boolean>;
} {
  const group = injectSectionGroup();
  const own = ref(toValue(options.defaultOpen) || (options.forget === true && group?.allOpen === true));
  const storageKey = computed(() => `${group?.id ?? 'page'}/${toValue(options.key)}`);
  const open = computed(() =>
    options.forget
      ? own.value
      : (openSections.value[storageKey.value] ?? toValue(options.defaultOpen)),
  );
  const setOpen = (next: boolean): void => {
    if (next === open.value) return;
    if (options.forget) own.value = next;
    else openSections.value = { ...openSections.value, [storageKey.value]: next };
  };

  if (group) {
    const handle: SectionHandle = { isOpen: () => open.value, setOpen };
    group.sections.add(handle);
    onScopeDispose(() => group.sections.delete(handle));
  }

  const outer = inject(SECTION, undefined);
  const fields = reactive(new Map<symbol, SectionField>());
  provide(SECTION, { fields });
  const list = computed(() => [...fields.values()]);
  const error = computed(() => list.value.some((field) => field.error));
  // An error nobody can see cannot be fixed.
  watch(error, (now) => now && setOpen(true), { immediate: true });
  watch(
    () => wantedField.value !== '' && list.value.some((field) => field.path === wantedField.value),
    (wanted) => wanted && setOpen(true),
    { immediate: true },
  );
  if (outer) reportTo(outer, () => ({ error: error.value }));

  return {
    open,
    setOpen,
    error,
    changed: computed(() => list.value.some((field) => field.changed)),
    summary: computed(() =>
      list.value
        .filter((field) => field.label && field.value)
        .map(({ label, value = '' }) =>
          value.length > LONGEST_VALUE ? `${label}: set` : `${label}: ${value}`,
        )
        .join(', '),
    ),
  };
}

function reportTo(section: SectionContext, field: () => SectionField): void {
  const id = Symbol('field');
  watch(field, (next) => section.fields.set(id, next), { immediate: true });
  onScopeDispose(() => section.fields.delete(id));
}

/** Report a field to the section it sits in, if any. */
export function useSectionField(field: () => SectionField): void {
  const section = inject(SECTION, undefined);
  if (section) reportTo(section, field);
}
