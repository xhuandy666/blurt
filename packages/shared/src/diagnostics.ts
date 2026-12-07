import { z } from 'zod';
export const diagnosticCommand = z.discriminatedUnion('type', [
  z.object({ type: z.literal('authorize'), token: z.string().max(512) }),
  z.object({ type: z.literal('listen') }),
  z.object({ type: z.literal('played') }),
]);
export type DiagnosticEvent =
  | { type: 'authorized' | 'ready' | 'done' }
  | { type: 'chunk'; chunk: string }
  | { type: 'error'; message: string };
