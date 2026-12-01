import type { Store } from '@voicemate/db';
import {
  cardsOutput,
  summaryOutput,
  translationOutput,
  suggestions,
  type SpeechSnapshot,
  type JobKind,
} from '@voicemate/shared';
import { structured, synthesize, wav } from '@voicemate/voice-engine';
import type { SettingsStore } from './settings.ts';

export function learningService(db: Store, settings: SettingsStore) {
  const inflight = new Map<string, Promise<unknown>>();
  function once<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const old = inflight.get(key);
    if (old) return old as Promise<T>;
    const promise = fn().finally(() => inflight.delete(key));
    inflight.set(key, promise);
    return promise;
  }
  const controller = new AbortController();
  const running = new Map<JobKind, Promise<void>>(),
    requested = new Set<JobKind>();
  async function work(kind: JobKind) {
    while (!controller.signal.aborted) {
      const job = await db.claim(kind);
      if (!job) return;
      try {
        const row = await db.read(job.session);
        if (!row) throw Error('missing session');
        const msgs = row.messages.filter((m) => m.status === 'final' && m.content.trim());
        const user = msgs.filter((m) => m.role === 'user');
        const model = (await settings.get()).review;
        if (kind === 'summary') {
          const points = user.length
            ? summaryOutput.parse(
                await structured(
                  model,
                  'Extract 3–5 short factual notes from what the USER actually said. Fewer or zero if little was shared. Do not infer facts. Format {"points":["..."]}.',
                  user.map((m) => m.content),
                  controller.signal,
                ),
              ).points
            : [];
          if (!controller.signal.aborted) await db.finishJob(job, { points });
        } else {
          const pairs = user.map((m) => {
            const index = msgs.indexOf(m);
            return {
              messageId: m.id,
              original: m.content,
              previous: index > 0 && msgs[index - 1].role === 'assistant' ? msgs[index - 1].content : '',
            };
          });
          const cards: ReturnType<typeof cardsOutput.parse>['cards'] = [];
          for (let i = 0; i < pairs.length; i += 14) {
            const batch = pairs.slice(i, i + 14);
            const output = cardsOutput.parse(
              await structured(
                model,
                'Return {"cards":[{"messageId":"...","nativeExpression":"...","explanation":"..."}]}. Pick only awkward, unclear or mixed Chinese/English USER speech. Skip natural sentences, including casual grammar. Preserve intent. Give a natural spoken English replacement and one Chinese tip of at most 30 characters. Use only the supplied message IDs.',
                batch,
                controller.signal,
              ),
            );
            for (const card of output.cards) {
              if (
                !batch.some((m) => m.messageId === card.messageId) ||
                cards.some((c) => c.messageId === card.messageId)
              )
                throw Error('invalid message reference');
              cards.push(card);
            }
          }
          if (!controller.signal.aborted) await db.finishJob(job, { cards });
        }
      } catch {
        if (!controller.signal.aborted)
          await db.finishJob(job, { error: '生成失败，请检查复盘模型配置后重试。' });
      }
    }
  }
  function schedule(kind: JobKind) {
    requested.add(kind);
    if (running.has(kind) || controller.signal.aborted) return;
    const task = (async () => {
      do {
        requested.delete(kind);
        await work(kind);
      } while (requested.has(kind) && !controller.signal.aborted);
    })()
      .catch(() => {
        console.warn('复盘任务存储暂不可用。');
      })
      .finally(() => {
        running.delete(kind);
        if (requested.has(kind) && !controller.signal.aborted) schedule(kind);
      });
    running.set(kind, task);
  }
  function wake() {
    schedule('summary');
    schedule('review');
  }
  return {
    wake,
    async close() {
      controller.abort();
      await Promise.all(running.values());
    },
    async hints(persona: string, turns: unknown, signal: AbortSignal) {
      return suggestions.parse(
        await structured(
          (await settings.get()).review,
          'Help the learner speak next. Return {"suggestions":[{"targetText":"short spoken English","nativeHint":"short Chinese gloss"}]}. Exactly two different choices, one direct answer and one question or topic change. Match the conversation and relationship.',
          { persona, turns },
          signal,
        ),
      ).suggestions;
    },
    async translation(session: string, msg: string, source: string) {
      return once(JSON.stringify(['translation', session, msg, source]), async () => {
        const cached = await db.getTranslation(session, msg, source);
        if (cached) return cached;
        const result = translationOutput.parse(
          await structured(
            (await settings.get()).review,
            'Translate the entire utterance. Mainly English or English mixed with Chinese → Chinese. Mainly Chinese → English. Preserve meaning, tone and speaker. Return {"translation":"..."} only.',
            source,
            controller.signal,
          ),
        );
        await db.saveTranslation(session, msg, source, result.translation);
        return result.translation;
      });
    },
    async audio(session: string, msg: string, snapshot: SpeechSnapshot) {
      return once(JSON.stringify(['audio', session, msg]), async () => {
        const card = await db.card(session, msg);
        if (!card) return undefined;
        if (card.audio) return Buffer.from(card.audio as ArrayBuffer);
        const pcm = await synthesize(
          (await settings.get()).tts,
          snapshot,
          String(card.expression),
          controller.signal,
        );
        const bytes = wav(pcm);
        await db.saveAudio(session, msg, bytes);
        return bytes;
      });
    },
  };
}
export type LearningService = ReturnType<typeof learningService>;
