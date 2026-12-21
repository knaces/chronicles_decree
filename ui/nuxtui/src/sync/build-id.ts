// Build identity injected by Vite `define` as the bare global `__APP_BUILD_ID__`.
// Dev/test builds leave it undefined; the identifier is only read through
// `typeof` so an un-replaced reference stays safe in Node/happy-dom tests.

declare const __APP_BUILD_ID__: string | undefined;

export const WORKER_BUILD_ID: string =
  typeof __APP_BUILD_ID__ === 'string' && __APP_BUILD_ID__.trim().length > 0
    ? __APP_BUILD_ID__
    : 'dev';
