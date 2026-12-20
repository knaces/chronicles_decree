import { computed, reactive, ref } from 'vue';
import type { FooterConflict } from '@/components/container/types';
import { useConfigForm } from '@/composables/config-form';
import type { ConfigFormSnapshot } from '@/composables/config-form';
import {
  COMPRESSION_SERVER_DRAFT_ID,
  SYSTEM_CONFIG_DRAFT_KIND,
  SYSTEM_DRAFT_ID,
  buildSystemPatch,
  systemDraftFromValues,
  systemOwnedPaths,
  systemValidationSummary,
  validateSystemDraft,
} from './admin-system-catalog';
import type {
  SystemDraft,
  SystemLeafDef,
  SystemSection,
  SystemSelectOption,
} from './admin-system-catalog';
import { buildRestartBanner, systemSavedFeedback } from './admin-feedback';
import type { RestartBannerState } from './admin-feedback';
import { useAdminStore } from '@/stores';
import type { DraftEcho, FieldIssue, UiError } from '@/stores';
import { isRecord } from '@/stores/helpers';

// Shared controller for the Admin System and Compression server policy forms:
// thin domain adapter over the shared config-form controller (draft/CAS/
// conflict/local-error scaffold). Owns the disjoint owned leaf subsets of the
// CAS system-config document (kind `system_config`, id = section), flat leaf
// addressing, save feedback, and the restart banner driven by the save
// response plus `/admin/status`; the Admin store remains the single owner of
// systemConfig + status.

export interface SystemConfigFormController {
  readonly section: SystemSection;
  readonly key: string;
  readonly ready: boolean;
  readonly loading: boolean;
  readonly loadError: string;
  readonly value: SystemDraft;
  readonly baseline: SystemDraft;
  readonly dirty: boolean;
  readonly saving: boolean;
  readonly error: UiError | null;
  readonly conflict: FooterConflict | null;
  readonly stale: boolean;
  readonly validationIssues: FieldIssue[];
  readonly fieldErrors: Record<string, string>;
  readonly validationSummary: string;
  readonly footerError: string;
  readonly saveDisabled: boolean;
  readonly hasLocalErrors: boolean;
  readonly syncToken: number;
  readonly savedFeedback: string;
  readonly lastSavedRestartRequired: boolean;
  readonly restartBanner: RestartBannerState;
  retryLoad(): Promise<void>;
  save(): Promise<void>;
  reload(): Promise<void>;
  overwrite(): Promise<void>;
  cancel(): void;
  setField(path: string, value: unknown): void;
  setLocalErrors(path: string, errors: readonly string[]): void;
  fieldError(path: string): string;
  leafValue(path: string): unknown;
}

export function useSystemConfigForm(section: SystemSection): SystemConfigFormController {
  const admin = useAdminStore();
  const id = section === 'system' ? SYSTEM_DRAFT_ID : COMPRESSION_SERVER_DRAFT_ID;
  const paths = systemOwnedPaths(section);

  const ready = computed(() => admin.systemConfigLoaded && admin.systemConfig !== null);
  const snapshot = computed<ConfigFormSnapshot<SystemDraft> | null>(() => {
    const config = admin.systemConfig;
    if (!config) return null;
    return { value: systemDraftFromValues(config.values, paths), revision: config.revision };
  });

  const lastSavedRestartRequired = ref(false);
  const savedFeedback = ref('');
  const restartBanner = computed<RestartBannerState>(() =>
    buildRestartBanner(lastSavedRestartRequired.value, admin.status),
  );

  function resetSavedState(): void {
    lastSavedRestartRequired.value = false;
    savedFeedback.value = '';
  }

  const form = useConfigForm<SystemDraft>({
    kind: SYSTEM_CONFIG_DRAFT_KIND,
    id,
    ready: () => ready.value,
    loadError: () => (ready.value ? null : admin.systemConfigError),
    snapshot: () => snapshot.value,
    retryLoad: () => admin.loadSystemConfig(true),
    validate: (value) => validateSystemDraft(section, value),
    fieldErrors: (issues) => {
      const errors: Record<string, string> = {};
      for (const issue of issues) {
        if (!errors[issue.path]) errors[issue.path] = issue.message;
      }
      return errors;
    },
    save: async ({ value, baseline, expectedRevision }) => {
      const patch = buildSystemPatch(baseline, value);
      if (Object.keys(patch).length === 0 && admin.systemConfig) {
        // Normalized no-op (for example whitespace-only text edits): adopt the
        // server snapshot without bumping the CAS revision.
        return {
          value: systemDraftFromValues(admin.systemConfig.values, paths),
          revision: admin.systemConfig.revision,
        };
      }
      const result = await admin.saveSystemConfig({ expected_revision: expectedRevision, patch });
      if (!result.ok) throw result.error;
      lastSavedRestartRequired.value = result.value.restart_required;
      return {
        value: systemDraftFromValues(result.value.values, paths),
        revision: result.value.revision,
      };
    },
    load: async (): Promise<DraftEcho<SystemDraft>> => {
      await admin.loadSystemConfig(true);
      if (admin.systemConfigError) throw admin.systemConfigError;
      const config = admin.systemConfig;
      if (!config) {
        const missing: UiError = {
          message: 'System configuration is not loaded.',
          code: 'not_found',
        };
        throw missing;
      }
      return { value: systemDraftFromValues(config.values, paths), revision: config.revision };
    },
    adopt: (current): DraftEcho<SystemDraft> | null => {
      if (!isRecord(current)) return null;
      const values = current.values;
      const revision = current.revision;
      if (!isRecord(values) || typeof revision !== 'number' || !Number.isFinite(revision)) {
        return null;
      }
      return { value: systemDraftFromValues(values, paths), revision };
    },
    syncControlsOnSave: true,
    beforeSave: resetSavedState,
    afterSave: async (result) => {
      if (!result.ok) return;
      savedFeedback.value = systemSavedFeedback(section, lastSavedRestartRequired.value);
      await admin.loadStatus(true);
    },
    beforeOverwrite: resetSavedState,
    afterOverwrite: async (result) => {
      if (!result.ok) return;
      savedFeedback.value = systemSavedFeedback(section, lastSavedRestartRequired.value);
      await admin.loadStatus(true);
    },
    afterReload: (result) => {
      if (result.ok) resetSavedState();
    },
    afterCancel: () => {
      savedFeedback.value = '';
    },
  });

  const validationSummary = computed(() => systemValidationSummary(form.validationIssues.value));

  function leafValue(path: string): unknown {
    return form.value.value[path];
  }

  const controller = reactive({
    section,
    key: form.key,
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
    validationIssues: form.validationIssues,
    fieldErrors: form.fieldErrors,
    validationSummary,
    footerError: form.footerError,
    saveDisabled: form.saveDisabled,
    hasLocalErrors: form.hasLocalErrors,
    syncToken: form.syncToken,
    savedFeedback,
    lastSavedRestartRequired,
    restartBanner,
    retryLoad: form.retryLoad,
    save: form.save,
    reload: form.reload,
    overwrite: form.overwrite,
    cancel: form.cancel,
    setField: form.setField,
    setLocalErrors: form.setLocalErrors,
    fieldError: form.fieldError,
    leafValue,
  });
  return controller as unknown as SystemConfigFormController;
}

