// Provider-endpoint (API) detail editor (ui-collections-guided.md 6.2). An API
// is the provider account: protocol + endpoint + auth. Field groups mirror the
// Lit `renderAPIForm`: identity/protocol, endpoint mode and its details, auth,
// concurrency, and the extra-header map.

import type { ReactElement } from "react";
import { Anchor, Stack, Text } from "@mantine/core";
import type { DraftController } from "../../../editor/draft-controller";
import {
  AUTH_SCHEME_OPTIONS,
  CLIENT_SOURCE_OPTIONS,
  ENDPOINT_MODE_OPTIONS,
} from "../../options";
import type { ProviderSpec } from "./queries";
import type { SecretInfo } from "../../../api/entities";
import {
  ComboboxField,
  FormSection,
  JsonField,
  SelectField,
  SwitchField,
  TextField,
  asText,
  fieldValue,
} from "./fields";

export interface ApiEditorProps {
  draft: DraftController;
  channel: string;
  secrets: readonly SecretInfo[];
  providers: readonly ProviderSpec[];
}

const SCHEME_OPTIONS = [
  { value: "http", label: "http" },
  { value: "https", label: "https" },
];

/**
 * The API form. `protocol` is server-driven (`GET /providers`): a preset owns
 * its base URL and endpoint modes, and a protocol change resets the base URL
 * instead of leaving a stale path behind.
 */
export function ApiEditor({ draft, channel, secrets, providers }: ApiEditorProps): ReactElement {
  const protocol = asText(fieldValue(draft, channel, "protocol"));
  const provider = providers.find((entry) => entry.key === protocol);
  const mode = asText(fieldValue(draft, channel, "endpoint_mode")) || "api";
  const secretName = asText(fieldValue(draft, channel, "secret_name"));
  const scheme = asText(fieldValue(draft, channel, "auth_scheme")) || "bearer";
  const hasAuth = scheme === "none" || secretName !== "";
  const modes =
    provider === undefined
      ? ENDPOINT_MODE_OPTIONS
      : ENDPOINT_MODE_OPTIONS.filter((option) => provider.endpoint_modes.includes(option.value));

  return (
    <Stack gap="md" data-ui-editor="api">
      <FormSection
        title="Provider endpoint"
        description="An API is the provider account: protocol, endpoint, and auth. Connection type, model, and generation settings belong to a connection under it."
      >
        <TextField
          draft={draft}
          channel={channel}
          field="name"
          label="Name"
          description="Label for this provider account; connection rows show it as the account they belong to."
          placeholder="OpenAI, OpenRouter, Local Kobold"
        />
        <SelectField
          draft={draft}
          channel={channel}
          field="protocol"
          label="Protocol"
          description="Transport family: endpoint paths, supported connection types, and auth behavior."
          data={providers.map((entry) => ({ value: entry.key, label: entry.label }))}
          onChanged={(next) => {
            const spec = providers.find((entry) => entry.key === next);
            if (spec === undefined) return;
            draft.setValue(channel, "connection", spec.default_base_url ?? "");
            const current = asText(fieldValue(draft, channel, "endpoint_mode"));
            if (spec.endpoint_modes.length > 0 && !spec.endpoint_modes.includes(current)) {
              draft.setValue(channel, "endpoint_mode", "api");
            }
          }}
        />
        {provider === undefined ? null : (
          <Text size="xs" c="dimmed" data-ui-api-provider-hint>
            {provider.note ?? provider.label}
            {provider.docs_url ? (
              <>
                {" / "}
                <Anchor href={provider.docs_url} target="_blank" rel="noreferrer" size="xs">
                  docs
                </Anchor>
              </>
            ) : null}
            {provider.default_base_url ? ` / default ${provider.default_base_url}` : ""}
          </Text>
        )}
      </FormSection>

      <FormSection
        title="Endpoint"
        description="api uses the base URL as-is; fixed targets a host you enter; client resolves the caller address per request."
      >
        <SelectField
          draft={draft}
          channel={channel}
          field="endpoint_mode"
          label="Mode"
          data={modes.map((option) => ({ ...option }))}
        />
        {mode === "api" ? (
          <TextField
            draft={draft}
            channel={channel}
            field="connection"
            label="Base URL"
            description="Provider root used in api mode. Model and chat paths are appended from the provider spec."
            placeholder={provider?.default_base_url ?? "https://api.openai.com/v1 (or local)"}
          />
        ) : (
          <Stack gap="sm" data-ui-endpoint-details>
            {mode === "fixed" || mode === "client" ? (
              <>
                <SelectField
                  draft={draft}
                  channel={channel}
                  field="endpoint_scheme"
                  label="Scheme"
                  description="http or https for the resolved endpoint address."
                  data={SCHEME_OPTIONS}
                />
                <TextField
                  draft={draft}
                  channel={channel}
                  field="endpoint_port"
                  label="Port"
                  description="Provider port for fixed/client endpoint modes."
                  placeholder={
                    provider?.default_local_port === undefined
                      ? "port"
                      : String(provider.default_local_port)
                  }
                  numeric
                />
              </>
            ) : null}
            {mode === "fixed" ? (
              <TextField
                draft={draft}
                channel={channel}
                field="endpoint_host"
                label="Host / IP"
                description="Fixed target host or LAN IP the provider runs on."
                placeholder="192.168.1.50"
              />
            ) : null}
            {mode === "client" ? (
              <Stack gap="sm" data-ui-client-endpoint>
                <SelectField
                  draft={draft}
                  channel={channel}
                  field="client_source"
                  label="Client address source"
                  description="auto tries proxy headers, then the socket, then the browser hint; the other options force one source."
                  data={CLIENT_SOURCE_OPTIONS.map((option) => ({ ...option }))}
                />
                <SwitchField
                  draft={draft}
                  channel={channel}
                  field="trust_proxy"
                  label="Trust proxy headers"
                  description="Accept X-Forwarded-For/X-Real-IP. Only enable behind a proxy you control."
                />
                <SwitchField
                  draft={draft}
                  channel={channel}
                  field="use_webrtc"
                  label="Try WebRTC detection"
                  description="Ask the browser for its local address when the server cannot see it."
                />
              </Stack>
            ) : null}
          </Stack>
        )}
      </FormSection>

      <FormSection
        title="Auth and limits"
        description="The secret is stored separately and is never displayed here."
      >
        <ComboboxField
          draft={draft}
          channel={channel}
          field="secret_name"
          label="Secret name"
          description="Stored secret this API authenticates with. Secrets are write-only."
          placeholder="select or type"
          data={secrets.map((secret) => secret.name)}
        />
        <SelectField
          draft={draft}
          channel={channel}
          field="auth_scheme"
          label="Auth scheme"
          description="bearer sends Authorization: Bearer; x-api-key sends X-Api-Key; none sends no auth header."
          data={AUTH_SCHEME_OPTIONS.map((option) => ({ ...option }))}
        />
        {hasAuth ? null : (
          <Text size="xs" c="orange" data-ui-api-no-auth>
            Calls to this endpoint are rejected (401) until it has a secret or auth scheme none.
          </Text>
        )}
        <TextField
          draft={draft}
          channel={channel}
          field="max_concurrency"
          label="Max concurrent (absolute)"
          description="Hard concurrency cap for this account, before per-connection caps."
          numeric
        />
      </FormSection>

      <FormSection title="Headers" description="Merged into every call from this API.">
        <JsonField
          draft={draft}
          channel={channel}
          field="headers"
          label="Headers JSON"
          description="Extra request headers. Values are sent as-is."
        />
      </FormSection>
    </Stack>
  );
}
