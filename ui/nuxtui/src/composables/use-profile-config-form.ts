import { computed, onMounted, reactive } from 'vue';
import type { Provenance } from '@/contracts/wire.generated';
import type { FooterConflict } from '@/components/container/types';
import { useConfigForm } from '@/composables/config-form';
import type { ConfigFormSnapshot } from '@/composables/config-form';
import {
  PROFILE_CONFIG_DRAFT_KIND,
  buildProfileTabPatch,
  formatEffectiveSummary,
  isLeafStored,
  profileFieldDefs,
  overlayDraftOnEffective,
  profileDraftFromConflictCurrent,
  profileSnapshotFromCurrent,
  profileTabDraftFromValues,
  provenanceByPath,
  removeDraftLeaf,
  roleConnectionOptions,
  resolveRoleDefault,
  setDraftLeaf,
  useCollectionsStore,
  useGuidedStore,
  useSettingsStore,
  validateProfileTab,
} from '@/stores';
import type {
  DraftEcho,
  FieldIssue,
  ProfileFormTab,
  RoleConnectionOption,
  RoleDefaultResolution,
  RoleKind,
  UiError,
} from '@/stores';
import { getByPath, isRecord, jsonEqual } from '@/stores/helpers';

// Profile tab controller for Defaults, Global Queue, Images, Scroll, and
// Compression: thin domain adapter over the shared config-form controller
// (draft/CAS/conflict/local-error scaffold). Owns sparse stored draft mapping
// (kind `profile_config`, id tab), focused validation, effective/provenance
// helpers, role defaults, and profile form loads; stores remain the single
// owners of config/effective/defaults/connections.

export interface ProfileConfigFormController {
  readonly tab: ProfileFormTab;
  readonly ready: boolean;
  readonly loading: boolean;
  readonly loadError: string;
  readonly value: Record<string, unknown>;
  readonly baseline: Record<string, unknown>;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly error: UiError | null;
  readonly conflict: FooterConflict | null;
  readonly stale: boolean;
  readonly refreshing: boolean;
  readonly refreshError: string;
  readonly validationIssues: FieldIssue[];
  readonly fieldErrors: Record<string, string>;
  readonly footerError: string;
  readonly saveDisabled: boolean;
  readonly hasLocalErrors: boolean;
  readonly syncToken: number;
  retryLoad(): Promise<void>;
  refresh(): Promise<void>;
  save(): Promise<void>;
  reload(): Promise<void>;
  overwrite(): Promise<void>;
  cancel(): void;
  setField(path: string, value: unknown): void;
  clearFields(paths: readonly string[]): void;
  resetField(path: string): void;
  replaceDraft(next: Record<string, unknown>): void;
  setLocalErrors(key: string, errors: readonly string[]): void;
  hasStoredLeaf(path: string): boolean;
  canResetField(path: string): boolean;
  leafValue(path: string): unknown;
  effectiveValue(path: string): unknown;
  effectiveSummary(path: string): string;
  prospectiveValues(): Record<string, unknown>;
  seedFor(path: string): Provenance | null;
  resolveRole(kind: RoleKind): RoleDefaultResolution;
  roleOptions(kind: RoleKind, assignedId?: string | null): RoleConnectionOption[];
  fieldError(path: string): string;
}