// Field control bindings shared by both section templates: read draft leaves
// and write typed values or local invalid-input errors through the controller.
export interface SystemFieldBindings {
  textValue(def: SystemLeafDef): string;
  numberValue(def: SystemLeafDef): number | undefined;
  booleanValue(def: SystemLeafDef): boolean;
  stringListValue(def: SystemLeafDef): string[];
  selectValue(def: SystemLeafDef): string;
  optionItems(def: SystemLeafDef): SystemSelectOption[];
  onText(def: SystemLeafDef, value: unknown): void;
  onNumber(def: SystemLeafDef, value: number | null): void;
  onBoolean(def: SystemLeafDef, value: unknown): void;
  onSelect(def: SystemLeafDef, value: unknown): void;
  onStringList(def: SystemLeafDef, value: unknown): void;
  onNumberInvalid(def: SystemLeafDef, message: string | null): void;
  onListInvalid(def: SystemLeafDef, errors: readonly string[]): void;
}

export function useSystemFieldBindings(form: SystemConfigFormController): SystemFieldBindings {
  function raw(def: SystemLeafDef): unknown {
    return form.leafValue(def.path);
  }
  return {
    textValue(def) {
      const current = raw(def);
      return typeof current === 'string' ? current : '';
    },
    numberValue(def) {
      const current = raw(def);
      return typeof current === 'number' && Number.isFinite(current) ? current : undefined;
    },
    booleanValue(def) {
      const current = raw(def);
      return typeof current === 'boolean' ? current : false;
    },
    stringListValue(def) {
      const current = raw(def);
      return Array.isArray(current) &&
        current.every((entry): entry is string => typeof entry === 'string')
        ? [...current]
        : [];
    },
    selectValue(def) {
      const current = raw(def);
      return typeof current === 'string' ? current : '';
    },
    optionItems(def) {
      return (def.options ?? def.itemOptions ?? []).map((option) => ({
        label: option.label,
        value: option.value,
      }));
    },
    onText(def, next) {
      form.setField(def.path, next === null || next === undefined ? '' : String(next));
    },
    onNumber(def, next) {
      if (next === null) {
        form.setLocalErrors(def.path, [`${def.label} is required`]);
        return;
      }
      form.setLocalErrors(def.path, []);
      form.setField(def.path, next);
    },
    onBoolean(def, next) {
      form.setField(def.path, Boolean(next));
    },
    onSelect(def, next) {
      if (typeof next === 'string' && next.length > 0) form.setField(def.path, next);
    },
    onStringList(def, next) {
      if (!Array.isArray(next)) return;
      const entries = next.filter((entry): entry is string => typeof entry === 'string');
      form.setLocalErrors(def.path, []);
      form.setField(def.path, entries);
    },
    onNumberInvalid(def, message) {
      form.setLocalErrors(def.path, message ? [message] : []);
    },
    onListInvalid(def, errors) {
      form.setLocalErrors(def.path, errors);
    },
  };
}
