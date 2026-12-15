// Compression (browser) (ui-editor-shell.md 9.2.5, D-170 5.1). Profile-scoped
// draft over the browser compression worker, plus the legacy server rows the
// D-170 split has not moved to the gated `compression-server` page yet.
//
// Two channels, one Save: `browser` is `user.config.compressor.*` and `server`
// is `user.config.compressor.server.*`, both through `createConfigChannel`, so
// each save writes only its own leaves (A-18) and a sibling page's compressor
// leaf can never be clobbered. The `server` channel is created only for an
// admin: the plan's parity rule keeps the fields visible to the operator until
// the split lands, and hides them from everybody else.
//
// Keys are the server's, not the plan's: `server/src/compressor/config.go`
// reads `keepTurns`/`minChars` and `server.timeoutSecs`/`server.maxPerScan`/
// `server.forceTokens`/`server.dropConsecutive` (camelCase), so a snake_case
// leaf would be stored and never read. The profile is the owner of the keep
// rate; `rate` is only the Custom value, and `ConfigFromProfile` derives the
// effective rate through `KeepForProfile`, so this page never writes a derived
// rate.
//
// `server.forceTokens` is stored as `string[]` and edited as one token per
// line; the `server` channel transforms between the two so the form compares
// text and the PATCH always sends an array.

import type { ReactElement } from "react";
import {
  Accordion,
  NumberInput,
  Select,
  SimpleGrid,
  Stack,
  Switch,
  Text,
  TextInput,
  Textarea,
} from "@mantine/core";
import type { DraftChannel, DraftController } from "../../editor/draft-controller";
import { ErrorBlock } from "../../panels/state-blocks";
import { createConfigChannel, readConfigPath } from "../channels/profile-config";
import {
  COMPRESSOR_CHUNK_SIZE_OPTIONS,
  COMPRESSOR_PROFILES,
  SERVER_COMPRESSOR_PROVIDERS,
  SERVER_COMPRESSOR_QUANTIZE_OPTIONS,
  compressorModelOptions,
  formatForceTokens,
  isCompressorChunkSize,
  isCompressorProfile,
  isCompressorQuantize,
  isServerCompressorProvider,
  isServerCompressorQuantize,
  parseForceTokens,
  quantizeOptionsFor,
  serverCompressorModelOptions,
} from "../options";
import type { SettingsPageContext, SettingsPageDef } from "../page-kit";

/** Browser leaves, one per verified `compressor.*` key (A-18). */
export const COMPRESSION_PATHS = [
  "compressor.enabled",
  "compressor.profile",
  "compressor.rate",
  "compressor.keepTurns",
  "compressor.minChars",
  "compressor.chunkSize",
  "compressor.chunkOverlap",
  "compressor.model",
  "compressor.quantize",
] as const;

/** Legacy server leaves; admin-only until the D-170 server split. */
export const COMPRESSION_SERVER_PATHS = [
  "compressor.server.enabled",
  "compressor.server.provider",
  "compressor.server.endpoint",
  "compressor.server.model",
  "compressor.server.quantize",
  "compressor.server.timeoutSecs",
  "compressor.server.maxPerScan",
  "compressor.server.forceTokens",
  "compressor.server.dropConsecutive",
] as const;

/** The one stored field whose control is text (the channel transforms it). */
const FORCE_TOKENS_FIELD = "server.forceTokens";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function numberValue(value: unknown): number | string {
  return typeof value === "number" && Number.isFinite(value) ? value : "";
}

