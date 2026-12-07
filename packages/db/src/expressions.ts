import { createHash, randomUUID } from 'node:crypto';
import type { Client } from '@libsql/client';
import {
  phraseKey,
  phraseSpan,
  validPhrase,
  type BookStats,
  type ContextKey,
  type ExpressionRef,
  type ExpressionSource,
  type SavedExpression,
  type ExpressionStatus,
} from '@voicemate/shared';

export const expressionTables = `
CREATE TABLE IF NOT EXISTS expressions(id TEXT PRIMARY KEY, phrase TEXT NOT NULL, normalized TEXT NOT NULL UNIQUE,
 zh TEXT NOT NULL,en TEXT NOT NULL,portable INTEGER NOT NULL,status TEXT NOT NULL DEFAULT 'active',saved INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS expression_sources(session TEXT NOT NULL,message TEXT NOT NULL,expression TEXT NOT NULL REFERENCES expressions(id) ON DELETE CASCADE,
 PRIMARY KEY(session,message), FOREIGN KEY(session,message) REFERENCES cards(session,message) ON DELETE CASCADE);
CREATE INDEX IF NOT EXISTS expression_source_index ON expression_sources(expression);
CREATE TABLE IF NOT EXISTS expression_preferences(singleton INTEGER PRIMARY KEY CHECK(singleton=1),unlocked INTEGER NOT NULL DEFAULT 0, opt_in INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO expression_preferences(singleton) VALUES(1);
CREATE TABLE IF NOT EXISTS counted_phrases(digest TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS call_expressions(session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE, expression TEXT NOT NULL,phrase TEXT NOT NULL,situation TEXT NOT NULL,PRIMARY KEY(session,expression));
CREATE TABLE IF NOT EXISTS expression_hits(session TEXT NOT NULL,message TEXT NOT NULL, expression TEXT NOT NULL,mode TEXT NOT NULL,
 PRIMARY KEY(session,message,expression), FOREIGN KEY(session,message) REFERENCES messages(session,id) ON DELETE CASCADE,
 FOREIGN KEY(session,expression) REFERENCES call_expressions(session,expression) ON DELETE CASCADE);
CREATE TABLE IF NOT EXISTS hint_offers(session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,request TEXT NOT NULL,options TEXT NOT NULL,message TEXT,
 PRIMARY KEY(session,request));
`;

