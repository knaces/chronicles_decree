// Connection detail editor (ui-collections-guided.md 6.2). One connection is
// one configuration on a provider account; the form groups are exactly the Lit
// `renderConnectionForm` set:
//
//   basics            name, provider endpoint, type, model, upstream provider
//                     (+sticky), tokenizer, concurrency
//   provider config   KoboldCpp max context / rep pen / prompt template
//   multimodal        image, audio generate, audio stream, documents
//   image fields      textgen pre/post, six focus instructions, model
//                     variables, prompt/negative prompt, per-group profile reset
//   chat options      context, response cap, sampling, reasoning, stream,
//                     advanced chat JSON, other params, body JSON
//   scroll/cache      budget mode/preset/shares, protected blocks, rebuild
//                     cadence, cache TTLs and reuse modes
//   party payload     force short payload + min/max window
//   headers           extra-header map
//   test              a command, disabled while dirty with "Save first"
//
// Every numeric control is a text field because the wire form keeps blank
// distinct from zero; chat sampling values use the numeric control because the
// ChatDraft model already distinguishes null (unset) from a number.

import { useState } from "react";
import type { ReactElement } from "react";
import {
  ActionIcon,
  Anchor,
  Button,
  Group,
  Menu,
  Select,
  Skeleton,
  Stack,
  Text,
} from "@mantine/core";
import { IconChevronDown, IconRefresh } from "@tabler/icons-react";
import { testConnection } from "../../../api/entities";
import type { API, ConnectionTest, ConnectionType } from "../../../api/entities";
import { apiJSON } from "../../../api/http";
import type { DraftController } from "../../../editor/draft-controller";
import { CACHE_MODE_OPTIONS, CONNECTION_TYPE_OPTIONS, REASONING_EFFORT_OPTIONS, SCROLL_MODE_OPTIONS, SCROLL_PRESET_OPTIONS, SCROLL_SHARE_OPTIONS, TOKENIZER_OPTIONS } from "../../options";
import {
  IMAGE_FOCUS_KEYS,
  IMAGE_NUMBER_FIELDS,
  IMAGE_TEXT_FIELDS,
  scrollFromForm,
  sharePercent,
  summaryPercent,
  validateAdvancedShares,
} from "./connection-payload";
import type { ConnectionForm, ImageDefaults, ScrollShareSplit } from "./connection-payload";
import {
  ComboboxField,
  FormSection,
  JsonField,
  NumberField,
  SelectField,
  SwitchField,
  TextField,
  asText,
  channelValue,
} from "./fields";
import {
  aggregateProviderKey,
  connectionTypesFor,
  defaultConnectionType,
  useModelCatalog,
  useProviderCatalog,
} from "./picker";
import { apiLabel } from "./rows";
import type { ProviderSpec } from "./queries";

export interface ConnectionEditorProps {
  draft: DraftController;
  channel: string;
  /** The stored row id, or null for the create form. */
  connectionId: number | null;
  apis: readonly API[];
  providers: readonly ProviderSpec[];
  imageDefaults: ImageDefaults;
}

function messageOf(error: unknown): string {
  if (error instanceof Error && error.message !== "") return error.message;
  return "The test failed.";
}

function modelSummary(window: number | undefined, output: number | undefined): string {
  const parts: string[] = [];
  if (window !== undefined && window > 0) parts.push(`${window} ctx`);
  if (output !== undefined && output > 0) parts.push(`${output} out`);
  return parts.join(" / ");
}

/** The connection form; a missing channel value renders a skeleton (loading). */
export function ConnectionEditor(props: ConnectionEditorProps): ReactElement {
  const { draft, channel, connectionId, apis, providers, imageDefaults } = props;
  const form = channelValue<ConnectionForm>(draft, channel);
  if (form === undefined) {
    return (
      <Stack gap="sm" data-ui-editor="connection">
        <Skeleton height={28} />
        <Skeleton height={120} />
        <Skeleton height={120} />
      </Stack>
    );
  }
  return (
    <ConnectionFormBody
      draft={draft}
      channel={channel}
      form={form}
      connectionId={connectionId}
      apis={apis}
      providers={providers}
      imageDefaults={imageDefaults}
    />
  );
}

