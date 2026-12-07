import { z } from 'zod';

export * from './learning.ts';
export * from './diagnostics.ts';
export * from './expressions.ts';
import { mode, entryPoint, type Suggestion } from './learning.ts';

export const sampleRate = 24000;
export const audioConfig = { sampleRate, channels: 1, encoding: 'pcm16' } as const;
const id = z.string().min(1).max(160);
export const clientEvent = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session.start'),
    personaId: id,
    previousSessionId: id.optional(),
    entryPoint: entryPoint.optional(),
    supportsHintReceipts: z.boolean().optional(),
    topicHint: z.string().trim().max(40).optional(),
    mode: mode.optional(),
    token: z.string().max(512).optional(),
    audioConfig: z.object({
      sampleRate: z.literal(24000),
      channels: z.literal(1),
      encoding: z.literal('pcm16'),
    }),
  }),
  z.object({ type: z.literal('audio.input'), chunk: z.string().min(4).max(16384).base64() }),
  z.object({ type: z.literal('control.interrupt'), messageId: id, playedMs: z.number().int().nonnegative() }),
  z.object({ type: z.literal('playback.finished'), messageId: id }),
  z.object({ type: z.literal('audio.commit'), turnId: id }),
  z.object({ type: z.literal('lifeline.request'), requestId: id, turnId: id }),
  z.object({ type: z.literal('lifeline.shown'), requestId: id, turnId: id }),
  z.object({ type: z.literal('lifeline.dismiss'), requestId: id, turnId: id }),
  z.object({ type: z.literal('session.ping') }),
  z.object({ type: z.literal('session.end') }),
]);
export type ClientEvent = z.infer<typeof clientEvent>;
export type Role = 'user' | 'assistant';
export type ServerEvent =
  | {
      type: 'session.ready';
      sessionId: string;
      providerMode: 'native' | 'cascade';
      hintReceipts?: boolean;
      heartbeat?: boolean;
      audioConfig: typeof audioConfig;
    }
  | { type: 'state.changed'; state: 'thinking' | 'listening'; messageId?: string }
  | {
      type: 'transcript';
      messageId: string;
      role: Role;
      text: string;
      final: boolean;
      interrupted?: boolean;
      ordinal?: number;
    }
  | { type: 'audio.chunk'; messageId: string; chunk: string; seq: number; sampleRate: 24000 }
  | { type: 'audio.done' | 'playback.clear'; messageId: string }
  | { type: 'lifeline.suggestions'; requestId: string; turnId: string; suggestions: Suggestion[] }
  | { type: 'lifeline.error'; requestId: string; turnId: string; message: string }
  | { type: 'session.pong' }
  | { type: 'session.ended'; sessionId: string }
  | { type: 'error'; message: string };
