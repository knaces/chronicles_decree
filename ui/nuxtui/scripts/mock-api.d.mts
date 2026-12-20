// Type surface for the dev mock API consumed by vite.config.ts. Runtime lives in mock-api.mjs.
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Plugin } from 'vite';

export function mockApiPlugin(): Plugin;
export function createMockHandler(): (req: IncomingMessage, res: ServerResponse) => boolean;
export function registeredRouteIds(): string[];
export function resetMockState(options?: Record<string, unknown>): unknown;
export const schemaExportCount: number;
