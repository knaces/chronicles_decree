// Connection/API form parsing: form -> payload builders.
//
// The Settings → Connections element owns selection and API calls; this module
// owns the wire shape, so validation is testable without the element.
import { formValue } from "./forms";
import { IMAGE_FOCUS } from "./commands";
import { mergeChat, validateChatDraft, type ChatDraft } from "./chat-options";
import type { API, Connection, ConnectionScrollSettings, EndpointConfig } from "../api/types";

/** Parses a JSON field that must hold an object. */
export function parseObject(text: string, label: string): Record<string, unknown> {
  if (!text.trim()) return {};
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new Error(`${label}: invalid JSON`);
  }
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label}: expected a JSON object`);
  }
  return value as Record<string, unknown>;
}

/** Parses a JSON field as a flat string map (headers). */
export function headers(text: string, label: string): Record<string, string> {
  return parseObject(text, label) as Record<string, string>;
}

/** Endpoint mode/details from the API form. */
export function apiEndpoint(form: HTMLFormElement): EndpointConfig {
  const mode = (formValue(form, "endpoint_mode") || "api") as EndpointConfig["mode"];
  const endpoint: EndpointConfig = { mode };
  if (mode === "fixed" || mode === "client") {
    endpoint.scheme = (formValue(form, "endpoint_scheme") || "http") as EndpointConfig["scheme"];
    endpoint.port = Number(formValue(form, "endpoint_port")) || undefined;
  }
  if (mode === "fixed") {
    endpoint.host = formValue(form, "endpoint_host").trim();
  }
  if (mode === "client") {
    endpoint.client = {
      source: (formValue(form, "client_source") ||
        "auto") as NonNullable<EndpointConfig["client"]>["source"],
      trust_proxy:
        (form.elements.namedItem("trust_proxy") as HTMLInputElement | null)?.checked ?? false,
      use_webrtc:
        (form.elements.namedItem("use_webrtc") as HTMLInputElement | null)?.checked ?? false,
    };
  }
  return endpoint;
}

/** KoboldCpp-only provider config from the connection form. */
export function providerConfig(
  form: HTMLFormElement,
  providerKey: string,
): Record<string, unknown> | undefined {
  if (providerKey !== "koboldcpp") return undefined;
  return {
    prompt_template: formValue(form, "kobold_prompt_template").trim() || undefined,
    max_context_length: Number(formValue(form, "kobold_max_context_length")) || undefined,
    rep_pen: Number(formValue(form, "kobold_rep_pen")) || undefined,
  };
}

/** API row payload (the path name/id are supplied by the caller). */
export function apiPayload(form: HTMLFormElement, existing?: API): Omit<API, "id"> {
  const protocol = formValue(form, "protocol").trim() || "openai";
  const endpointMode = formValue(form, "endpoint_mode") || "api";
  const connection =
    endpointMode === "api"
      ? formValue(form, "connection").trim()
      : (existing?.connection ?? "").trim();
  return {
    name: formValue(form, "name").trim() || protocol,
    connection,
    protocol,
    config: {
      endpoint: apiEndpoint(form),
      secret_name: formValue(form, "secret_name").trim() || undefined,
      auth_scheme: formValue(form, "auth_scheme") || undefined,
      headers: headers(formValue(form, "headers"), "headers"),
      max_concurrency: Number(formValue(form, "max_concurrency")) || undefined,
    },
  };
}

export interface ConnectionFormContext {
  /** Protocol of the selected API (used for provider-specific fields). */
  providerKey: string;
  /** Draft chat options (the structured editor keeps unmanaged keys). */
  chatDraft: ChatDraft;
  /** Connection Scroll block; nil/omitted means "use the shipped block". */
  scroll?: ConnectionScrollSettings;
}

/** Connection row payload. */
export function connectionPayload(
  form: HTMLFormElement,
  ctx: ConnectionFormContext,
): Omit<Connection, "id"> {
  const type = formValue(form, "type") as Connection["type"];
  const apiId = Number(formValue(form, "api_id"));
  let params: Record<string, unknown>;
  if (type === "chat") {
    const other = parseObject(formValue(form, "other_params"), "other params");
    const advanced = parseObject(formValue(form, "advanced_chat"), "advanced chat JSON");
    const bodyRaw = formValue(form, "request_json").trim();
    const body = bodyRaw ? parseObject(bodyRaw, "body JSON") : null;
    const invalid = validateChatDraft(ctx.chatDraft);
    if (invalid) throw new Error(invalid);
    const chat = mergeChat(ctx.chatDraft, advanced, body);
    params = { ...other };
    if (Object.keys(chat).length > 0) params.chat = chat;
  } else {
    params = parseObject(formValue(form, "params"), "params");
  }
  const focusInstructions = Object.fromEntries(
    IMAGE_FOCUS.map((focus) => [focus, formValue(form, `image_focus_${focus}`).trim()]).filter(
      ([, value]) => value,
    ),
  ) as Record<string, string>;

  return {
    type,
    name: formValue(form, "name"),
    provider: formValue(form, "provider").trim() || undefined,
    api_id: apiId,
    config: {
      model: formValue(form, "model").trim(),
      provider_sticky:
        (form.elements.namedItem("provider_sticky") as HTMLInputElement | null)?.checked ||
        undefined,
      provider_config: providerConfig(form, ctx.providerKey),
      tokenizer: formValue(form, "tokenizer") || undefined,
      params,
      extra_header: headers(formValue(form, "extra_header"), "extra_header"),
      max_concurrency: Number(formValue(form, "max_concurrency")) || undefined,
      party_specialized: (form.elements.namedItem("party_specialized_enabled") as HTMLInputElement | null)
        ?.checked
        ? {
            enabled: true,
            min_window: Number(formValue(form, "party_specialized_min")) || 0,
            max_window: Number(formValue(form, "party_specialized_max")) || 0,
          }
        : undefined,
      scroll: ctx.scroll,
      multimodal:
        type === "multimodal"
          ? {
              image: (form.elements.namedItem("mm_image") as HTMLInputElement | null)?.checked ?? false,
              audio_generate:
                (form.elements.namedItem("mm_audio_generate") as HTMLInputElement | null)?.checked ??
                false,
              audio_stream:
                (form.elements.namedItem("mm_audio_stream") as HTMLInputElement | null)?.checked ??
                false,
              documents:
                (form.elements.namedItem("mm_documents") as HTMLInputElement | null)?.checked ??
                false,
            }
          : undefined,
      image_textgen_pre: formValue(form, "image_textgen_pre").trim() || undefined,
      image_textgen_post: formValue(form, "image_textgen_post").trim() || undefined,
      image_focus_instructions: Object.keys(focusInstructions).length ? focusInstructions : undefined,
      image_width: Number(formValue(form, "image_width")) || undefined,
      image_height: Number(formValue(form, "image_height")) || undefined,
      image_steps: Number(formValue(form, "image_steps")) || undefined,
      image_cfg: Number(formValue(form, "image_cfg")) || undefined,
      image_prompt: formValue(form, "image_prompt").trim() || undefined,
      image_negativeprompt: formValue(form, "image_negativeprompt").trim() || undefined,
    },
  };
}
