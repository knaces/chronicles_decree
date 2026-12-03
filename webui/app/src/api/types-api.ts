// Provider accounts, connections, models, secrets, and health.

import type { ConnectionScrollSettings } from "./types-settings";

export interface ConnectionSummary {
  id: number;
  name: string;
  type?: string;
}

export interface APIConfig {
  name?: string;
  endpoint?: EndpointConfig;
  secret_name?: string;
  auth_scheme?: string;
  headers?: Record<string, string>;
  max_concurrency?: number;
}

export interface API {
  id: number;
  name: string;
  connection: string;
  protocol: string;
  config?: APIConfig;
}

export interface ClientEndpointConfig {
  source?: "auto" | "proxy" | "remote" | "hint";
  trust_proxy?: boolean;
  use_webrtc?: boolean;
}

export interface EndpointConfig {
  mode?: "api" | "client" | "fixed" | "bridge";
  scheme?: "http" | "https";
  host?: string;
  port?: number;
  client?: ClientEndpointConfig;
}

export interface ConnectionConfig {
  model?: string;
  endpoint?: EndpointConfig;
  provider_sticky?: boolean;
  provider_config?: Record<string, unknown>;
  tokenizer?: string;
  params?: Record<string, unknown>;
  extra_header?: Record<string, string>;
  max_concurrency?: number;
  party_specialized?: {
    enabled: boolean;
    min_window?: number;
    max_window?: number;
  };
  /** Connection-owned Scroll budget/cache (nil = shipped defaults). */
  scroll?: ConnectionScrollSettings;
  multimodal?: {
    image?: boolean;
    audio_generate?: boolean;
    audio_stream?: boolean;
    documents?: boolean;
  };
  image_textgen_pre?: string;
  image_textgen_post?: string;
  image_focus_instructions?: Record<string, string>;
  image_width?: number;
  image_height?: number;
  image_steps?: number;
  image_cfg?: number;
  image_prompt?: string;
  image_negativeprompt?: string;
}

export type ConnectionType = "chat" | "image" | "multimodal" | "image_textgen";

/** Every connection type, in catalog/display order. */
export const CONNECTION_TYPES: readonly ConnectionType[] = [
  "chat",
  "image",
  "multimodal",
  "image_textgen",
];

export interface Connection {
  id: number;
  type: ConnectionType;
  name: string;
  provider?: string;
  api_id: number;
  config?: ConnectionConfig;
}

export interface CacheConnection {
  id: number;
  name: string;
  type: ConnectionType;
  reasoning?: string;
}

export interface CacheVariant {
  key: string;
  label: string;
  connections: CacheConnection[];
}

export interface CacheGroup {
  key: string;
  endpoint: string;
  provider: string;
  model: string;
  variants: CacheVariant[];
}

export interface ModelInfo {
  id: string;
  owned_by?: string;
  context_window?: number;
  max_output_tokens?: number;
  input_cost_per_million?: number;
  output_cost_per_million?: number;
  mode?: string;
  supports_vision?: boolean;
  supports_reasoning?: boolean;
  metadata_source?: string;
}

/** One upstream provider an aggregate router (OpenRouter/NanoGPT) can use. */
export interface UpstreamProvider {
  id: string;
  name?: string;
  available?: boolean;
}

export interface UpstreamProviderList {
  providers: UpstreamProvider[];
  protocol?: string;
  model?: string;
  fetched_at?: number;
  cached?: boolean;
  stale?: boolean;
  error?: string;
}

export interface ProviderSpec {
  key: string;
  label: string;
  connection_types: string[];
  endpoint_modes: string[];
  default_local_port?: number;
  default_base_url?: string;
  default_chat_path?: string;
  default_models_path?: string;
  default_image_path?: string;
  note?: string;
  docs_url?: string;
  supports_stream: boolean;
  supports_models: boolean;
}

export interface ClientAddressInfo {
  remote_ip?: string;
  proxy_ip?: string;
  hint_ip?: string;
  effective_ip?: string;
  endpoint_source?: string;
  base_url?: string;
  resolution_error?: string;
  connection?: {
    id: number;
    api_id?: number;
    name?: string;
    protocol?: string;
    mode?: string;
    source?: string;
    trust_proxy?: boolean;
    use_webrtc?: boolean;
  };
  api?: {
    id: number;
    name?: string;
    protocol?: string;
    mode?: string;
    source?: string;
    trust_proxy?: boolean;
    use_webrtc?: boolean;
  };
}

export interface SecretInfo {
  name: string;
  account: string;
}

export interface ConnectionTest {
  ok: boolean;
  model?: string;
  base_url?: string;
  endpoint_source?: string;
  client_ip?: string;
  latency_ms: number;
  reply?: string;
  error?: string;
}

export interface ConnectionHealth {
  ok: boolean;
  reachable: boolean;
  status?: number;
  latency_ms: number;
  models?: number;
  error?: string;
}