// Only reviewed scenarios may enter partner prompts. Outside the fixed idiom list,
// require both a neutral vocabulary and the review model's transferability decision.
const scenarios: Record<ContextKey, readonly [string, string, readonly string[]]> = {
  persistence: [
    '中途想放弃',
    'considering whether to stop trying',
    ['give up', 'keep going', 'stick with it', 'hang in there'],
  ],
  plans: [
    '商量下一步',
    'deciding what to try next',
    ['figure out', 'work out', 'try out', 'give it a try', 'go for it'],
  ],
  preparation: [
    '准备出门',
    'getting ready to go somewhere',
    ['pack up', 'head out', 'set off', 'on the way'],
  ],
  progress: [
    '聊到进度',
    'talking about progress',
    ['catch up', 'keep up', 'fall behind', 'work on', 'wrap up'],
  ],
  time: ['腾出时间', 'finding time for something', ['make time', 'put off', 'run out of', 'take a break']],
  interests: [
    '说起喜欢的事',
    'sharing what interests you',
    ['get into', 'be into', 'look forward to', 'hang out'],
  ],
  understanding: [
    '回想与理解',
    'recalling or understanding something',
    ['bring up', 'think back', 'make sense', 'find out', 'turn out'],
  ],
  choices: [
    '考虑不同选择',
    'weighing alternatives',
    ['pick out', 'go with', 'change my mind', 'on the fence'],
  ],
  feelings: [
    '聊到感受',
    'describing how something feels',
    ['feel like', 'calm down', 'cheer up', 'relieved', 'overwhelmed'],
  ],
  arrangements: [
    '协调日常安排',
    'arranging everyday plans',
    ['show up', 'meet up', 'check in', 'get together', 'reschedule'],
  ],
  agreement: ['说说自己的看法', 'giving an opinion or agreeing', []],
  conversation: ['顺着话题接话', 'responding in an everyday conversation', []],
  routine: ['聊到日常活动', 'describing a routine activity', []],
  everyday: ['日常聊天中表达这个意思', 'expressing this idea in conversation', []],
};
const neutralWords = new Set(
  'a an the to for with of off on up down in out back over into through at by from as and or but if than too so very more less most quite just still really almost already hardly much bit little big it this that these those me my your myself yourself ourselves each other something anything nothing all any every some time now again before after never always sometimes often enough once twice first next last same way point sense idea try keep start stop go get give take make come look run turn pick put think feel find leave bring hold catch let do have be say tell see want need like would could should can help ready easy hard better best sure used worth glad happy afraid tired surprised ahead around along together apart right away else kind rather prefer agree guess mind wonder happen works wait yet'.split(
    ' ',
  ),
);
function reviewed(phrase: string) {
  for (const [contextZh, contextEn, phrases] of Object.values(scenarios)) {
    for (const canonical of phrases) {
      const span = phraseSpan(phrase, canonical);
      if (span?.start === 0 && span.end === phrase.length) return { phrase: canonical, contextZh, contextEn };
    }
  }
}
export function expressionStore(db: Client) {
  async function bookStats(): Promise<BookStats & { optedIn: boolean }> {
    const r = (
      await db.execute(
        'SELECT (SELECT count(*) FROM expressions) AS n, unlocked,opt_in FROM expression_preferences WHERE singleton=1',
      )
    ).rows[0];
    return { count: Number(r.n), unlocked: !!r.unlocked, optedIn: !!r.opt_in };
  }
  return {
    bookStats,
    optIntoExpressions: (value: boolean) =>
      db.execute({
        sql: 'UPDATE expression_preferences SET opt_in=? WHERE singleton=1',
        args: [Number(value)],
      }),
    expressionBook: async () => {
      const [items, sources, prefs] = await db.batch(
        [
          'SELECT * FROM expressions ORDER BY saved DESC,rowid DESC',
          `SELECT l.*,m.content,c.expression AS sentence,coalesce(json_extract(x.value,'$.persona.name'),s.persona) AS partner FROM expression_sources l
        JOIN messages m ON m.session=l.session AND m.id=l.message JOIN sessions s ON s.id=l.session
        JOIN cards c ON c.session=l.session AND c.message=l.message LEFT JOIN snapshots x ON x.session=l.session ORDER BY s.started DESC,l.rowid DESC`,
          'SELECT unlocked,opt_in FROM expression_preferences WHERE singleton=1',
        ],
        'read',
      );
      const grouped = new Map<string, ExpressionSource[]>();
      for (const r of sources.rows) {
        const id = String(r.expression),
          group = grouped.get(id) ?? [];
        group.push({
          sessionId: String(r.session),
          messageId: String(r.message),
          original: String(r.content),
          sentence: String(r.sentence),
          partner: String(r.partner),
        });
        grouped.set(id, group);
      }
      const entries: SavedExpression[] = items.rows.map((r) => ({
        id: String(r.id),
        phrase: String(r.phrase),
        status: r.status as ExpressionStatus,
        contextZh: String(r.zh),
        contextEn: String(r.en),
        sources: grouped.get(String(r.id)) ?? [],
      }));
      return {
        count: entries.length,
        unlocked: !!prefs.rows[0].unlocked,
        optedIn: !!prefs.rows[0].opt_in,
        items: entries,
      };
    },
    saveExpression: async (session: string, message: string, selection?: string) => {
      const tx = await db.transaction('write');
      try {
        const source = (
          await tx.execute({
            sql: `SELECT c.expression,d.details,l.expression AS savedId FROM cards c
          JOIN messages m ON m.session=c.session AND m.id=c.message JOIN sessions s ON s.id=c.session
          LEFT JOIN card_details d ON d.session=c.session AND d.message=c.message
          LEFT JOIN expression_sources l ON l.session=c.session AND l.message=c.message
          WHERE c.session=? AND c.message=? AND s.ended IS NOT NULL AND m.role='user' AND m.status='final' AND length(trim(m.content))>0`,
            args: [session, message],
          })
        ).rows[0];
        if (!source) return;
        if (source.savedId) return String(source.savedId);
        const details = JSON.parse(String(source.details ?? '{}'));
        const focus = String(details.focusPhrase ?? '').trim();
        const phrase = phraseSpan(String(source.expression), focus) ? focus : (selection ?? '').trim();
        if (!validPhrase(phrase) || !phraseSpan(String(source.expression), phrase)) return;
        const verified = reviewed(phrase);
        const display = verified?.phrase ?? phrase;
        const key = phraseKey(display);
        const contextKey: ContextKey | undefined = Object.hasOwn(scenarios, details.contextKey)
          ? details.contextKey
          : undefined;
        const situation = contextKey ? scenarios[contextKey] : undefined;
        const portable =
          !!verified ||
          (!!situation &&
            details.transferable === true &&
            display === key &&
            key.split(' ').every((word) => neutralWords.has(word)));
        const zh = situation?.[0] ?? verified?.contextZh ?? scenarios.everyday[0];
        const en = situation?.[1] ?? verified?.contextEn ?? scenarios.everyday[1];
        await tx.execute({
          sql: `INSERT INTO expressions(id,normalized,phrase,zh,en,portable,saved) VALUES(?,?,?,?,?,?,?)
          ON CONFLICT(normalized) DO NOTHING`,
          args: [randomUUID(), key, display, zh, en, Number(portable), Date.now()],
        });
        const id = String(
          (await tx.execute({ sql: 'SELECT id FROM expressions WHERE normalized=?', args: [key] })).rows[0]
            .id,
        );
        await tx.batch([
          { sql: 'INSERT INTO expression_sources VALUES(?,?,?)', args: [session, message, id] },
          {
            sql: 'INSERT OR IGNORE INTO counted_phrases SELECT ? WHERE (SELECT unlocked FROM expression_preferences)=0',
            args: [createHash('sha256').update(key).digest('hex')],
          },
          'UPDATE expression_preferences SET unlocked=1 WHERE unlocked=0 AND (SELECT count(*) FROM counted_phrases)>=3',
          'DELETE FROM counted_phrases WHERE (SELECT unlocked FROM expression_preferences)=1',
        ]);
        await tx.commit();
        return id;
      } finally {
        tx.close();
      }
    },
    setExpressionStatus: (id: string, status: ExpressionStatus) =>
      db.execute({ sql: 'UPDATE expressions SET status=? WHERE id=?', args: [status, id] }),
    removeExpression: (id: string) =>
      db.batch(
        [
          { sql: 'DELETE FROM expression_sources WHERE expression=?', args: [id] },
          { sql: 'DELETE FROM expressions WHERE id=?', args: [id] },
        ],
        'write',
      ),
    tracksHintReceipts: async (session: string) =>
      !!(
        await db.execute({
          sql: "SELECT json_extract(value,'$.expressionReceipts') AS supported FROM snapshots WHERE session=?",
          args: [session],
        })
      ).rows[0]?.supported,
    expressionSnapshot: async (session: string): Promise<(ExpressionRef & { situation: string })[]> =>
      (
        await db.execute({
          sql: 'SELECT expression,phrase,situation FROM call_expressions WHERE session=?',
          args: [session],
        })
      ).rows.map((r) => ({
        id: String(r.expression),
        phrase: String(r.phrase),
        situation: String(r.situation),
      })),
    expressionSuggestions: async (session: string, forOpening: boolean) => {
      const rows = (
        await db.execute({
          sql: `SELECT e.id,e.phrase,e.zh,e.en FROM expressions e JOIN call_expressions x ON x.expression=e.id
        JOIN sessions s ON s.id=x.session
        WHERE x.session=? AND e.portable=1 AND e.status='active' AND (?=0 OR (SELECT opt_in FROM expression_preferences)=1)
        AND NOT EXISTS(SELECT 1 FROM memory_items i WHERE i.persona=s.persona AND i.muted=1 AND (
          instr(lower(i.en),e.normalized)>0 OR instr(lower(i.topic),e.normalized)>0
          OR EXISTS(SELECT 1 FROM json_each(i.aliases) a WHERE lower(trim(a.value))=e.normalized)
          OR EXISTS(SELECT 1 FROM expression_sources l WHERE l.expression=e.id AND l.session=i.source AND (i.message IS NULL OR i.message=l.message))))
        ORDER BY e.saved DESC,e.rowid DESC LIMIT ?`,
          args: [session, Number(forOpening), forOpening ? 2 : 15],
        })
      ).rows;
      return rows.map((r) => ({
        id: String(r.id),
        phrase: String(r.phrase),
        contextEn: String(r.en),
        contextZh: String(r.zh),
      }));
    },
    offerHints: (session: string, request: string, options: unknown, message?: string) =>
      db.execute({
        sql: 'INSERT OR IGNORE INTO hint_offers VALUES(?,?,?,?)',
        args: [session, request, JSON.stringify(options), message ?? null],
      }),
    linkOffer: (session: string, request: string, message: string) =>
      db.execute({
        sql: 'UPDATE hint_offers SET message=? WHERE session=? AND request=? AND message IS NULL',
        args: [message, session, request],
      }),
    unconfirmedHints: async (session: string) => {
      const rows = (
        await db.execute({
          sql: `SELECT o.message,o.options FROM hint_offers o LEFT JOIN hint_displays d ON d.session=o.session AND d.request=o.request
        WHERE o.session=? AND o.message IS NOT NULL AND d.request IS NULL`,
          args: [session],
        })
      ).rows;
      const result = new Map<string, string[]>();
      for (const row of rows) {
        const id = String(row.message);
        result.set(id, [
          ...(result.get(id) ?? []),
          ...JSON.parse(String(row.options)).map((h: { targetText: string }) => h.targetText),
        ]);
      }
      return result;
    },
  };
}