function textValue(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function choiceValue(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

function isInteger(value: unknown, min: number, max: number): boolean {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= min &&
    (max === Number.POSITIVE_INFINITY || value <= max)
  );
}

/** Browser-side bounds; the worker clamps too, a bad draft must not reach it. */
function validateBrowser(next: Record<string, unknown>): Record<string, string> | null {
  const errors: Record<string, string> = {};
  const profile = next.profile;
  if (profile !== undefined && !isCompressorProfile(profile)) {
    errors.profile = "Choose one of the listed profiles.";
  }
  const rate = next.rate;
  if (
    rate !== undefined &&
    (typeof rate !== "number" || !Number.isFinite(rate) || rate <= 0 || rate > 1)
  ) {
    errors.rate = "The custom keep rate must be above 0 and at most 1.";
  }
  if (next.keepTurns !== undefined && !isInteger(next.keepTurns, 0, 10_000)) {
    errors.keepTurns = "Keep a whole number of turns between 0 and 10000.";
  }
  if (next.minChars !== undefined && !isInteger(next.minChars, 0, Number.POSITIVE_INFINITY)) {
    errors.minChars = "Use a whole number of characters.";
  }
  if (next.chunkSize !== undefined && !isCompressorChunkSize(next.chunkSize)) {
    errors.chunkSize = "Choose 128, 256, or 512 tokens.";
  }
  if (next.chunkOverlap !== undefined && !isInteger(next.chunkOverlap, 0, 30)) {
    errors.chunkOverlap = "Use a whole percentage between 0 and 30.";
  }
  const model = next.model;
  if (model !== undefined && (typeof model !== "string" || model.trim() === "")) {
    errors.model = "Choose a checkpoint id.";
  }
  const quantize = next.quantize;
  if (quantize !== undefined && !isCompressorQuantize(quantize)) {
    errors.quantize = "Choose one of the listed exports.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

/** Server-side bounds (`compressor.ConfigFromDefaults` clamps the same way). */
function validateServer(next: Record<string, unknown>): Record<string, string> | null {
  const errors: Record<string, string> = {};
  const server = isRecord(next.server) ? next.server : {};
  const provider = server.provider;
  if (provider !== undefined && !isServerCompressorProvider(provider)) {
    errors["server.provider"] = "Choose auto, heuristic, or LLMLingua-2.";
  }
  const quantize = server.quantize;
  if (quantize !== undefined && !isServerCompressorQuantize(quantize)) {
    errors["server.quantize"] = "Choose auto, int8, or fp16.";
  }
  const model = server.model;
  if (model !== undefined && (typeof model !== "string" || model.trim() === "")) {
    errors["server.model"] = "Choose a sidecar checkpoint id.";
  }
  if (server.timeoutSecs !== undefined && !isInteger(server.timeoutSecs, 5, Number.POSITIVE_INFINITY)) {
    errors["server.timeoutSecs"] = "Use a whole number of seconds (5 or more).";
  }
  if (server.maxPerScan !== undefined && !isInteger(server.maxPerScan, 1, Number.POSITIVE_INFINITY)) {
    errors["server.maxPerScan"] = "Use a whole number of turns (1 or more).";
  }
  const tokens = server.forceTokens;
  if (tokens !== undefined && !(Array.isArray(tokens) && tokens.every((t) => typeof t === "string"))) {
    errors["server.forceTokens"] = "Force tokens must be one text token per line.";
  }
  return Object.keys(errors).length > 0 ? errors : null;
}

function forceTokensToText(value: Record<string, unknown>): Record<string, unknown> {
  const server = isRecord(value.server) ? value.server : undefined;
  if (!server || !Array.isArray(server.forceTokens)) return value;
  const tokens = server.forceTokens.filter((token): token is string => typeof token === "string");
  return { ...value, server: { ...server, forceTokens: formatForceTokens(tokens) } };
}

function forceTokensToStored(value: Record<string, unknown>): Record<string, unknown> {
  const server = isRecord(value.server) ? value.server : undefined;
  if (!server || typeof server.forceTokens !== "string") return value;
  return { ...value, server: { ...server, forceTokens: parseForceTokens(server.forceTokens) } };
}

/** The legacy server channel with the force-token text transform around it. */
function createServerChannel(): DraftChannel<Record<string, unknown>> {
  const inner = createConfigChannel({
    id: "server",
    paths: COMPRESSION_SERVER_PATHS,
    validate: validateServer,
  });
  return {
    id: inner.id,
    async load() {
      const loaded = await inner.load();
      return { value: forceTokensToText(loaded.value), token: loaded.token };
    },
    async writer(next, token, opts) {
      const echo = await inner.writer(forceTokensToStored(next), token, opts);
      return { value: forceTokensToText(echo.value), token: echo.token };
    },
    validate(next) {
      return inner.validate ? inner.validate(forceTokensToStored(next)) : null;
    },
  };
}

interface BrowserSectionProps {
  draft: DraftController;
}

function BrowserSection({ draft }: BrowserSectionProps): ReactElement {
  const channel = draft.values.browser;
  const errors = draft.fieldErrors.browser ?? {};
  const read = (path: string): unknown => readConfigPath(channel, path);
  const set = (path: string, value: unknown): void => {
    draft.setValue("browser", path, value);
  };

  const profile = choiceValue(read("profile"));
  const model = textValue(read("model"));
  const chunkSize = read("chunkSize");
  const customProfile = profile === "custom";

  return (
    <Stack gap="sm" data-ui-section="browser-compression">
      <div>
        <Text fw={600} size="sm">
          Browser compression
        </Text>
        <Text size="xs" c="dimmed">
          The in-browser worker compacts older turns before they are sent. The newest turns stay
          verbatim.
        </Text>
      </div>
      {/* TODO(P5 compressor worker): retry model load needs the browser compressor worker */}
      <Switch
        label="Enabled"
        description="The worker loads when enabled. The profile decides how much is kept; Off is the master disable."
        checked={read("enabled") === true}
        data-ui-compression-field="browser.enabled"
        onChange={(event) => set("enabled", event.currentTarget.checked)}
      />
      <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
        <div data-ui-compression-field="browser.profile">
          <Select
            label="Profile"
            description="Light keeps 80%, Balanced 65%, Strong 50%. Custom uses the rate below."
            data={[...COMPRESSOR_PROFILES]}
            value={profile}
            allowDeselect={false}
            error={errors.profile}
            onChange={(value) => {
              if (value !== null) set("profile", value);
            }}
          />
        </div>
        <div data-ui-compression-field="browser.rate">
          <NumberInput
            label="Custom keep rate"
            description="Fraction of tokens kept for the Custom profile; the named profiles ignore it."
            min={0.05}
            max={1}
            step={0.05}
            decimalScale={2}
            clampBehavior="strict"
            disabled={!customProfile}
            value={numberValue(read("rate"))}
            error={errors.rate}
            onChange={(value) => {
              if (typeof value === "number") set("rate", value);
            }}
          />
        </div>
        <div data-ui-compression-field="browser.keepTurns">
          <NumberInput
            label="Keep newest N turns raw"
            description="These turns are never compressed."
            min={0}
            max={10_000}
            allowDecimal={false}
            allowNegative={false}
            clampBehavior="strict"
            value={numberValue(read("keepTurns"))}
            error={errors.keepTurns}
            onChange={(value) => {
              if (typeof value === "number") set("keepTurns", value);
            }}
          />
        </div>
        <div data-ui-compression-field="browser.minChars">
          <NumberInput
            label="Minimum characters per turn"
            description="Shorter turns are skipped: compacting them costs more than it saves."
            min={0}
            allowDecimal={false}
            allowNegative={false}
            clampBehavior="strict"
            value={numberValue(read("minChars"))}
            error={errors.minChars}
            onChange={(value) => {
              if (typeof value === "number") set("minChars", value);
            }}
          />
        </div>
        <div data-ui-compression-field="browser.chunkSize">
          <Select
            label="Chunk size (model tokens)"
            description="Token window per model pass; larger windows are slower but see more context."
            data={[...COMPRESSOR_CHUNK_SIZE_OPTIONS]}
            value={chunkSize === undefined ? null : String(chunkSize)}
            allowDeselect={false}
            error={errors.chunkSize}
            onChange={(value) => {
              if (value === null) return;
              const size = Number.parseInt(value, 10);
              if (isCompressorChunkSize(size)) set("chunkSize", size);
            }}
          />
        </div>
        <div data-ui-compression-field="browser.chunkOverlap">
          <NumberInput
            label="Chunk overlap (%)"
            description="Context shared by adjacent windows; it is never duplicated in the output."
            min={0}
            max={30}
            allowDecimal={false}
            allowNegative={false}
            clampBehavior="strict"
            value={numberValue(read("chunkOverlap"))}
            error={errors.chunkOverlap}
            onChange={(value) => {
              if (typeof value === "number") set("chunkOverlap", value);
            }}
          />
        </div>
        <div data-ui-compression-field="browser.model">
          <Select
            label="Browser model"
            description="ONNX checkpoint used by the worker. DistilRoBERTa is the default; TinyBERT and XLM-R are LLMLingua-2 classifiers."
            data={compressorModelOptions(model)}
            value={model === "" ? null : model}
            allowDeselect={false}
            searchable
            error={errors.model}
            onChange={(value) => {
              if (value !== null) set("model", value);
            }}
          />
        </div>
        <div data-ui-compression-field="browser.quantize">
          <Select
            label="Browser quantization"
            description="Smaller exports download faster and trade accuracy. The list only offers exports the checkpoint ships."
            data={[...quantizeOptionsFor(model)]}
            value={choiceValue(read("quantize"))}
            allowDeselect={false}
            error={errors.quantize}
            onChange={(value) => {
              if (value !== null) set("quantize", value);
            }}
          />
        </div>
      </SimpleGrid>
      <Text size="xs" c="dimmed">
        If the chosen checkpoint fails to load (offline download, bad export, browser memory), this
        session retries progressively smaller exports. The saved model is never changed.
      </Text>
    </Stack>
  );
}

interface ServerSectionProps {
  draft: DraftController;
}

/** The legacy block: renders only for an admin, inside a collapsed section. */
function ServerSection({ draft }: ServerSectionProps): ReactElement {
  const channel = draft.values.server;
  const errors = draft.fieldErrors.server ?? {};
  const read = (path: string): unknown => readConfigPath(channel, path);
  const set = (path: string, value: unknown): void => {
    draft.setValue("server", path, value);
  };
  const errorFor = (field: string): string | undefined => errors[`server.${field}`];

  const serverModel = textValue(read("server.model"));

  return (
    <div data-ui-section="server-compression">
      <Accordion variant="separated" chevronPosition="left">
        <Accordion.Item value="server">
          <Accordion.Control>Server compression (moves to System)</Accordion.Control>
          <Accordion.Panel>
            <Stack gap="sm">
              <Text size="xs" c="dimmed">
                Background compaction of already-stored turns. These rows move to the admin Server
                page when the D-170 split lands.
              </Text>
              <Switch
                label="Enabled"
                description="Background worker; skips turns that are already compressed."
                checked={read("server.enabled") === true}
                data-ui-compression-field="server.server.enabled"
                onChange={(event) => set("server.enabled", event.currentTarget.checked)}
              />
              <SimpleGrid cols={{ base: 1, sm: 2 }} spacing="sm">
                <div data-ui-compression-field="server.server.provider">
                  <Select
                    label="Provider"
                    description="auto probes the bundled Python sidecar and falls back to the pure-Go heuristic."
                    data={[...SERVER_COMPRESSOR_PROVIDERS]}
                    value={choiceValue(read("server.provider"))}
                    allowDeselect={false}
                    error={errorFor("provider")}
                    onChange={(value) => {
                      if (value !== null) set("server.provider", value);
                    }}
                  />
                </div>
                <div data-ui-compression-field="server.server.endpoint">
                  <TextInput
                    label="Sidecar endpoint"
                    description="Loopback URL of the companion; blank uses the bundled default."
                    placeholder="http://127.0.0.1:8099/compress"
                    value={textValue(read("server.endpoint"))}
                    onChange={(event) => set("server.endpoint", event.currentTarget.value)}
                  />
                </div>
                <div data-ui-compression-field="server.server.model">
                  <Select
                    label="Server model"
                    description="LLMLingua-2 checkpoint the sidecar loads."
                    data={serverCompressorModelOptions(serverModel)}
                    value={serverModel === "" ? null : serverModel}
                    allowDeselect={false}
                    searchable
                    error={errorFor("model")}
                    onChange={(value) => {
                      if (value !== null) set("server.model", value);
                    }}
                  />
                </div>
                <div data-ui-compression-field="server.server.quantize">
                  <Select
                    label="Server quantization"
                    description="Precision requested from the sidecar per call."
                    data={[...SERVER_COMPRESSOR_QUANTIZE_OPTIONS]}
                    value={choiceValue(read("server.quantize"))}
                    allowDeselect={false}
                    error={errorFor("quantize")}
                    onChange={(value) => {
                      if (value !== null) set("server.quantize", value);
                    }}
                  />
                </div>
                <div data-ui-compression-field="server.server.timeoutSecs">
                  <NumberInput
                    label="Sidecar timeout (seconds)"
                    description="How long one compaction request may take before the heuristic takes over."
                    min={5}
                    allowDecimal={false}
                    allowNegative={false}
                    clampBehavior="strict"
                    value={numberValue(read("server.timeoutSecs"))}
                    error={errorFor("timeoutSecs")}
                    onChange={(value) => {
                      if (typeof value === "number") set("server.timeoutSecs", value);
                    }}
                  />
                </div>
                <div data-ui-compression-field="server.server.maxPerScan">
                  <NumberInput
                    label="Max turns per scan"
                    description="Cap on turns compacted in one background scan."
                    min={1}
                    allowDecimal={false}
                    allowNegative={false}
                    clampBehavior="strict"
                    value={numberValue(read("server.maxPerScan"))}
                    error={errorFor("maxPerScan")}
                    onChange={(value) => {
                      if (typeof value === "number") set("server.maxPerScan", value);
                    }}
                  />
                </div>
              </SimpleGrid>
              <div data-ui-compression-field="server.server.forceTokens">
                <Textarea
                  label="Force tokens for LLMLingua-2"
                  description="Tokens the compressor must keep, one per line. \n, \r, \t, and \\\\ are escaped."
                  autosize
                  minRows={4}
                  maxRows={12}
                  spellCheck={false}
                  value={textValue(read(FORCE_TOKENS_FIELD))}
                  error={errorFor("forceTokens")}
                  onChange={(event) => set(FORCE_TOKENS_FIELD, event.currentTarget.value)}
                />
              </div>
              <Switch
                label="Drop consecutive tokens (LLMLingua-2)"
                checked={read("server.dropConsecutive") === true}
                data-ui-compression-field="server.server.dropConsecutive"
                onChange={(event) => set("server.dropConsecutive", event.currentTarget.checked)}
              />
              <Text size="xs" c="dimmed">
                The built-in heuristic works without extra software. The named LLMLingua-2 models
                require a local or remote sidecar; force tokens and drop-consecutive ride along with
                every request.
              </Text>
            </Stack>
          </Accordion.Panel>
        </Accordion.Item>
      </Accordion>
    </div>
  );
}

export const page: SettingsPageDef = {
  id: "compression",
  title: "Compression (browser)",
  channels(ctx: SettingsPageContext): DraftChannel<unknown>[] {
    const browser = createConfigChannel({
      id: "browser",
      paths: COMPRESSION_PATHS,
      validate: validateBrowser,
    });
    // The server rows are an operator concern: a non-admin never gets the
    // channel, so a stray control could not write it either.
    if (!ctx.isAdmin) return [browser];
    return [browser, createServerChannel()];
  },
  render(ctx: SettingsPageContext, draft: DraftController): ReactElement {
    const loadError = draft.loadError;
    if (loadError !== null) {
      return (
        <ErrorBlock
          title="Compression unavailable"
          message={loadError.message}
          retry={() => {
            void draft.reload(loadError.channelId);
          }}
        />
      );
    }
    return (
      <Stack gap="xl" data-ui-page="compression">
        <BrowserSection draft={draft} />
        {ctx.isAdmin ? <ServerSection draft={draft} /> : null}
      </Stack>
    );
  },
};