function ConnectionFormBody({
  draft,
  channel,
  form,
  connectionId,
  apis,
  providers,
  imageDefaults,
}: ConnectionEditorProps & { form: ConnectionForm }): ReactElement {
  const [allModels, setAllModels] = useState(false);
  const [test, setTest] = useState<ConnectionTest | null>(null);
  const [testing, setTesting] = useState(false);
  const [scrollError, setScrollError] = useState<string | null>(null);
  const [recomputing, setRecomputing] = useState(false);

  const api = apis.find((entry) => entry.id === form.api_id);
  const provider = providers.find((entry) => entry.key === api?.protocol);
  const typeOptions = connectionTypesFor(provider);
  const type = typeOptions.includes(form.type) ? form.type : typeOptions[0];
  const chatLike = type === "chat" || type === "multimodal";
  const imageTarget = type === "image" || type === "multimodal";
  const aggregateKey = aggregateProviderKey(providers, api);
  const model = form.model;

  const catalog = useModelCatalog({
    apiId: form.api_id,
    connectionId: connectionId ?? 0,
    type,
    all: allModels,
    enabled: form.api_id > 0,
  });
  const upstream = useProviderCatalog({
    apiId: form.api_id,
    protocol: aggregateKey,
    model,
    enabled: aggregateKey !== "",
  });
  const modelMeta = catalog.models.find((entry) => entry.id === model);
  const modelWindow = modelMeta?.context_window ?? 0;
  const scroll = scrollFromForm(form);
  const advancedError = validateAdvancedShares(scroll.budget);
  const summary = summaryPercent(scroll.budget);

  const setType = (next: ConnectionType): void => {
    draft.setValue(channel, "type", next);
  };

  const runTest = (): void => {
    if (connectionId === null || testing) return;
    setTesting(true);
    setTest(null);
    void testConnection(connectionId)
      .then((result) => setTest(result))
      .catch((error: unknown) => setTest({ ok: false, latency_ms: 0, error: messageOf(error) }))
      .finally(() => setTesting(false));
  };

  const runRecompute = (): void => {
    if (recomputing) return;
    const contextSize = form.context_size;
    if (contextSize === null || contextSize <= 0) {
      setScrollError("Set a context size before calculating shares.");
      return;
    }
    setRecomputing(true);
    setScrollError(null);
    const rampMin = Number(form.scroll_ramp_min) || 0;
    const rampMax = Number(form.scroll_ramp_max) || 0;
    void apiJSON<ScrollShareSplit>("/connections/scroll-shares", {
      method: "POST",
      body: {
        context_size: contextSize,
        preset: form.scroll_preset,
        ramp_min: rampMin,
        ramp_max: rampMax,
      },
    })
      .then((split) => {
        for (const [key, value] of [
          ["share_reserved", split.reserved],
          ["share_verbatim", split.verbatim],
          ["share_compression", split.compression],
        ] as const) {
          draft.setValue(channel, key, sharePercent(value));
        }
        draft.setValue(channel, "scroll_include", true);
      })
      .catch((error: unknown) => setScrollError(messageOf(error)))
      .finally(() => setRecomputing(false));
  };

  const resetImageText = (): void => {
    for (const field of IMAGE_TEXT_FIELDS) {
      draft.setValue(channel, field, asText(imageDefaults[field]));
    }
  };
  const resetFocus = (): void => {
    for (const key of IMAGE_FOCUS_KEYS) {
      draft.setValue(
        channel,
        `image_focus.${key}`,
        asText(imageDefaults.image_focus_instructions?.[key]),
      );
    }
  };
  const resetImageNumbers = (): void => {
    for (const field of IMAGE_NUMBER_FIELDS) {
      const value = imageDefaults[field];
      draft.setValue(channel, field, typeof value === "number" ? String(value) : "");
    }
  };

  return (
    <Stack gap="xl" data-ui-editor="connection">
      <FormSection
        title="Connection"
        description="One configuration on a provider account: its type, model, and generation settings. The same API can back chat and image connections."
      >
        <TextField
          draft={draft}
          channel={channel}
          field="name"
          label="Name"
          description="Label for this connection in chat, party, and image pickers."
        />
        <Select
          label="Provider endpoint"
          description="API account that supplies the protocol, endpoint, and secret."
          data={apis.map((entry) => ({ value: String(entry.id), label: apiLabel(entry) }))}
          value={form.api_id > 0 ? String(form.api_id) : null}
          searchable
          nothingFoundMessage="No provider endpoints"
          error={draft.fieldErrors[channel]?.api_id}
          onChange={(next) => {
            if (next === null) return;
            const id = Number(next);
            if (!Number.isFinite(id)) return;
            draft.setValue(channel, "api_id", id);
            const nextApi = apis.find((entry) => entry.id === id);
            const nextProvider = providers.find((entry) => entry.key === nextApi?.protocol);
            if (!connectionTypesFor(nextProvider).includes(form.type)) {
              setType(defaultConnectionType(nextProvider));
            }
          }}
          data-ui-field="api_id"
        />
        <Text size="xs" c="dimmed" data-ui-connection-api-hint>
          {api === undefined
            ? "Choose a provider endpoint."
            : `Via ${api.name || api.protocol} / ${api.protocol} / ${
                (api.config?.auth_scheme ?? "bearer") === "none"
                  ? "auth: none"
                  : api.config?.secret_name
                    ? `auth: ${api.config?.auth_scheme ?? "bearer"} / secret ${api.config.secret_name}`
                    : `auth: ${api.config?.auth_scheme ?? "bearer"} / no secret`
              }`}
        </Text>
        <Select
          label="Type"
          description="chat or multimodal for text (multimodal can also target images when flagged); image for image targets; image_textgen only writes image descriptions."
          data={typeOptions.map((entry) => ({
            value: entry,
            label:
              CONNECTION_TYPE_OPTIONS.find((option) => option.value === entry)?.label ?? entry,
          }))}
          value={type}
          allowDeselect={false}
          onChange={(next) => {
            if (next === null) return;
            setType(next as ConnectionType);
          }}
          data-ui-field="type"
        />
        <ComboboxField
          draft={draft}
          channel={channel}
          field="model"
          label="Model"
          description="Provider model id. Limits, pricing, and capabilities come from the provider catalog or the cached metadata."
          placeholder="choose or type a model id..."
          data={catalog.models.map((entry) => entry.id)}
          right={
            <TooltipRefresh
              loading={catalog.loading}
              disabled={form.api_id <= 0}
              onRefresh={catalog.refresh}
            />
          }
        />
        {modelMeta === undefined ? null : (
          <Text size="xs" c="dimmed" data-ui-model-hint>
            {[modelSummary(modelMeta.context_window, modelMeta.max_output_tokens), modelMeta.metadata_source]
              .filter((part) => part !== undefined && part !== "")
              .join(" / ")}
          </Text>
        )}
        {modelWindow > 0 && form.context_size !== modelWindow ? (
          <Group gap={6} wrap="nowrap">
            <Anchor
              component="button"
              type="button"
              size="xs"
              onClick={() => draft.setValue(channel, "context_size", modelWindow)}
              data-ui-use-model-context
            >
              {`Use the model context window (${modelWindow})`}
            </Anchor>
          </Group>
        ) : null}
        <Group gap={6} wrap="wrap">
          <Text size="xs" c="dimmed" data-ui-model-status>
            {catalog.error !== ""
              ? `models: ${catalog.error}`
              : catalog.models.length > 0 || catalog.modelsPath !== ""
                ? `${catalog.models.length} ${catalog.filtered ? type : ""} model(s)${
                    catalog.modelsPath === "" ? "" : ` from ${catalog.modelsPath}`
                  }${catalog.filtered ? "" : " / unfiltered"}`
                : "No models loaded - fetch them or type an id."}
          </Text>
          <Anchor
            component="button"
            type="button"
            size="xs"
            onClick={() => setAllModels((current) => !current)}
            data-ui-show-all
          >
            {allModels ? "filter by type" : "show all"}
          </Anchor>
        </Group>
        {aggregateKey === "" ? null : (
          <Stack gap="xs" data-ui-upstream-provider>
            <ComboboxField
              draft={draft}
              channel={channel}
              field="provider"
              label="Upstream provider"
              description="Optional provider slug for an aggregate router. Blank lets the router choose."
              placeholder="auto (router chooses)"
              data={upstream.providers.map((entry) => entry.id)}
            />
            <SwitchField
              draft={draft}
              channel={channel}
              field="provider_sticky"
              label="Sticky / no fallback"
              description="Hard-pin the selected upstream provider and fail instead of falling back. Ignored when the provider field is blank."
            />
            <Group gap={6} wrap="wrap">
              <Text size="xs" c="dimmed">
                {upstream.loading
                  ? "loading providers..."
                  : `${upstream.providers.length} provider(s)${upstream.stale ? " / cached" : ""}`}
              </Text>
              <Anchor
                component="button"
                type="button"
                size="xs"
                onClick={upstream.refresh}
                data-ui-refresh-providers
              >
                refresh providers
              </Anchor>
              {upstream.error === "" ? null : (
                <Text size="xs" c="red">
                  {upstream.error}
                </Text>
              )}
            </Group>
          </Stack>
        )}
        <SelectField
          draft={draft}
          channel={channel}
          field="tokenizer"
          label="Tokenizer"
          description="Exact BPE name, or blank to infer from the model; unknown values fall back to rune counting."
          data={TOKENIZER_OPTIONS.map((option) => ({ ...option }))}
        />
        <TextField
          draft={draft}
          channel={channel}
          field="max_concurrency"
          label="Max concurrent"
          description="Cap for this connection, inside the API absolute cap and the adaptive pool."
          numeric
        />
      </FormSection>

      {api?.protocol === "koboldcpp" ? (
        <FormSection title="KoboldCpp" description="Provider-only knobs for a KoboldCpp endpoint.">
          <TextField
            draft={draft}
            channel={channel}
            field="kobold_max_context_length"
            label="Max context length"
            description="Default max context window for chats on this connection."
            numeric
          />
          <TextField
            draft={draft}
            channel={channel}
            field="kobold_rep_pen"
            label="Repetition penalty"
            description="KoboldCpp repetition penalty; uncommon for OpenAI-compatible providers."
            numeric
          />
          <TextField
            draft={draft}
            channel={channel}
            field="kobold_prompt_template"
            label="Prompt template"
            description="Wrapper using {{system}} and {{messages}}; blank uses the provider default."
          />
        </FormSection>
      ) : null}

      {type === "multimodal" ? (
        <FormSection title="Multimodal capabilities" description="Applied only to this connection.">
          <SwitchField
            draft={draft}
            channel={channel}
            field="mm_image"
            label="Image"
            description="Lets this multimodal connection act as an image target."
          />
          <SwitchField draft={draft} channel={channel} field="mm_audio_generate" label="Audio generate" />
          <SwitchField draft={draft} channel={channel} field="mm_audio_stream" label="Audio stream" />
          <SwitchField draft={draft} channel={channel} field="mm_documents" label="Documents" />
        </FormSection>
      ) : null}

      {imageTarget ? (
        <FormSection
          title="Image fields"
          description="Two-step targets run a text model first, then the image driver. A value that differs from the profile layer is marked override."
        >
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" fw={500}>
              Image text generation
            </Text>
            <Button size="compact-xs" variant="subtle" onClick={resetImageText} data-ui-image-reset="text">
              Use profile defaults
            </Button>
          </Group>
          <TextField
            draft={draft}
            channel={channel}
            field="image_textgen_pre"
            label="Image textgen pre"
            description="System instructions for the model that writes the image description."
          />
          <TextField
            draft={draft}
            channel={channel}
            field="image_textgen_post"
            label="Image textgen post"
            description="Extra guidance appended before the focus line."
          />
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" fw={500}>
              Focus instructions
            </Text>
            <Button size="compact-xs" variant="subtle" onClick={resetFocus} data-ui-image-reset="focus">
              Use profile defaults
            </Button>
          </Group>
          {IMAGE_FOCUS_KEYS.map((key) => (
            <TextField
              key={key}
              draft={draft}
              channel={channel}
              field={`image_focus.${key}`}
              label={key}
              description="Inserted after Image focus:."
            />
          ))}
          <Group justify="space-between" wrap="nowrap">
            <Text size="sm" fw={500}>
              Image model variables
            </Text>
            <Button size="compact-xs" variant="subtle" onClick={resetImageNumbers} data-ui-image-reset="numbers">
              Use profile defaults
            </Button>
          </Group>
          <TextField draft={draft} channel={channel} field="image_width" label="Width" numeric />
          <TextField draft={draft} channel={channel} field="image_height" label="Height" numeric />
          <TextField draft={draft} channel={channel} field="image_steps" label="Steps" numeric />
          <TextField draft={draft} channel={channel} field="image_cfg" label="CFG" numeric />
          <TextField
            draft={draft}
            channel={channel}
            field="image_prompt"
            label="Image prompt template"
            description="{{prompt}} is replaced with the generated description; a template without it is used as a prefix."
          />
          <TextField
            draft={draft}
            channel={channel}
            field="image_negativeprompt"
            label="Image negative prompt"
            description="Optional exclusions; {{prompt}} also resolves here."
          />
        </FormSection>
      ) : null}

      {chatLike ? (
        <FormSection
          title="Chat options"
          description="Unset options are omitted so provider defaults apply."
        >
          <NumberField
            draft={draft}
            channel={channel}
            field="context_size"
            label="Context size"
            description="Token window used for the scroll budget; required for chat connections."
            min={0}
            whole
          />
          <Group gap="sm" grow align="flex-end" wrap="nowrap">
            <NumberField
              draft={draft}
              channel={channel}
              field="max_response"
              label="Max response tokens"
              min={0}
              whole
            />
            <SelectField
              draft={draft}
              channel={channel}
              field="max_key"
              label="Token key"
              data={[
                { value: "max_tokens", label: "max_tokens" },
                { value: "max_completion_tokens", label: "max_completion_tokens" },
              ]}
            />
          </Group>
          <Group gap="sm" grow wrap="wrap">
            <NumberField draft={draft} channel={channel} field="temperature" label="Temperature" min={0} max={2} step={0.05} />
            <NumberField draft={draft} channel={channel} field="top_p" label="top_p" min={0} max={1} step={0.01} />
            <NumberField draft={draft} channel={channel} field="min_p" label="min_p" min={0} max={1} step={0.01} />
            <NumberField draft={draft} channel={channel} field="top_k" label="top_k" min={0} whole />
            <NumberField draft={draft} channel={channel} field="top_a" label="top_a" min={0} max={1} step={0.01} />
            <NumberField
              draft={draft}
              channel={channel}
              field="repetition_penalty"
              label="Repetition penalty"
              min={0}
              max={2}
              step={0.05}
            />
            <NumberField
              draft={draft}
              channel={channel}
              field="frequency_penalty"
              label="Frequency penalty"
              min={-2}
              max={2}
              step={0.05}
            />
            <NumberField
              draft={draft}
              channel={channel}
              field="presence_penalty"
              label="Presence penalty"
              min={-2}
              max={2}
              step={0.05}
            />
          </Group>
          <Group gap="sm" grow wrap="wrap">
            <SelectField
              draft={draft}
              channel={channel}
              field="reasoning_effort"
              label="Reasoning effort"
              data={REASONING_EFFORT_OPTIONS.map((option) => ({ ...option }))}
            />
            <NumberField
              draft={draft}
              channel={channel}
              field="reasoning_min_tokens"
              label="Min reasoning tokens"
              min={0}
              whole
            />
            <NumberField
              draft={draft}
              channel={channel}
              field="reasoning_max_tokens"
              label="Max reasoning tokens"
              min={0}
              whole
            />
          </Group>
          <SwitchField
            draft={draft}
            channel={channel}
            field="request_reasoning"
            label="Request reasoning"
            description="Send the reasoning parameters with each call."
          />
          <SwitchField
            draft={draft}
            channel={channel}
            field="stream"
            label="Stream responses"
            description="Off stores stream:false; on leaves the server default."
          />
          <JsonField
            draft={draft}
            channel={channel}
            field="advanced_chat"
            label="Advanced chat JSON"
            description="Unmanaged params.chat keys (path, stop, seed, ...), sent after the structured options."
          />
          <JsonField
            draft={draft}
            channel={channel}
            field="other_params"
            label="Other params JSON"
            description="Params for sections outside chat (for example image or TTS)."
          />
          <JsonField
            draft={draft}
            channel={channel}
            field="request_json"
            label="Body JSON (merged last)"
            description="Merged into the provider request body last, so it wins over every other option."
          />
        </FormSection>
      ) : (
        <FormSection title="Params" description="This connection type has no structured chat options.">
          <JsonField
            draft={draft}
            channel={channel}
            field="params"
            label="Params JSON"
            description="Sent as the connection params object."
          />
        </FormSection>
      )}

      {chatLike ? (
        <FormSection
          title="Scroll budget"
          description="A stored block wins over the shipped connection block. A connection without a block keeps using the shipped one."
        >
          <SwitchField
            draft={draft}
            channel={channel}
            field="scroll_include"
            label="Save this scroll block"
            description="Off keeps the shipped block; turning any value below into an explicit block requires this on."
          />
          <SelectField
            draft={draft}
            channel={channel}
            field="scroll_mode"
            label="Mode"
            description="Simple splits the context window with the shipped formula; Advanced replaces that split with explicit shares."
            data={SCROLL_MODE_OPTIONS.map((option) => ({ ...option }))}
          />
          {form.scroll_mode === "simple" ? (
            <SelectField
              draft={draft}
              channel={channel}
              field="scroll_preset"
              label="Preset"
              description="Balanced keeps compressed history and a summary share; Traditional keeps history verbatim."
              data={SCROLL_PRESET_OPTIONS.map((option) => ({ ...option }))}
            />
          ) : (
            <Stack gap="xs" data-ui-scroll-advanced>
              <Text size="xs" c="dimmed">
                AT = context size - instructions - current turn - recent rounds - lore. R/V/C are
                percentages of AT; Summary is the remainder.
              </Text>
              {SCROLL_SHARE_OPTIONS.map((share) => (
                <TextField
                  key={share.key}
                  draft={draft}
                  channel={channel}
                  field={`share_${share.key}`}
                  label={`${share.label} %`}
                  description="Share of the available-token pool (AT). All three are required in Advanced."
                  numeric
                />
              ))}
              <Text size="xs" c="dimmed" data-ui-scroll-summary>
                {summary === null ? "Summary: -" : `Summary (S) ${summary}%`}
              </Text>
              {advancedError === null ? null : (
                <Text size="xs" c="red">
                  {advancedError}
                </Text>
              )}
              {scrollError === null ? null : (
                <Text size="xs" c="red" data-ui-scroll-error>
                  {scrollError}
                </Text>
              )}
              <Group gap="xs" wrap="nowrap">
                <Button
                  size="compact-xs"
                  variant="default"
                  loading={recomputing}
                  onClick={runRecompute}
                  data-ui-recompute-shares
                >
                  Recompute from Simple
                </Button>
                <Text size="xs" c="dimmed">
                  Replaces R, V, and C with the current Simple split.
                </Text>
              </Group>
              <Group gap="sm" grow wrap="wrap">
                <TextField
                  draft={draft}
                  channel={channel}
                  field="scroll_current_turn_tokens"
                  label="Current turn tokens"
                  description="Cache-build reserve when the chat has no user turn; 0 uses the percent."
                  numeric
                />
                <TextField
                  draft={draft}
                  channel={channel}
                  field="scroll_current_turn_percent"
                  label="Current turn percent"
                  numeric
                />
                <TextField
                  draft={draft}
                  channel={channel}
                  field="scroll_recent_rounds"
                  label="Recent rounds"
                  description="Newest logical turns kept verbatim."
                  numeric
                />
                <TextField
                  draft={draft}
                  channel={channel}
                  field="scroll_rebuild_turns"
                  label="Rebuild turns"
                  description="0 = auto: rebuild after this many turns or when the window would overflow."
                  numeric
                />
                <TextField
                  draft={draft}
                  channel={channel}
                  field="scroll_ramp_min"
                  label="Ramp min"
                  numeric
                />
                <TextField
                  draft={draft}
                  channel={channel}
                  field="scroll_ramp_max"
                  label="Ramp max"
                  numeric
                />
              </Group>
            </Stack>
          )}
        </FormSection>
      ) : null}

      {chatLike ? (
        <FormSection
          title="Cache lifecycle"
          description="TTLs and provider reuse for this connection; 0 disables the corresponding reset."
        >
          <TextField
            draft={draft}
            channel={channel}
            field="cache_ttl_secs"
            label="Idle TTL (seconds)"
            description="Entries idle longer than this are treated as stale and rebuilt."
            numeric
          />
          <TextField
            draft={draft}
            channel={channel}
            field="cache_death_secs"
            label="Death TTL (seconds)"
            description="Entries older than this are evicted; 0 keeps them until the chat closes."
            numeric
          />
          <SelectField
            draft={draft}
            channel={channel}
            field="prompt_cache_key"
            label="Prompt cache key"
            description="Auto lets the server decide; on sends a prefix-derived key; off disables it."
            data={CACHE_MODE_OPTIONS.map((option) => ({ ...option }))}
          />
          <SelectField
            draft={draft}
            channel={channel}
            field="previous_response_id"
            label="Previous response id"
            description="Auto lets the server decide; on reuses a matching provider response chain."
            data={CACHE_MODE_OPTIONS.map((option) => ({ ...option }))}
          />
        </FormSection>
      ) : null}

      {chatLike ? (
        <FormSection
          title="Party short payload"
          description="Only applies when this connection is the chat/universe connection and party configuration is forced specialization."
        >
          <SwitchField
            draft={draft}
            channel={channel}
            field="party_enabled"
            label="Force short party payload (specialization)"
            description="Enabling this on the scene connection deliberately breaks provider cache reuse for party and universe-reaction calls."
          />
          <TextField
            draft={draft}
            channel={channel}
            field="party_min_window"
            label="Min window"
            description="Fallback floor used only when the connection has no context size."
            placeholder="24000"
            numeric
          />
          <TextField
            draft={draft}
            channel={channel}
            field="party_max_window"
            label="Max window"
            description="Short-payload ceiling in tokens; 0 uses the connection context size."
            placeholder="48000"
            numeric
          />
        </FormSection>
      ) : null}

      <FormSection
        title="Headers"
        description="Connection-level header overrides; they win over API headers with the same name."
      >
        <JsonField
          draft={draft}
          channel={channel}
          field="extra_header"
          label="Extra headers JSON"
        />
      </FormSection>

      <FormSection
        title="Test"
        description="Calls the provider with this saved connection. Save or discard the draft first."
      >
        <Group gap="sm" wrap="nowrap" align="center">
          <Button
            size="compact-sm"
            variant="default"
            disabled={connectionId === null || draft.isDirty || testing}
            loading={testing}
            onClick={runTest}
            data-ui-test-connection
          >
            Test connection
          </Button>
          {connectionId === null ? (
            <Text size="xs" c="dimmed">
              Save the new connection first.
            </Text>
          ) : draft.isDirty ? (
            <Text size="xs" c="dimmed" data-ui-test-save-first>
              Save first
            </Text>
          ) : null}
        </Group>
        {test === null ? null : (
          <div
            data-ui-test-result
            data-ui-test-ok={test.ok ? "true" : "false"}
            style={{ maxHeight: "4em", overflowY: "auto" }}
          >
            <Text size="xs" c={test.ok ? undefined : "red"}>
              {[
                test.ok ? "ok" : "failed",
                test.model ?? "",
                test.latency_ms > 0 ? `${test.latency_ms} ms` : "",
                test.base_url ?? "",
                test.endpoint_source === undefined ? "" : `via ${test.endpoint_source}`,
                test.reply === undefined ? "" : `reply: ${test.reply}`,
                test.error ?? "",
              ]
                .filter((part) => part !== "")
                .join(" | ")}
            </Text>
          </div>
        )}
      </FormSection>
    </Stack>
  );
}

function TooltipRefresh({
  loading,
  disabled,
  onRefresh,
}: {
  loading: boolean;
  disabled: boolean;
  onRefresh(): void;
}): ReactElement {
  return (
    <Menu withinPortal position="bottom-end" shadow="md">
      <Menu.Target>
        <ActionIcon
          aria-label="Model catalog"
          data-ui-model-menu
          variant="subtle"
          size="sm"
          disabled={disabled}
          loading={loading}
        >
          <IconChevronDown size={14} aria-hidden />
        </ActionIcon>
      </Menu.Target>
      <Menu.Dropdown>
        <Menu.Item
          leftSection={<IconRefresh size={13} aria-hidden />}
          onClick={onRefresh}
          data-ui-fetch-models
        >
          Fetch models for this type
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}


