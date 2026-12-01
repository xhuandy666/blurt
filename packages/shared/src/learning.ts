import { z } from 'zod';

export const mode = z.enum(['native', 'cascade']);
export const speechProvider = z.enum(['openai', 'edge']);
export const voiceName = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/);
export const personaFields = z
  .object({
    name: z.string().trim().min(1).max(80),
    relationship: z.string().trim().min(1).max(120),
    instructions: z.string().trim().min(1).max(5000),
    mode,
    tts: speechProvider,
    voice: voiceName,
    edgeVoice: voiceName.regex(/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/),
  })
  .strict();
export type Persona = z.infer<typeof personaFields> & { id: string };
export const memoryEdit = z
  .object({
    notes: z.string().trim().max(16000),
    through: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
    revision: z.number().int().nonnegative(),
  })
  .strict();
export const contactEdit = z
  .object({
    persona: personaFields.partial(),
    memory: memoryEdit.optional(),
  })
  .strict();
export type ContactEdit = z.infer<typeof contactEdit>;
export interface ContactProfile {
  persona: Persona;
  memory: { notes: string[]; through: number; revision: number };
}
export const scope = z.enum(['native', 'asr', 'chat', 'tts', 'review']);
export type Scope = z.infer<typeof scope>;
export interface Service {
  baseUrl: string;
  model: string;
  apiKey: string;
}
export type Services = Record<Scope, Service>;
export const profilePatch = z
  .object({
    baseUrl: z
      .string()
      .url()
      .max(500)
      .refine((s) => {
        if (!URL.canParse(s)) return false;
        const u = new URL(s);
        return (
          ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash
        );
      }),
    model: z.string().trim().min(1).max(150),
    apiKey: z.string().max(2048),
  })
  .partial()
  .strict();
export const settingsPatch = z.partialRecord(scope, profilePatch);
export const jobKind = z.enum(['summary', 'review']);
export type JobKind = z.infer<typeof jobKind>;
export const suggestions = z.object({
  suggestions: z
    .array(
      z.object({
        targetText: z.string().trim().min(1).max(200),
        nativeHint: z.string().trim().min(1).max(150),
      }),
    )
    .length(2)
    .refine((a) => a.length === 2 && a[0].targetText.toLowerCase() !== a[1].targetText.toLowerCase()),
});
export type Suggestion = z.infer<typeof suggestions>['suggestions'][number];
export const summaryOutput = z.object({ points: z.array(z.string().trim().min(1).max(300)).max(5) });
export const cardsOutput = z.object({
  cards: z.array(
    z.object({
      messageId: z.string(),
      nativeExpression: z.string().trim().min(1).max(500),
      explanation: z
        .string()
        .trim()
        .min(1)
        .refine((s) => [...s].length <= 30),
    }),
  ),
});
export const translationOutput = z.object({ translation: z.string().trim().min(1).max(8000) });
export interface SpeechSnapshot {
  provider: 'openai' | 'edge';
  voice: string;
  model: string;
  baseUrl: string;
}
export interface CallSnapshot {
  persona: Persona;
  mode: 'native' | 'cascade';
  speech: SpeechSnapshot;
}
export interface ReviewData {
  id: string;
  snapshot: CallSnapshot | null;
  messages: { id: string; role: string; content: string; status: string }[];
  jobs: { kind: JobKind; state: 'pending' | 'running' | 'completed' | 'failed'; error: string | null }[];
  points: string[];
  cards: { messageId: string; nativeExpression: string; explanation: string }[];
}
