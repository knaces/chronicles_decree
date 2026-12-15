// Image defaults (ui-editor-shell.md 9.2.5, D-170 5.1). The profile-level image
// instructions and model variables, one leaf-scoped draft (`image.*`) under the
// verified `chat.ImageSettings` JSON tags (`server/src/chat/image_settings.go`),
// which is also the profile layer `imageSettingsLayer` overlays.
//
// Connection ids are not on this page: `connections.chat_connection`,
// `image.image_connection`, and `image.image_text_connection` belong to
// `connection-roles` (one owner per value, A-18). This page links there instead.
//
// Per-field reset is a command against the seed catalog: the numeric leaves come
// from the `image` unit and the prompt text from the `image_text` unit
// (`seed.go` `promptUnits`). `image_style`, `focus_text`, and `trust_proxy` have
// no shipped leaf at all, so they carry no reset control: the reimport route
// rejects an unknown field, and a reset with nothing to restore is a fake.
//
// `{{prompt}}` presence is help text only: a template without it is used as a
// prefix by the server, never rejected.

import type { ReactElement, ReactNode } from "react";
import {
  Anchor,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  Textarea,
  TextInput,
} from "@mantine/core";
import { requestNavigation } from "../../editor/leave-guard";
import type { DraftChannel, DraftController } from "../../editor/draft-controller";
import { settingsPath } from "../../host/url";
import { ErrorBlock } from "../../panels/state-blocks";
import { createConfigChannel, readConfigPath } from "../channels/profile-config";
import { IMAGE_FOCUS_OPTIONS } from "../options";
import { OverrideField } from "../page-kit";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";
import { registeredSettingsTabs } from "../page-registry";

/** The fourteen profile leaves this page owns (A-18); connections excluded. */
export const IMAGE_PATHS = [
  "image.image_style",
  "image.focus",
  "image.focus_text",
  "image.max_tokens",
  "image.max_turns",
  "image.image_textgen_pre",
  "image.image_textgen_post",
  "image.image_width",
  "image.image_height",
  "image.image_steps",
  "image.image_cfg",
  "image.image_prompt",
  "image.image_negativeprompt",
  "image.trust_proxy",
] as const;

/** The seed unit a leaf resets from (`none` = no shipped origin). */
const SEED_UNITS = {
  image_style: null,
  focus: "image",
  focus_text: null,
  max_tokens: "image",
  max_turns: "image",
  image_textgen_pre: "image_text",
  image_textgen_post: "image_text",
  image_width: "image",
  image_height: "image",
  image_steps: "image",
  image_cfg: "image",
  image_prompt: "image_text",
  image_negativeprompt: "image_text",
  trust_proxy: null,
} as const;

