// Named theme variants and the active theme's token form
// (ui-editor-shell.md 5.5, 9.2.4; E-17, A-17, A-19).
//
// Every variant mutation is a draft edit: Apply, Save as copy, Rename, Delete,
// and Restore shipped all rewrite the `appearance` channel through
// `draft.setValue("appearance", "", next)` and never touch the row. A-19: the
// `theme/active` row is conditional on its integer revision, so an immediate
// command write would advance the revision under a dirty draft and the next
// Save would 409 or drop the new item. Save is the only write.
//
// Refusals come from the owners: `copyThemeItem`/`deleteThemeItem` enforce the
// 12-item cap and the active/last rules, and a projected `themeEnvelopeBytes`
// above `limits.bytesPerUI` is refused with a named inline error instead of
// letting Save surface a 413. Apply while dirty runs the leave guard first
// (`requestSwitch`), so Stay keeps the draft and the active theme.
//
// The preview (A-17) repaints from the draft while `appearance` is dirty and is
// cleared otherwise, on Discard/save, and on unmount; it never writes.

import { useEffect, useMemo, useState } from "react";
import type { ReactElement } from "react";
import {
  Badge,
  Button,
  ColorInput,
  Divider,
  Group,
  NumberInput,
  Select,
  SimpleGrid,
  Slider,
  Stack,
  Switch,
  Tabs,
  Text,
  Textarea,
} from "@mantine/core";
import { useQuery } from "@tanstack/react-query";
import {
  CUSTOM_CSS_POLICY_CAP,
  customCssWithinCap,
  sanitizeCustomCss,
} from "../../design/custom-css";
import { themeEnvelopeBytes } from "../../design/theme-commit";
import { clearThemePreview, setThemePreview } from "../../design/theme-preview";
import {
  COLOR_SCHEMES,
  SIZE_PRESETS,
  THEME_ITEM_CAP,
  UI_CONFIG_LIMITS,
  copyThemeItem,
  createShippedUiConfig,
  deleteThemeItem,
  normalizeUiConfig,
  resolveThemeEnvelope,
} from "../../design/ui-config";
import type {
  ColorScheme,
  SizePreset,
  ThemeEnvelope,
  UiConfig,
} from "../../design/ui-config";
import type { DraftController } from "../../editor/draft-controller";
import { requestSwitch } from "../../editor/leave-guard";
import { confirm, prompt } from "../../shell/dialogs";
import { findRowStore, useRowValue } from "../../state/rows";
import type { SettingsPageContext } from "../page-kit";

/** The one size refusal (E-17): the row budget, never a fabricated 413. */
export const THEME_TOO_LARGE = "This theme would exceed the UI state budget for this UI.";

const THEME_ITEM_CAP_MESSAGE = `This theme list is at its ${THEME_ITEM_CAP}-theme cap. Delete a theme before saving another copy.`;

// `design/ui-config.ts` owns the scheme and preset vocabularies; this section
// only owns their human labels. A second literal union here would be a second
// owner of the same enum.
const COLOR_SCHEME_LABELS: Record<ColorScheme, string> = {
  light: "Light",
  dark: "Dark",
  contrast: "Contrast",
};

const SIZE_PRESET_LABELS: Record<SizePreset, string> = {
  compact: "Compact",
  comfortable: "Comfortable",
  spacious: "Spacious",
};

const COLOR_SCHEME_OPTIONS = COLOR_SCHEMES.map((value) => ({
  value,
  label: COLOR_SCHEME_LABELS[value],
}));

/** `SIZE_PRESETS` insertion order is the display order. */
const SIZE_PRESET_IDS = Object.keys(SIZE_PRESETS) as SizePreset[];

const SIZE_PRESET_OPTIONS = SIZE_PRESET_IDS.map((value) => ({
  value,
  label: SIZE_PRESET_LABELS[value],
}));

function isColorSchemeValue(value: string | null): value is ColorScheme {
  return COLOR_SCHEMES.some((scheme) => scheme === value);
}

function isSizePresetValue(value: string | null): value is SizePreset {
  return SIZE_PRESET_IDS.some((preset) => preset === value);
}

