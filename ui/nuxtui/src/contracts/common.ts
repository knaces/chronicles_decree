import { z } from 'zod';

// Hand-written wire primitives shared by the generated contract and runtime
// code. Server shapes (read loose / request strict) live in wire.generated.ts.

/** Unix epoch milliseconds (Go int64). */
export const TimestampSchema = z.number().int();
export type Timestamp = z.infer<typeof TimestampSchema>;

/** Opaque non-empty resource identifier. */
export const IdSchema = z.string().min(1);
export type Id = z.infer<typeof IdSchema>;

export const HttpMethodSchema = z.enum(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export type HttpMethod = z.infer<typeof HttpMethodSchema>;

/** Any JSON value (no undefined, no functions). */
export const JsonValueSchema = z.json();
export type JsonValue = z.infer<typeof JsonValueSchema>;

/** Any JSON object. */
export const JsonObjectSchema = z.record(z.string(), JsonValueSchema);
export type JsonObject = z.infer<typeof JsonObjectSchema>;

/** Empty request body sent as `{}` on POST endpoints that take no fields. */
export const EmptyRequestSchema = z.strictObject({});
export type EmptyRequest = z.infer<typeof EmptyRequestSchema>;

/** Empty JSON response body (server `Empty`). */
export const EmptyResponseSchema = z.looseObject({});
export type EmptyResponse = z.infer<typeof EmptyResponseSchema>;

/** Flat error envelope returned by every failed request ({error, code, ...details}). */
export const ErrorEnvelopeSchema = z.looseObject({
  error: z.string(),
  code: z.string(),
  /** Current resource/row on 409 conflicts. */
  current: z.unknown().optional(),
  /** Validation / guided details or structured extras. */
  details: z.unknown().optional(),
  /** Seconds to wait on 429/queue_full/throttled. */
  retry_after: z.number().optional(),
  /** Queue/job limit on queue_full. */
  limit: z.number().optional(),
  /** Row/UI/extension cap on too-large errors. */
  cap: z.number().optional(),
  /** Actual bytes on too-large errors. */
  bytes: z.number().optional(),
  /** Server request id attached to 5xx responses. */
  request_id: z.string().optional(),
});
export type ErrorEnvelope = z.infer<typeof ErrorEnvelopeSchema>;

/** Stable error codes shared by server and client contracts. */
export const KNOWN_ERROR_CODES = [
  'validation',
  'not_configured',
  'generate_required',
  'unauthorized',
  'forbidden',
  'step_up_required',
  'not_found',
  'job_lost',
  'conflict',
  'busy',
  'idempotency_conflict',
  'ui_state_conflict',
  'ui_state_too_large',
  'extension_too_large',
  'queue_full',
  'throttled',
  'upstream',
  'guided_invalid',
  'internal',
] as const;

export const KnownErrorCodeSchema = z.enum(KNOWN_ERROR_CODES);
export type KnownErrorCode = z.infer<typeof KnownErrorCodeSchema>;

/** HTTP status for each known error code (see server/docs/http-api.md). */
export const ERROR_STATUS_BY_CODE: Record<KnownErrorCode, number> = {
  validation: 400,
  not_configured: 400,
  generate_required: 400,
  unauthorized: 401,
  forbidden: 403,
  step_up_required: 403,
  not_found: 404,
  job_lost: 410,
  conflict: 409,
  busy: 409,
  idempotency_conflict: 409,
  ui_state_conflict: 409,
  ui_state_too_large: 413,
  extension_too_large: 413,
  queue_full: 429,
  throttled: 429,
  guided_invalid: 422,
  upstream: 502,
  internal: 500,
};