export function useProfileConfigForm(tab: ProfileFormTab): ProfileConfigFormController {
  const settings = useSettingsStore();
  const collections = useCollectionsStore();
  const guided = tab === 'defaults' ? useGuidedStore() : null;
  const prefilled = new Set(profileFieldDefs(tab).filter((def) => def.prefill).map((def) => def.path));

  // A prefilled text stored empty means its default, the same as none stored.
  function storedDraft(values: Record<string, unknown> | null | undefined): Record<string, unknown> {
    let draft = profileTabDraftFromValues(values, tab);
    for (const path of prefilled) {
      if (getByPath(draft, path) === '') draft = removeDraftLeaf(draft, path);
    }
    return draft;
  }

  const configLoaded = computed(
    () => settings.profileConfigLoaded && settings.profileConfig !== null,
  );
  const ready = computed(
    () => configLoaded.value && settings.defaultsLoaded && settings.loaded,
  );
  const snapshot = computed<ConfigFormSnapshot<Record<string, unknown>> | null>(() => {
    const config = settings.profileConfig;
    if (!config) return null;
    return { value: storedDraft(config.values), revision: config.revision };
  });

  // Shipped values of the profile and scroll catalogs: what a field means when
  // nothing is stored, and what Reset restores.
  const shippedDefaults = computed<Record<string, unknown>>(() => {
    let merged: Record<string, unknown> = {};
    for (const id of ['profile', 'scroll']) {
      const catalog = settings.defaults?.configs.find((entry) => entry.id === id);
      if (catalog) merged = overlayDraftOnEffective(merged, catalog.values);
    }
    for (const [kind, shipped] of Object.entries(guided?.catalog?.shipped ?? {})) {
      merged = setDraftLeaf(merged, `guided.${kind}.template`, shipped.template);
      merged = setDraftLeaf(merged, `guided.${kind}.schema`, JSON.stringify(shipped.schema, null, 2));
    }
    return merged;
  });

  // Default for a path: the shipped catalog value, else (when the server holds
  // no leaf of its own) the effective value it is inheriting.
  function defaultFor(path: string, baseline: unknown): unknown {
    const shipped = getByPath(shippedDefaults.value, path);
    if (shipped !== undefined && shipped !== null) return shipped;
    if (isRecord(baseline) && isLeafStored(baseline, path)) return undefined;
    return getByPath(settings.effectiveValues, path) ?? undefined;
  }

  function meaningOf(value: Record<string, unknown>, baseline: unknown, path: string): unknown {
    return getByPath(value, path) ?? defaultFor(path, baseline);
  }

  const form = useConfigForm<Record<string, unknown>>({
    equals: (value, baseline) =>
      profileFieldDefs(tab).every((def) =>
        jsonEqual(meaningOf(value, baseline, def.path), meaningOf(baseline, baseline, def.path)),
      ),
    kind: PROFILE_CONFIG_DRAFT_KIND,
    id: tab,
    ready: () => ready.value,
    snapshotReady: () => configLoaded.value,
    // Load errors are first-load only: once ready, refresh failures surface
    // via the controller's inline refreshError while content stays mounted.
    loadError: () =>
      ready.value
        ? null
        : (settings.profileConfigError ?? settings.defaultsError ?? settings.error ?? null),
    snapshot: () => snapshot.value,
    retryLoad: () => settings.ensureProfileFormLoaded(),
    refresh: async () => {
      if (!ready.value) {
        await settings.ensureProfileFormLoaded();
        return;
      }
      const result = await settings.reloadProfileConfig();
      if (!result.ok) throw result.error;
    },
    validate: (value, baseline) =>
      validateProfileTab(tab, {
        draft: value,
        baseline,
        effectiveValues: settings.effectiveValues,
        connections: settings.connections,
      }),
    save: async ({ value, baseline, expectedRevision }) => {
      const body = buildProfileTabPatch(tab, baseline, value, expectedRevision);
      const result = await settings.patchProfileConfig(body);
      if (!result.ok) throw result.error;
      return {
        value: storedDraft(result.value.values),
        revision: result.value.revision,
      };
    },
    load: async () => {
      const result = await settings.reloadProfileConfig();
      if (!result.ok) throw result.error;
      return {
        value: storedDraft(result.value.values),
        revision: result.value.revision,
      };
    },
    adopt: (current): DraftEcho<Record<string, unknown>> | null => {
      const mapped = profileDraftFromConflictCurrent(tab, current);
      if (mapped) return { value: storedDraft(mapped.values), revision: mapped.revision };
      const snapshotCurrent = profileSnapshotFromCurrent(current);
      if (!snapshotCurrent) return null;
      return {
        value: storedDraft(snapshotCurrent.values),
        revision: snapshotCurrent.revision,
      };
    },
    setField: (prev, path, next) => setDraftLeaf(isRecord(prev) ? prev : {}, path, next),
    clearFields: (prev, paths) => {
      let next: Record<string, unknown> = isRecord(prev) ? prev : {};
      for (const path of paths) next = removeDraftLeaf(next, path);
      return next;
    },
  });

  // Effective values as they would read after saving the draft: a leaf the
  // draft removed falls back to its default, not to the still-stored value.
  const prospective = computed(() => {
    let base = settings.effectiveValues ?? {};
    for (const def of profileFieldDefs(tab)) {
      if (isLeafStored(form.value.value, def.path)) continue;
      if (!isLeafStored(form.baseline.value, def.path)) continue;
      const fallback = defaultFor(def.path, form.baseline.value);
      base = fallback === undefined
        ? removeDraftLeaf(base, def.path)
        : setDraftLeaf(base, def.path, fallback);
    }
    return overlayDraftOnEffective(base, form.value.value);
  });
  const provenanceMap = computed(() => provenanceByPath(settings.defaults?.provenance ?? null));

  function hasStoredLeaf(path: string): boolean {
    return isLeafStored(form.value.value, path);
  }

  // Only a value that reads differently from its default can be reset; a
  // stored copy of the default (seeded profiles) is not an override.
  function canResetField(path: string): boolean {
    if (!isLeafStored(form.value.value, path)) return false;
    return !jsonEqual(getByPath(form.value.value, path), defaultFor(path, form.baseline.value));
  }

  // Show the default itself where the server already stores a leaf, so the
  // control reads the restored value; otherwise drop the draft leaf.
  // A prefilled text is never stored as a copy, so later shipped texts apply.
  function resetField(path: string): void {
    const fallback = getByPath(shippedDefaults.value, path);
    if (
      !prefilled.has(path) && fallback !== undefined && fallback !== null && fallback !== '' &&
      isLeafStored(form.baseline.value, path)
    ) {
      form.setField(path, fallback);
    } else {
      form.clearFields([path]);
    }
    form.syncControls();
  }

  function setField(path: string, value: unknown): void {
    const isDefault = prefilled.has(path) && value === getByPath(shippedDefaults.value, path);
    form.setField(path, isDefault ? undefined : value);
  }

  function leafValue(path: string): unknown {
    return getByPath(form.value.value, path);
  }

  function effectiveValue(path: string): unknown {
    const value = getByPath(prospective.value, path);
    return prefilled.has(path) && !value ? getByPath(shippedDefaults.value, path) : value;
  }

  function effectiveSummary(path: string): string {
    return formatEffectiveSummary(effectiveValue(path));
  }

  function prospectiveValues(): Record<string, unknown> {
    return prospective.value;
  }

  function seedFor(path: string): Provenance | null {
    return provenanceMap.value[path] ?? null;
  }

  function resolveRole(kind: RoleKind): RoleDefaultResolution {
    return resolveRoleDefault(kind, {
      effectiveValues: prospective.value,
      storedValues: form.value.value,
      connections: settings.connections,
    });
  }

  function roleOptions(kind: RoleKind, assignedId?: string | null): RoleConnectionOption[] {
    return roleConnectionOptions(settings.connections, kind, assignedId);
  }

  onMounted(() => {
    // Mount revalidation: initial full load on first mount, otherwise refetch
    // the server snapshot once; no polling and no duplicate initial load.
    void form.refresh();
    if (tab === 'defaults') {
      void guided?.loadCatalog();
      void collections.ensureLoaded('characters');
      void collections.ensureLoaded('promptbook');
      void collections.ensureLoaded('lorebooks');
    }
  });

  const controller = reactive({
    tab,
    ready: form.ready,
    loading: form.loading,
    loadError: form.loadError,
    value: form.value,
    baseline: form.baseline,
    dirty: form.dirty,
    saving: form.saving,
    error: form.error,
    conflict: form.conflict,
    stale: form.stale,
    refreshing: form.refreshing,
    refreshError: form.refreshError,
    validationIssues: form.validationIssues,
    fieldErrors: form.fieldErrors,
    footerError: form.footerError,
    saveDisabled: form.saveDisabled,
    hasLocalErrors: form.hasLocalErrors,
    syncToken: form.syncToken,
    retryLoad: form.retryLoad,
    refresh: form.refresh,
    save: form.save,
    reload: form.reload,
    overwrite: form.overwrite,
    cancel: form.cancel,
    setField,
    clearFields: form.clearFields,
    resetField,
    replaceDraft: form.replaceDraft,
    setLocalErrors: form.setLocalErrors,
    hasStoredLeaf,
    canResetField,
    leafValue,
    effectiveValue,
    effectiveSummary,
    prospectiveValues,
    seedFor,
    resolveRole,
    roleOptions,
    fieldError: form.fieldError,
  });
  return controller as unknown as ProfileConfigFormController;
}