function numberValue(value: unknown): number | string {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function choiceValue(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

const NUMERIC_LEAVES: readonly { leaf: string; min: number; whole: boolean }[] = [
  { leaf: "max_tokens", min: 1, whole: true },
  { leaf: "max_turns", min: 1, whole: true },
  { leaf: "image_width", min: 0, whole: true },
  { leaf: "image_height", min: 0, whole: true },
  { leaf: "image_steps", min: 0, whole: true },
  { leaf: "image_cfg", min: 0, whole: false },
];

function validateImages(next: Record<string, unknown>): Record<string, string> | null {
  const errors: Record<string, string> = {};
  for (const { leaf, min, whole } of NUMERIC_LEAVES) {
    const value = next[leaf];
    if (value === undefined) continue;
    if (typeof value !== "number" || !Number.isFinite(value) || value < min) {
      errors[leaf] = `Use a number of ${min} or more.`;
      continue;
    }
    if (whole && !Number.isInteger(value)) {
      errors[leaf] = "Use a whole number.";
    }
  }
  const focus = next.focus;
  if (
    focus !== undefined &&
    !IMAGE_FOCUS_OPTIONS.some((option) => option.value === focus)
  ) {
    errors.focus = "Choose one of the listed focus types.";
  }
  const trustProxy = next.trust_proxy;
  if (trustProxy !== undefined && typeof trustProxy !== "boolean") {
    errors.trust_proxy = "Trust proxy is either on or off.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

interface SeededFieldProps {
  draft: DraftController;
  leaf: keyof typeof SEED_UNITS;
  children: ReactNode;
}

/** One field: the control, plus its per-field reset when a seed origin exists. */
function SeededField({ draft, leaf, children }: SeededFieldProps): ReactElement {
  const unit = SEED_UNITS[leaf];
  return (
    <div data-ui-images-field={leaf}>
      {unit === null ? (
        children
      ) : (
        <OverrideField
          label={children}
          ids={[unit]}
          fields={{ [unit]: [leaf] }}
          onReset={() => {
            void draft.reload("images");
          }}
        />
      )}
    </div>
  );
}

interface FieldProps {
  draft: DraftController;
  leaf: keyof typeof SEED_UNITS;
}

function TextField({ draft, leaf, label, description }: FieldProps & {
  label: string;
  description: string;
}): ReactElement {
  const errors = draft.fieldErrors.images ?? {};
  return (
    <SeededField draft={draft} leaf={leaf}>
      <TextInput
        label={label}
        description={description}
        value={textValue(readConfigPath(draft.values.images, leaf))}
        error={errors[leaf]}
        onChange={(event) => draft.setValue("images", leaf, event.currentTarget.value)}
      />
    </SeededField>
  );
}

function PromptField({ draft, leaf, label, description }: FieldProps & {
  label: string;
  description: string;
}): ReactElement {
  const errors = draft.fieldErrors.images ?? {};
  return (
    <SeededField draft={draft} leaf={leaf}>
      <Textarea
        label={label}
        description={description}
        autosize
        minRows={3}
        maxRows={12}
        spellCheck={false}
        value={textValue(readConfigPath(draft.values.images, leaf))}
        error={errors[leaf]}
        onChange={(event) => draft.setValue("images", leaf, event.currentTarget.value)}
      />
    </SeededField>
  );
}

function IntegerField({ draft, leaf, label, description, min }: FieldProps & {
  label: string;
  description: string;
  min: number;
}): ReactElement {
  const errors = draft.fieldErrors.images ?? {};
  return (
    <SeededField draft={draft} leaf={leaf}>
      <NumberInput
        label={label}
        description={description}
        min={min}
        allowDecimal={false}
        allowNegative={false}
        clampBehavior="strict"
        value={numberValue(readConfigPath(draft.values.images, leaf))}
        error={errors[leaf]}
        onChange={(value) => {
          if (typeof value === "number") draft.setValue("images", leaf, value);
        }}
      />
    </SeededField>
  );
}

function DecimalField({ draft, leaf, label, description }: FieldProps & {
  label: string;
  description: string;
}): ReactElement {
  const errors = draft.fieldErrors.images ?? {};
  return (
    <SeededField draft={draft} leaf={leaf}>
      <NumberInput
        label={label}
        description={description}
        min={0}
        step={0.1}
        decimalScale={2}
        clampBehavior="strict"
        value={numberValue(readConfigPath(draft.values.images, leaf))}
        error={errors[leaf]}
        onChange={(value) => {
          if (typeof value === "number") draft.setValue("images", leaf, value);
        }}
      />
    </SeededField>
  );
}

/**
 * The one cross-page link (connection ids live on `connection-roles`). The
 * leave guard runs first and the real path is then assigned, the same fallback
 * the settings nav uses; this module imports no router.
 */
function ConnectionRolesLink({ uiId }: { uiId: string }): ReactElement | null {
  if (!registeredSettingsTabs().includes("connection-roles")) return null;
  const href = settingsPath(uiId, "connection-roles");
  return (
    <Text size="xs" c="dimmed" data-ui-connection-roles-link>
      Image connection picks live in{" "}
      <Anchor
        href={href}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return;
          }
          event.preventDefault();
          void requestNavigation(() => {
            window.location.assign(href);
          });
        }}
      >
        Connection roles
      </Anchor>
      .
    </Text>
  );
}

export const page: SettingsPageDef = {
  id: "images",
  title: "Image defaults",
  channels: (): DraftChannel<unknown>[] => [
    createConfigChannel({ id: "images", paths: IMAGE_PATHS, validate: validateImages }),
  ],
  render(ctx: SettingsPageContext, draft: DraftController): ReactElement {
    const loadError = draft.loadError;
    if (loadError !== null) {
      return (
        <ErrorBlock
          title="Image defaults unavailable"
          message={loadError.message}
          retry={() => {
            void draft.reload(loadError.channelId);
          }}
        />
      );
    }
    const errors = draft.fieldErrors.images ?? {};
    return (
      <Stack gap="xl" data-ui-page="images">
        <Stack gap="sm" data-ui-section="prompt-generation">
          <div>
            <Text fw={600} size="sm">
              Prompt generation
            </Text>
            <Text size="xs" c="dimmed">
              Defaults for /image requests and regex image commands. Scenarios and chats can
              override these.
            </Text>
          </div>
          <PromptField
            draft={draft}
            leaf="image_style"
            label="Image style"
            description="Style bias appended to generated prompts. The active scenario can override it."
          />
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <SeededField draft={draft} leaf="focus">
              <Select
                label="Focus"
                description="Subject the written description should focus on."
                data={[...IMAGE_FOCUS_OPTIONS]}
                value={choiceValue(readConfigPath(draft.values.images, "focus"))}
                allowDeselect={false}
                error={errors.focus}
                onChange={(value) => {
                  if (value !== null) draft.setValue("images", "focus", value);
                }}
              />
            </SeededField>
            <TextField
              draft={draft}
              leaf="focus_text"
              label="Custom focus instruction"
              description="Replaces the selected focus term's reference text when set."
            />
            <IntegerField
              draft={draft}
              leaf="max_tokens"
              label="History max tokens"
              description="The description stage reads scene history until both this token minimum and the turn minimum are met."
              min={1}
            />
            <IntegerField
              draft={draft}
              leaf="max_turns"
              label="History max turns"
              description="Minimum number of recent turns the description stage reads."
              min={1}
            />
          </SimpleGrid>
          <PromptField
            draft={draft}
            leaf="image_textgen_pre"
            label="Textgen pre"
            description="System instructions for the text model that writes the image description. Empty disables it."
          />
          <PromptField
            draft={draft}
            leaf="image_textgen_post"
            label="Textgen post"
            description="Extra guidance appended to that request, before the focus line. Empty disables it."
          />
        </Stack>

        <Stack gap="sm" data-ui-section="image-model">
          <div>
            <Text fw={600} size="sm">
              Image model variables
            </Text>
            <Text size="xs" c="dimmed">
              Values the image connection may override per provider.
            </Text>
          </div>
          <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
            <IntegerField
              draft={draft}
              leaf="image_width"
              label="Width"
              description="Generated image width in pixels; 0 uses the provider default."
              min={0}
            />
            <IntegerField
              draft={draft}
              leaf="image_height"
              label="Height"
              description="Generated image height in pixels; 0 uses the provider default."
              min={0}
            />
            <IntegerField
              draft={draft}
              leaf="image_steps"
              label="Steps"
              description="Diffusion steps: higher is slower and more detailed."
              min={0}
            />
            <DecimalField
              draft={draft}
              leaf="image_cfg"
              label="CFG"
              description="Classifier-free guidance scale: higher follows the prompt more strictly."
            />
          </SimpleGrid>
          <PromptField
            draft={draft}
            leaf="image_prompt"
            label="Prompt template"
            description="{{prompt}} is replaced with the generated description. A template without it is used as a prefix, so the description is never dropped."
          />
          <PromptField
            draft={draft}
            leaf="image_negativeprompt"
            label="Negative prompt"
            description="Optional exclusions; {{prompt}} also resolves here when present."
          />
        </Stack>

        <Stack gap="sm" data-ui-section="network">
          <div>
            <Text fw={600} size="sm">
              Network
            </Text>
            <Text size="xs" c="dimmed">
              Provider result URLs go through the SSRF guard unless the proxy is trusted.
            </Text>
          </div>
          <SeededField draft={draft} leaf="trust_proxy">
            <Switch
              label="Trust HTTP proxy for result URLs"
              description="Off: result URLs bypass proxies and every redirect IP is validated. On: the configured HTTP proxy is trusted as the egress boundary."
              checked={readConfigPath(draft.values.images, "trust_proxy") === true}
              onChange={(event) =>
                draft.setValue("images", "trust_proxy", event.currentTarget.checked)
              }
            />
          </SeededField>
        </Stack>

        <ConnectionRolesLink uiId={ctx.uiId} />
      </Stack>
    );
  },
};
