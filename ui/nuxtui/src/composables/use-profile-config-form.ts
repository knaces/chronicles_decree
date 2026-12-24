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
import { getByPath, isRecord } from '@/stores/helpers';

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
  readonly savedMessage: string;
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

  const configLoaded = computed(
    () => settings.profileConfigLoaded && settings.profileConfig !== null,
  );
  const ready = computed(
    () => configLoaded.value && settings.defaultsLoaded && settings.loaded,
  );
  const snapshot = computed<ConfigFormSnapshot<Record<string, unknown>> | null>(() => {
    const config = settings.profileConfig;
    if (!config) return null;
    return { value: profileTabDraftFromValues(config.values, tab), revision: config.revision };
  });

  const form = useConfigForm<Record<string, unknown>>({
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
        value: profileTabDraftFromValues(result.value.values, tab),
        revision: result.value.revision,
      };
    },
    load: async () => {
      const result = await settings.reloadProfileConfig();
      if (!result.ok) throw result.error;
      return {
        value: profileTabDraftFromValues(result.value.values, tab),
        revision: result.value.revision,
      };
    },
    adopt: (current): DraftEcho<Record<string, unknown>> | null => {
      const mapped = profileDraftFromConflictCurrent(tab, current);
      if (mapped) return { value: mapped.values, revision: mapped.revision };
      const snapshotCurrent = profileSnapshotFromCurrent(current);
      if (!snapshotCurrent) return null;
      return {
        value: profileTabDraftFromValues(snapshotCurrent.values, tab),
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

  const prospective = computed(() =>
    overlayDraftOnEffective(settings.effectiveValues, form.value.value),
  );
  const provenanceMap = computed(() => provenanceByPath(settings.defaults?.provenance ?? null));

  function hasStoredLeaf(path: string): boolean {
    return isLeafStored(form.value.value, path);
  }

  // Reset (clearFields -> removeDraftLeaf) deletes the draft leaf so the row
  // falls back to its inherited effective value. Any authored draft leaf is
  // an override and is revertible, even when it equals the inherited value
  // (e.g. a boolean toggled on then back off still writes an explicit leaf);
  // rows without a draft leaf have nothing to revert.
  function canResetField(path: string): boolean {
    return isLeafStored(form.value.value, path);
  }

  function leafValue(path: string): unknown {
    return getByPath(form.value.value, path);
  }

  function effectiveValue(path: string): unknown {
    return getByPath(prospective.value, path);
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
    savedMessage: form.savedMessage,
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
    setField: form.setField,
    clearFields: form.clearFields,
    resetField: form.resetField,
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
