import type { Client, InStatement } from '@libsql/client';
import { effectiveCalls } from './deletion.ts';
import { partnerStore, applyProposal } from './partners.ts';
import { randomUUID } from 'node:crypto';
import type {
  CallSnapshot,
  Persona,
  JobKind,
  ReviewData,
  MemoryProposal,
  Suggestion,
  UsageHit,
} from '@voicemate/shared';

export const learningTables = `
CREATE TABLE IF NOT EXISTS personas(id TEXT PRIMARY KEY, body TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS persona_memories(persona TEXT PRIMARY KEY REFERENCES personas(id),
 notes TEXT NOT NULL, through_row INTEGER NOT NULL, revision INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS service_settings(scope TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS snapshots(session TEXT PRIMARY KEY REFERENCES sessions(id), value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS jobs(session TEXT NOT NULL REFERENCES sessions(id), kind TEXT NOT NULL,
 state TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0, token TEXT, error TEXT,
 PRIMARY KEY(session,kind));
CREATE TABLE IF NOT EXISTS micro_retries(session TEXT PRIMARY KEY REFERENCES sessions(id) ON DELETE CASCADE, generation INTEGER NOT NULL);
CREATE INDEX IF NOT EXISTS jobs_pending ON jobs(state,kind);
CREATE TABLE IF NOT EXISTS summaries(session TEXT PRIMARY KEY REFERENCES sessions(id), points TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS cards(session TEXT NOT NULL, message TEXT NOT NULL, expression TEXT NOT NULL,
 explanation TEXT NOT NULL, audio BLOB, PRIMARY KEY(session,message),
 FOREIGN KEY(session,message) REFERENCES messages(session,id));
CREATE TABLE IF NOT EXISTS translations(session TEXT NOT NULL,message TEXT NOT NULL,source TEXT NOT NULL,
 translation TEXT NOT NULL, PRIMARY KEY(session,message,source),FOREIGN KEY(session,message) REFERENCES messages(session,id));
CREATE TABLE IF NOT EXISTS peek_translations(session TEXT NOT NULL,message TEXT NOT NULL,source TEXT NOT NULL,
 translation TEXT NOT NULL, PRIMARY KEY(session,message,source),FOREIGN KEY(session,message) REFERENCES messages(session,id));
CREATE TABLE IF NOT EXISTS lifeline_uses(session TEXT NOT NULL,message TEXT NOT NULL,PRIMARY KEY(session,message),
 FOREIGN KEY(session,message) REFERENCES messages(session,id));
CREATE TABLE IF NOT EXISTS hint_displays(session TEXT NOT NULL REFERENCES sessions(id),request TEXT NOT NULL,
 turn TEXT NOT NULL,options TEXT NOT NULL,message TEXT,PRIMARY KEY(session,request));
CREATE TABLE IF NOT EXISTS call_outcomes(session TEXT PRIMARY KEY REFERENCES sessions(id),effective INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS call_echoes(session TEXT PRIMARY KEY REFERENCES sessions(id),echo TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS card_details(session TEXT NOT NULL,message TEXT NOT NULL,details TEXT NOT NULL,
 PRIMARY KEY(session,message),FOREIGN KEY(session,message) REFERENCES cards(session,message));
CREATE INDEX IF NOT EXISTS persona_history ON sessions(persona,started DESC);
UPDATE jobs SET state='pending',token=NULL WHERE state='running';
`;
export function queueJobs(id: string): InStatement[] {
  return ['summary', 'review'].map((kind) => ({
    sql: `INSERT OR IGNORE INTO jobs(session,kind)
    SELECT id,? FROM sessions WHERE id=? AND ended IS NOT NULL`,
    args: [kind, id],
  }));
}
export function learningStore(client: Client) {
  const run = (sql: string, ...args: (string | number | null | Buffer)[]) => client.execute({ sql, args });
  return {
    ...partnerStore(client),
    patchPersona: async (id: string, patch: object) => {
      const row = (
        await run(
          'UPDATE personas SET body=json_patch(body,?) WHERE id=? AND archived=0 RETURNING body',
          JSON.stringify(patch),
          id,
        )
      ).rows[0];
      return row && (JSON.parse(String(row.body)) as Persona);
    },
    archivePersona: async (id: string) =>
      (await run('UPDATE personas SET archived=1 WHERE id=? AND archived=0', id)).rowsAffected,
    settings: async () =>
      Object.fromEntries(
        (await run('SELECT scope,value FROM service_settings')).rows.map((r) => [
          String(r.scope),
          JSON.parse(String(r.value)),
        ]),
      ),
    setSettings: (entries: Record<string, object>) =>
      client.batch(
        Object.entries(entries).map(([scope, value]) => ({
          sql: 'INSERT OR REPLACE INTO service_settings(scope,value) VALUES(?,?)',
          args: [scope, JSON.stringify(value)],
        })),
        'write',
      ),
    hasEffectiveCall: async () =>
      Boolean(
        (await run('SELECT 1 FROM call_sequence WHERE experienced=1 OR EXISTS(' + effectiveCalls + ')')).rows
          .length,
      ),
    showHints: (session: string, request: string, turn: string, options: Suggestion[]) =>
      run(
        'INSERT OR IGNORE INTO hint_displays(session,request,turn,options) VALUES(?,?,?,?)',
        session,
        request,
        turn,
        JSON.stringify(options),
      ),
    attachHints: (session: string, request: string, message: string) =>
      client.batch(
        [
          {
            sql: 'UPDATE hint_displays SET message=? WHERE session=? AND request=? AND message IS NULL',
            args: [message, session, request],
          },
          {
            sql: 'INSERT OR IGNORE INTO lifeline_uses SELECT session,message FROM hint_displays WHERE session=? AND request=? AND message=?',
            args: [session, request, message],
          },
        ],
        'write',
      ),
    shownHints: async (id: string) => {
      const groups = new Map<string, Suggestion[]>();
      for (const row of (
        await run('SELECT message,options FROM hint_displays WHERE session=? AND message IS NOT NULL', id)
      ).rows) {
        const key = String(row.message);
        groups.set(key, [...(groups.get(key) ?? []), ...(JSON.parse(String(row.options)) as Suggestion[])]);
      }
      return groups;
    },
    history: async (persona: string | null, cursor: number) =>
      (
        await run(
          `SELECT s.id,s.persona,s.started,s.ended,s.voice,s.model,s.rowid AS cursor,
       json_extract(x.value,'$.persona.name') AS name,json_extract(x.value,'$.persona.portraitId') AS portraitId,
       json_extract(u.points,'$[0]') AS preview
       FROM sessions s LEFT JOIN snapshots x ON x.session=s.id LEFT JOIN summaries u ON u.session=s.id
       WHERE s.ended IS NOT NULL AND (? IS NULL OR s.persona=?) AND s.rowid<? ORDER BY s.rowid DESC LIMIT 30`,
          persona,
          persona,
          cursor,
        )
      ).rows,
    queue: (id: string) => client.batch(queueJobs(id), 'write'),
    claim: async (kind: JobKind) => {
      const token = randomUUID();
      const row = (
        await run(
          `UPDATE jobs SET state='running',attempts=attempts+1,error=NULL,token=?
        WHERE rowid=(SELECT rowid FROM jobs WHERE state='pending' AND kind=? ORDER BY rowid LIMIT 1)
        RETURNING session,(SELECT generation FROM micro_retries WHERE session=jobs.session AND jobs.kind='summary') AS micro_generation`,
          token,
          kind,
        )
      ).rows[0];
      return row
        ? {
            session: String(row.session),
            kind,
            token,
            microGeneration: row.micro_generation == null ? undefined : Number(row.micro_generation),
          }
        : undefined;
    },
    finishJob: async (
      job: { session: string; kind: JobKind; token: string },
      result: {
        proposal?: MemoryProposal;
        hits?: UsageHit[];
        points?: string[];
        understoodEchoZh?: string;
        cards?: ReviewData['cards'];
        error?: string;
      },
    ) => {
      const guard = "EXISTS (SELECT 1 FROM jobs WHERE session=? AND kind=? AND token=? AND state='running')";
      const owner = [job.session, job.kind, job.token];
      const writes: InStatement[] = [];
      if (result.points)
        writes.push({
          sql: 'INSERT OR REPLACE INTO summaries(session,points) SELECT ?,? WHERE ' + guard,
          args: [job.session, JSON.stringify(result.points), ...owner],
        });
      if (result.understoodEchoZh !== undefined)
        writes.push({
          sql: 'INSERT OR REPLACE INTO call_echoes SELECT ?,? WHERE ' + guard,
          args: [job.session, result.understoodEchoZh, ...owner],
        });
      for (const hit of result.hits ?? []) {
        writes.push({
          sql:
            `INSERT OR IGNORE INTO expression_hits(session,message,expression,mode)
          SELECT x.session,m.id,x.expression,? FROM call_expressions x JOIN messages m ON m.session=x.session
          WHERE x.session=? AND x.expression=? AND m.id=? AND m.role='user' AND m.status='final' AND ` +
            guard,
          args: [hit.mode, job.session, hit.expressionId, hit.messageId, ...owner],
        });
      }
      for (const c of result.cards ?? []) {
        writes.push({
          sql:
            'INSERT OR IGNORE INTO cards(session,message,expression,explanation) SELECT ?,?,?,? WHERE ' +
            guard,
          args: [job.session, c.messageId, c.nativeExpression, c.explanation, ...owner],
        });
        if (c.category)
          writes.push({
            sql: 'INSERT OR REPLACE INTO card_details SELECT ?,?,? WHERE ' + guard,
            args: [
              job.session,
              c.messageId,
              JSON.stringify({
                category: c.category,
                focusPhrase: c.focusPhrase,
                contextKey: c.contextKey,
                transferable: c.transferable,
                genericContextZh: c.genericContextZh,
                genericContextEn: c.genericContextEn,
              }),
              ...owner,
            ],
          });
      }
      const tx = await client.transaction('write');
      try {
        let error = result.error;
        if (result.proposal) {
          const needsStatus = await applyProposal(tx, job, result.proposal);
          if (needsStatus) {
            writes.push({
              sql: 'INSERT OR REPLACE INTO micro_retries SELECT ?,? WHERE ' + guard,
              args: [job.session, result.proposal.revision, ...owner],
            });
            error = '伙伴近况暂时未更新。';
          } else {
            writes.push({
              sql: 'DELETE FROM micro_retries WHERE session=? AND ' + guard,
              args: [job.session, ...owner],
            });
          }
        }
        writes.push({
          sql: 'UPDATE jobs SET state=?,error=?,token=NULL WHERE session=? AND kind=? AND token=?',
          args: [error ? 'failed' : 'completed', error ?? null, ...owner],
        });
        await tx.batch(writes);
        await tx.commit();
      } finally {
        tx.close();
      }
    },
    retry: async (id: string, kind: JobKind) =>
      (
        await run(
          "UPDATE jobs SET state='pending',error=NULL WHERE session=? AND kind=? AND state='failed'",
          id,
          kind,
        )
      ).rowsAffected,
    reviewParts: async (id: string) => {
      const [snap, jobs, summary, cards, hits] = await client.batch(
        [
          'SELECT value FROM snapshots WHERE session=?',
          "SELECT kind,state,error,kind='summary' AND EXISTS(SELECT 1 FROM micro_retries m WHERE m.session=jobs.session) AS partial FROM jobs WHERE session=?",
          'SELECT points,echo FROM summaries LEFT JOIN call_echoes USING(session) WHERE session=?',
          `SELECT c.message AS messageId,c.expression AS nativeExpression,c.explanation,d.details,m.content AS originalText,l.expression AS savedId
           FROM cards c JOIN messages m ON m.session=c.session AND m.id=c.message
           LEFT JOIN card_details d ON d.session=c.session AND d.message=c.message
           LEFT JOIN expression_sources l ON l.session=c.session AND l.message=c.message WHERE c.session=?`,
          `SELECT h.expression AS expressionId,x.phrase,h.message AS messageId,h.mode FROM expression_hits h
          JOIN call_expressions x ON x.session=h.session AND x.expression=h.expression JOIN messages m ON m.session=h.session AND m.id=h.message
          WHERE h.session=? ORDER BY m.ordinal,h.expression`,
        ].map((sql) => ({ sql, args: [id] })),
        'read',
      );
      return {
        snapshot: snap!.rows[0] ? (JSON.parse(String(snap!.rows[0].value)) as CallSnapshot) : null,
        jobs: jobs!.rows.map((r) => ({
          kind: r.kind,
          state: r.state,
          error: r.error,
          ...(r.partial ? { missing: 'microStatus' } : {}),
        })) as ReviewData['jobs'],
        points: summary!.rows[0] ? (JSON.parse(String(summary!.rows[0].points)) as string[]) : [],
        understoodEchoZh: summary!.rows[0]?.echo == null ? null : String(summary!.rows[0].echo),
        hits: hits.rows.map((r) => ({
          expressionId: String(r.expressionId),
          phrase: String(r.phrase),
          messageId: String(r.messageId),
          mode: r.mode as UsageHit['mode'],
        })),
        cards: cards!.rows.map((r) => ({
          ...JSON.parse(String(r.details ?? '{}')),
          messageId: String(r.messageId),
          originalText: String(r.originalText),
          savedId: r.savedId == null ? null : String(r.savedId),
          nativeExpression: String(r.nativeExpression),
          explanation: String(r.explanation),
        })),
      };
    },
    getTranslation: async (id: string, msg: string, source: string, target = 'auto') =>
      (
        await run(
          'SELECT translation FROM ' +
            (target === 'zh' ? 'peek_translations' : 'translations') +
            ' WHERE session=? AND message=? AND source=?',
          id,
          msg,
          source,
        )
      ).rows[0]?.translation as string | undefined,
    saveTranslation: (id: string, msg: string, source: string, text: string, target = 'auto') =>
      run(
        'INSERT OR IGNORE INTO ' +
          (target === 'zh' ? 'peek_translations' : 'translations') +
          " SELECT ?,?,?,? WHERE EXISTS(SELECT 1 FROM messages WHERE session=? AND id=? AND status='final' AND content=?)",
        id,
        msg,
        source,
        text,
        id,
        msg,
        source,
      ),
    card: async (id: string, msg: string) =>
      (await run('SELECT expression,audio FROM cards WHERE session=? AND message=?', id, msg)).rows[0],
    saveAudio: (id: string, msg: string, wav: Buffer) =>
      run('UPDATE cards SET audio=? WHERE session=? AND message=? AND audio IS NULL', wav, id, msg),
  };
}