const LINE_HEIGHT_OPTIONS = [
  { value: "0", label: "Browser default" },
  { value: "1.2", label: "1.2" },
  { value: "1.35", label: "1.35" },
  { value: "1.5", label: "1.5" },
  { value: "1.7", label: "1.7" },
  { value: "2", label: "2" },
];

/** The 11 palette entries the form edits; `action` stays derived/shipped. */
const PALETTE_FIELDS = [
  "bg",
  "panel",
  "panelRaised",
  "border",
  "borderStrong",
  "text",
  "muted",
  "accent",
  "danger",
  "success",
  "dialogue",
] as const;

type PaletteField = (typeof PALETTE_FIELDS)[number];

const PALETTE_LABELS: Record<PaletteField, string> = {
  bg: "Background",
  panel: "Panel",
  panelRaised: "Raised panel",
  border: "Border",
  borderStrong: "Strong border",
  text: "Text",
  muted: "Muted text",
  accent: "Accent",
  danger: "Danger",
  success: "Success",
  dialogue: "Dialogue",
};

export interface ThemeVariantsSectionProps {
  context: SettingsPageContext;
  draft: DraftController;
}

function deleteRefusal(reason: "missing-item" | "active-item" | "last-item"): string {
  if (reason === "active-item") {
    return "The active theme cannot be deleted. Apply another theme first.";
  }
  if (reason === "last-item") return "The last theme cannot be deleted.";
  return "That theme no longer exists.";
}

/** Replaces the active item's config, normalizing the edited item (A-19). */
function withActiveConfig(
  envelope: ThemeEnvelope,
  update: (config: UiConfig) => UiConfig,
): ThemeEnvelope {
  const activeId = envelope.themes.some((item) => item.id === envelope.activeId)
    ? envelope.activeId
    : envelope.themes[0]?.id;
  return {
    activeId: envelope.activeId,
    themes: envelope.themes.map((item) =>
      item.id === activeId
        ? { ...item, config: normalizeUiConfig(update(normalizeUiConfig(item.config))) }
        : item,
    ),
  };
}

