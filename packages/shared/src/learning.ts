import { contextKeys, type UsageHit } from './expressions.ts';
import { z } from 'zod';

export const mode = z.enum(['native', 'cascade']);
export const pace = z.enum(['relaxed', 'natural']);
export type Pace = z.infer<typeof pace>;
// Pace changes how the partner speaks. Both modes recognize the end of a turn at the demo cadence.
const demoVad = { silence_duration_ms: 410, prefix_padding_ms: 300, threshold: 0.5 } as const;
export const realtimePacing = { relaxed: demoVad, natural: demoVad } as const;
export const speechProvider = z.enum(['openai', 'edge']);
export const voiceName = z.string().regex(/^[a-zA-Z0-9-]{1,80}$/);
export const directoryGroup = z.enum(['日常闲聊', '兴趣同好', '实用演练']);
export const entryPoint = z.enum(['contacts', 'corner', 'profile', 'redial']);
export type DialOptions = { entryPoint?: z.infer<typeof entryPoint>; topicHint?: string };
const short = z.string().trim().min(1).max(120);
export const personaFields = z
  .object({
    name: z.string().trim().min(1).max(80),
    relationship: z.string().trim().min(1).max(120),
    instructions: z.string().trim().min(1).max(5000),
    group: directoryGroup.optional(),
    domains: z.array(short).max(2).optional(),
    identity: z.string().trim().max(120).optional(),
    voiceStyle: z.string().trim().max(120).optional(),
    boundaries: short.optional(),
    mode,
    pace: pace.optional(),
    tts: speechProvider,
    voice: voiceName,
    edgeVoice: voiceName.regex(/^[a-z]{2,3}-[A-Z]{2}-[A-Za-z0-9]+Neural$/),
  })
  .strict();
export type Persona = z.infer<typeof personaFields> & {
  id: string;
  portraitId?: string;
  status?: 'contact' | 'directory';
  relationVersion?: number;
  met?: boolean;
  microStatus?: string;
  statusPool?: readonly string[];
};
export const memoryKind = z.enum(['ongoing', 'stable']);
export const sensitivity = z.enum(['normal', 'respond_only']);
export const memoryDraft = z.object({
  contentZh: z.string().trim().min(1).max(600),
  kind: memoryKind,
  sensitivity,
});
export const memoryChange = z.discriminatedUnion('action', [
  z.object({ action: z.literal('clear'), revision: z.number().int().nonnegative() }),
  memoryDraft.extend({ action: z.literal('add'), revision: z.number().int().nonnegative() }),
  memoryDraft.extend({ action: z.literal('edit'), id: short, revision: z.number().int().nonnegative() }),
  z.object({ action: z.enum(['mute', 'restore']), id: short, revision: z.number().int().nonnegative() }),
]);
export type MemoryChange = z.infer<typeof memoryChange>;
export interface MemoryItem extends z.infer<typeof memoryDraft> {
  id: string;
  topic: string;
  aliases: string[];
  contentEn: string;
  sourceSession: string | null;
  sourceMessage: string | null;
  date: number;
  expires: number | null;
  muted: boolean;
  cooled: boolean;
  manual: boolean;
}
export const relationChange = z
  .object({
    revision: z.number().int().nonnegative(),
    promotionSession: short.optional(),
    clearMemory: z.boolean().optional(),
  })
  .refine((change) => !(change.promotionSession && change.clearMemory));
export type RelationChange = z.infer<typeof relationChange>;
export const candidateMemory = memoryDraft.extend({
  contentEn: short,
  topic: short,
  aliases: z.array(short).max(6),
  sourceMessageId: short,
  relatedIds: z.array(short).max(12),
  expiresOn: z.string().date().nullable(),
});
export type MemoryProposal = {
  candidates: z.infer<typeof candidateMemory>[];
  resolvedIds: string[];
  safeIds: string[];
  status: string;
  revision: number;
};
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
  items?: MemoryItem[];
  generation?: number;
  callMemoryIds?: string[];
  pendingNotes?: string[];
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
        return ['http:', 'https:'].includes(u.protocol) && !u.username && !u.password && !u.search && !u.hash;
      }),
    model: z.string().trim().min(1).max(150),
    apiKey: z.string().max(2048),
  })
  .partial()
  .strict();
export const settingsPatch = z.partialRecord(scope, profilePatch);
export const jobKind = z.enum(['summary', 'review']);
export type JobKind = z.infer<typeof jobKind>;
const shortEnglish = z
  .string()
  .trim()
  .min(1)
  .max(160)
  .refine((s) => /[A-Za-z]/.test(s) && !/[\u3400-\u9fff]/.test(s) && s.split(/[\s—–]+/).length <= 12);
const cue = z.string().trim().min(1).max(14);
export const hintOptions = z.object({
  options: z.tuple([
    z.object({
      type: z.literal('answer'),
      english: shortEnglish.refine((s) => s.includes('___')),
      cueZh: cue,
      slotHintZh: z.string().trim().min(1).max(50),
      matchedSavedExpressionId: z.string().uuid().nullable(),
    }),
    z.object({
      type: z.literal('bounce'),
      english: shortEnglish.refine((s) => !s.includes('___')),
      cueZh: cue,
      slotHintZh: z.null(),
      matchedSavedExpressionId: z.null(),
    }),
  ]),
});
export type Suggestion = { targetText: string; nativeHint: string } & Partial<
  z.infer<typeof hintOptions>['options'][number]
>;
export const summaryOutput = z.object({
  understoodEchoZh: z.string().trim().max(200),
  points: z
    .array(z.string().trim().min(1).max(300))
    .max(5)
    .refine((points) => points.join(' ').trim().split(/\s+/).length <= 60),
});
export const cardsOutput = z.object({
  cards: z
    .array(
      z.object({
        messageId: z.string(),
        category: z.enum(['gap_fill', 'natural_upgrade']),
        originalText: z.string().min(1),
        focusPhrase: z
          .string()
          .trim()
          .min(1)
          .max(80)
          .refine((s) => s.split(/\s+/).length <= 4),
        contextKey: z.enum(contextKeys).optional().catch(undefined),
        transferable: z.boolean().optional().catch(undefined),
        genericContextZh: z.string().trim().min(1).max(16),
        genericContextEn: z.string().trim().min(1).max(180),
        nativeExpression: z.string().trim().min(1).max(500),
        explanation: z
          .string()
          .trim()
          .min(1)
          .refine((s) => [...s].length <= 30),
      }),
    )
    .max(3),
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
  promptVersion?: string;
  entryPoint?: DialOptions['entryPoint'];
  hasTopic?: boolean;
  memoryRevision?: number;
  expressionReceipts?: boolean;
  opening?: 'topic' | 'first_milo' | 'stranger' | 'familiar';
  realtime?: {
    pace: Pace;
    vad: (typeof realtimePacing)[Pace];
    opening: NonNullable<CallSnapshot['opening']>;
  };
}
export interface ReviewData {
  id: string;
  snapshot: CallSnapshot | null;
  messages: { id: string; ordinal?: number; role: string; content: string; status: string }[];
  jobs: {
    kind: JobKind;
    state: 'pending' | 'running' | 'completed' | 'failed';
    error: string | null;
    missing?: 'microStatus';
  }[];
  points: string[];
  understoodEchoZh?: string | null;
  promotion?: { revision: number } | null;
  hits?: UsageHit[];
  cards: ({
    messageId: string;
    nativeExpression: string;
    explanation: string;
    savedId?: string | null;
  } & Partial<z.infer<typeof cardsOutput>['cards'][number]>)[];
}