export function ThemeVariantsSection({
  context,
  draft,
}: ThemeVariantsSectionProps): ReactElement {
  const [error, setError] = useState<string | null>(null);
  const [paletteTab, setPaletteTab] = useState<ColorScheme | null>(null);

  const raw = draft.values.appearance;
  const loaded = raw !== undefined;
  const envelope = useMemo(() => resolveThemeEnvelope(raw).envelope, [raw]);
  const appearanceDirty = draft.form.isDirty("appearance");

  // One cached budget read for the size refusals; the cap is UI policy and the
  // limit is server configuration, so it is not re-read per mutation.
  const budget = useQuery({
    queryKey: ["ui-state", "index", context.uiId, "ui"],
    queryFn: () => context.host.client.index({ scope: "ui" }),
    staleTime: Infinity,
  });
  const budgetBytes = budget.data?.limits.bytesPerUI ?? 0;
  const usageBytes = budget.data?.usage.bytes;

  const safeModeStore = findRowStore(context.host, "prefs", "safeMode");
  const safeMode = useRowValue(safeModeStore) === true;

  // A-17: the draft paints while dirty; a clean surface paints the row again.
  useEffect(() => {
    if (!loaded || !appearanceDirty) {
      clearThemePreview();
      return;
    }
    setThemePreview(envelope);
  }, [loaded, appearanceDirty, envelope]);
  useEffect(() => clearThemePreview, []);

  if (!loaded) {
    return (
      <Stack gap="sm" data-ui-section="appearance">
        <Text fw={600} size="sm">
          Appearance
        </Text>
        <Text size="xs" c="dimmed" data-ui-theme-loading>
          The saved themes are loading.
        </Text>
      </Stack>
    );
  }

  const activeItem =
    envelope.themes.find((item) => item.id === envelope.activeId) ?? envelope.themes[0];
  const config = activeItem.config;
  const paletteScheme = paletteTab ?? config.colorScheme;

  const refuseSize = (next: ThemeEnvelope): string | null =>
    budgetBytes > 0 && themeEnvelopeBytes(next) > budgetBytes ? THEME_TOO_LARGE : null;

  /** The one draft write every mutation goes through (A-19). */
  const apply = (next: ThemeEnvelope): boolean => {
    const refusal = refuseSize(next);
    if (refusal !== null) {
      setError(refusal);
      return false;
    }
    setError(null);
    draft.setValue("appearance", "", next);
    return true;
  };

  function setConfigField<K extends keyof UiConfig>(key: K, value: UiConfig[K]): void {
    apply(withActiveConfig(envelope, (current) => ({ ...current, [key]: value })));
  }

  function setPaletteField(scheme: ColorScheme, field: PaletteField, value: string): void {
    apply(
      withActiveConfig(envelope, (current) => ({
        ...current,
        palettes: {
          ...current.palettes,
          [scheme]: { ...current.palettes[scheme], [field]: value },
        },
      })),
    );
  }

  const applyItem = (id: string): void => {
    apply({ activeId: id, themes: envelope.themes });
  };

  const requestApply = (id: string): void => {
    // Apply while dirty is a switch, not a close: the guard resolves switch or
    // stay, and Stay keeps both the draft and the active theme.
    void requestSwitch(context.surfaceId, id, (key) => {
      applyItem(key);
    });
  };

  const saveAsCopy = (): void => {
    void (async () => {
      const validation = await draft.form.validate();
      if (validation.hasErrors) {
        setError("Fix the highlighted fields before saving a copy of this theme.");
        return;
      }
      const result = copyThemeItem(envelope, activeItem.id);
      if (!result.ok) {
        setError(
          result.reason === "cap"
            ? THEME_ITEM_CAP_MESSAGE
            : "The active theme could not be found, so nothing was copied.",
        );
        return;
      }
      apply(result.envelope);
    })();
  };

  const rename = (): void => {
    prompt({
      title: "Rename theme",
      label: "Theme name",
      initial: activeItem.name,
      validate: (value) => (value.trim() === "" ? "A theme needs a name." : null),
      onSubmit: (value) => {
        const name = value.trim();
        apply({
          activeId: envelope.activeId,
          themes: envelope.themes.map((item) =>
            item.id === activeItem.id ? { ...item, name } : item,
          ),
        });
      },
    });
  };

  const restoreShipped = (): void => {
    confirm({
      title: "Restore shipped theme",
      body: `"${activeItem.name}" returns to the shipped colors, sizing, and tokens; its custom CSS is cleared. This is a draft edit until you save.`,
      confirmLabel: "Restore",
      destructive: true,
      onConfirm: () => {
        apply({
          activeId: envelope.activeId,
          themes: envelope.themes.map((item) =>
            item.id === activeItem.id
              ? { ...item, config: createShippedUiConfig() }
              : item,
          ),
        });
      },
    });
  };

  const removeItem = (id: string): void => {
    const result = deleteThemeItem(envelope, id);
    if (!result.ok) {
      setError(deleteRefusal(result.reason));
      return;
    }
    confirm({
      title: "Delete theme",
      body: `"${envelope.themes.find((item) => item.id === id)?.name ?? id}" is removed from this draft. Save commits the removal; Discard restores it.`,
      confirmLabel: "Delete",
      destructive: true,
      onConfirm: () => {
        const next = deleteThemeItem(envelope, id);
        if (!next.ok) {
          setError(deleteRefusal(next.reason));
          return;
        }
        apply(next.envelope);
      },
    });
  };

  const sanitized = sanitizeCustomCss(config.customCss);
  const cssBytes = new TextEncoder().encode(sanitized.css).length;
  const withinCap = customCssWithinCap(sanitized.css);

  return (
    <Stack gap="md" data-ui-section="appearance">
      <Group justify="space-between" align="flex-start" wrap="wrap" gap="sm">
        <div>
          <Text fw={600} size="sm">
            Appearance
          </Text>
          <Text size="xs" c="dimmed">
            Named themes live in this profile and UI. Save commits the list.
          </Text>
        </div>
        <Group gap="xs" wrap="wrap">
          <Button size="compact-sm" variant="default" onClick={saveAsCopy} data-ui-theme-copy>
            Save as copy
          </Button>
          <Button size="compact-sm" variant="default" onClick={rename} data-ui-theme-rename>
            Rename
          </Button>
          <Button
            size="compact-sm"
            variant="default"
            onClick={restoreShipped}
            data-ui-theme-restore
          >
            Restore shipped
          </Button>
        </Group>
      </Group>

      {error !== null ? (
        <Text size="xs" c="red" role="alert" data-ui-theme-error>
          {error}
        </Text>
      ) : null}

      <Stack gap="xs" data-ui-theme-list>
        {envelope.themes.map((item) => {
          const isActive = item.id === envelope.activeId;
          return (
            <Group
              key={item.id}
              justify="space-between"
              wrap="nowrap"
              gap="sm"
              data-ui-theme-item={item.id}
            >
              <Group gap="xs" wrap="nowrap" style={{ minWidth: 0 }}>
                <Text size="sm" truncate>
                  {item.name}
                </Text>
                {isActive ? (
                  <Badge size="sm" variant="light" data-ui-theme-active>
                    Active
                  </Badge>
                ) : null}
                {typeof item.updatedAt === "string" ? (
                  <Text size="xs" c="dimmed">
                    {item.updatedAt}
                  </Text>
                ) : null}
              </Group>
              <Group gap="xs" wrap="nowrap">
                <Button
                  size="compact-xs"
                  variant="subtle"
                  disabled={isActive}
                  onClick={() => requestApply(item.id)}
                  data-ui-theme-apply
                >
                  Apply
                </Button>
                <Button
                  size="compact-xs"
                  variant="subtle"
                  color="red"
                  onClick={() => removeItem(item.id)}
                  data-ui-theme-delete
                >
                  Delete
                </Button>
              </Group>
            </Group>
          );
        })}
      </Stack>

      <Divider />

      <Stack gap="sm" data-ui-theme-form data-ui-theme-form-for={activeItem.id}>
        <Text size="sm" fw={500}>
          {`Tokens for "${activeItem.name}"`}
        </Text>
        <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
          <div data-ui-theme-field="colorScheme">
            <Select
              label="Color scheme"
              data={COLOR_SCHEME_OPTIONS}
              value={config.colorScheme}
              onChange={(value) => {
                if (isColorSchemeValue(value)) setConfigField("colorScheme", value);
              }}
            />
          </div>
          <div data-ui-theme-field="sizePreset">
            <Select
              label="Size preset"
              data={SIZE_PRESET_OPTIONS}
              value={config.sizePreset}
              onChange={(value) => {
                if (isSizePresetValue(value)) setConfigField("sizePreset", value);
              }}
            />
          </div>
          <div data-ui-theme-field="fontBody">
            <NumberInput
              label="Body font size"
              min={UI_CONFIG_LIMITS.fontBody.min}
              max={UI_CONFIG_LIMITS.fontBody.max}
              clampBehavior="strict"
              allowDecimal={false}
              allowNegative={false}
              value={config.fontBody}
              onChange={(value) => {
                const next = typeof value === "number" ? value : Number.parseInt(value, 10);
                if (Number.isFinite(next)) setConfigField("fontBody", Math.round(next));
              }}
            />
          </div>
          <div data-ui-theme-field="fontChat">
            <NumberInput
              label="Chat font size"
              min={UI_CONFIG_LIMITS.fontChat.min}
              max={UI_CONFIG_LIMITS.fontChat.max}
              clampBehavior="strict"
              allowDecimal={false}
              allowNegative={false}
              value={config.fontChat}
              onChange={(value) => {
                const next = typeof value === "number" ? value : Number.parseInt(value, 10);
                if (Number.isFinite(next)) setConfigField("fontChat", Math.round(next));
              }}
            />
          </div>
          <div data-ui-theme-field="lineHeight">
            <Select
              label="Chat line height"
              data={LINE_HEIGHT_OPTIONS}
              value={String(config.lineHeight)}
              onChange={(value) => {
                if (value === null) return;
                setConfigField("lineHeight", Number(value));
              }}
            />
          </div>
          <div data-ui-theme-field="spacing">
            <Text size="xs" fw={500}>
              {`Spacing (${config.spacing.toFixed(2)})`}
            </Text>
            <Slider
              min={UI_CONFIG_LIMITS.spacing.min}
              max={UI_CONFIG_LIMITS.spacing.max}
              step={0.05}
              value={config.spacing}
              onChange={(value) => setConfigField("spacing", value)}
            />
          </div>
          <div data-ui-theme-field="radius">
            <Text size="xs" fw={500}>
              {`Corner radius (${config.radius})`}
            </Text>
            <Slider
              min={UI_CONFIG_LIMITS.radius.min}
              max={UI_CONFIG_LIMITS.radius.max}
              step={1}
              value={config.radius}
              onChange={(value) => setConfigField("radius", value)}
            />
          </div>
        </SimpleGrid>

        <Tabs
          value={paletteScheme}
          onChange={(value) => {
            if (isColorSchemeValue(value)) setPaletteTab(value);
          }}
          data-ui-theme-palettes
        >
          <Tabs.List>
            {COLOR_SCHEMES.map((scheme) => (
              <Tabs.Tab key={scheme} value={scheme}>
                {COLOR_SCHEME_LABELS[scheme]}
              </Tabs.Tab>
            ))}
          </Tabs.List>
          {COLOR_SCHEMES.map((scheme) => (
            <Tabs.Panel key={scheme} value={scheme} pt="xs">
              <SimpleGrid cols={{ base: 1, sm: 2, md: 3 }} spacing="sm">
                {PALETTE_FIELDS.map((field) => (
                  <div key={field} data-ui-theme-palette={`${scheme}.${field}`}>
                    <ColorInput
                      label={PALETTE_LABELS[field]}
                      format="hex"
                      value={config.palettes[scheme][field]}
                      onChange={(value) => setPaletteField(scheme, field, value)}
                    />
                  </div>
                ))}
              </SimpleGrid>
            </Tabs.Panel>
          ))}
        </Tabs>

        <div data-ui-theme-field="customCss">
          <Textarea
            label="Custom CSS"
            description="Sanitized per rule; blocked rules are dropped when the stylesheet renders."
            minRows={5}
            autosize
            maxRows={14}
            value={config.customCss}
            onChange={(event) => setConfigField("customCss", event.currentTarget.value)}
          />
        </div>
        <Group gap="sm" wrap="wrap">
          <Text
            size="xs"
            c={sanitized.blocked.length > 0 ? "yellow" : "dimmed"}
            data-ui-css-blocked
          >
            {sanitized.blocked.length > 0
              ? `${sanitized.blocked.length} blocked ${
                  sanitized.blocked.length === 1 ? "rule" : "rules"
                } are dropped.`
              : "No blocked rules."}
          </Text>
          <Text size="xs" c={withinCap ? "dimmed" : "red"} data-ui-css-budget>
            {`${cssBytes} / ${CUSTOM_CSS_POLICY_CAP} bytes`}
          </Text>
        </Group>
        {!withinCap ? (
          <Text size="xs" c="red" data-ui-css-over-cap>
            The stylesheet is over the custom CSS cap; Save trims it to the limit.
          </Text>
        ) : null}
      </Stack>

      <Divider />

      <div data-ui-safe-mode>
        <Switch
          checked={safeMode}
          disabled={safeModeStore === undefined}
          onChange={(event) => {
            safeModeStore?.set(event.currentTarget.checked);
          }}
          label="Safe mode (ignore custom CSS)"
          description="A command on the prefs row: it writes immediately and is never part of this draft."
        />
      </div>

      {usageBytes !== undefined && budgetBytes > 0 ? (
        <Text size="xs" c="dimmed" data-ui-theme-usage>
          {`UI state usage: ${usageBytes} of ${budgetBytes} bytes.`}
        </Text>
      ) : null}
    </Stack>
  );
}
