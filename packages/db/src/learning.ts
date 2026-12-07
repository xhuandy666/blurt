import type { Client, InStatement } from '@libsql/client';
import { randomUUID } from 'node:crypto';
import type {
  CallSnapshot,
  Persona,
  JobKind,
  ReviewData,
  ContactEdit,
  ContactProfile,
  Suggestion,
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
  // Read the editable notes and their cutoff from one snapshot. Calls completed
  // after the editor was opened are still included when the new notes are saved.
  const cutoff = 'coalesce((SELECT through_row FROM persona_memories WHERE persona=?1),0)';
  async function profile(id: string): Promise<ContactProfile | undefined> {
    const [contact, recent, latest, fallback] = await client.batch(
      [
        `SELECT p.body,m.notes,m.revision,coalesce((SELECT max(rowid) FROM sessions
        WHERE persona=p.id AND ended IS NOT NULL),0) AS through_row FROM personas p
        LEFT JOIN persona_memories m ON m.persona=p.id WHERE p.id=?1 AND p.archived=0`,
        `SELECT s.id,u.points FROM sessions s JOIN summaries u ON u.session=s.id
        WHERE s.persona=?1 AND s.rowid>${cutoff} AND json_array_length(u.points)>0
        ORDER BY s.started DESC,s.rowid DESC LIMIT 3`,
        `SELECT id FROM sessions WHERE persona=?1 AND ended IS NOT NULL AND rowid>${cutoff}
        ORDER BY started DESC,rowid DESC LIMIT 1`,
        `SELECT content FROM messages WHERE session=(SELECT id FROM sessions WHERE persona=?1
        AND ended IS NOT NULL AND rowid>${cutoff} ORDER BY started DESC,rowid DESC LIMIT 1)
        AND role='user' AND status='final' AND length(trim(content))>0
        AND NOT EXISTS(SELECT 1 FROM lifeline_uses h WHERE h.session=messages.session AND h.message=messages.id)
        ORDER BY ordinal DESC LIMIT 3`,
      ].map((sql) => ({ sql, args: [id] })),
      'read',
    );
    const row = contact!.rows[0];
    if (!row) return;
    const notes: string[] = JSON.parse(String(row.notes ?? '[]'));
    for (const r of recent!.rows) notes.push(...JSON.parse(String(r.points)));
    if (latest!.rows.length && !recent!.rows.some((r) => r.id === latest!.rows[0]!.id))
      notes.push(...fallback!.rows.reverse().map((r) => String(r.content).slice(0, 600)));
    return {
      persona: JSON.parse(String(row.body)),
      memory: {
        notes: [...new Set(notes)],
        through: Number(row.through_row),
        revision: Number(row.revision ?? 0),
      },
    };
  }
  async function editProfile(id: string, update: ContactEdit) {
    const tx = await client.transaction('write');
    try {
      const exists = await tx.execute({
        sql: 'SELECT id FROM personas WHERE id=? AND archived=0',
        args: [id],
      });
      if (!exists.rows.length) return 'missing';
      if (update.memory) {
        const { notes, through, revision } = update.memory;
        const current = await tx.execute({
          sql: `SELECT coalesce((SELECT revision FROM persona_memories
          WHERE persona=?1),0) AS revision,coalesce(max(rowid),0) AS latest FROM sessions
          WHERE persona=?1 AND ended IS NOT NULL`,
          args: [id],
        });
        if (Number(current.rows[0]!.revision) !== revision || through > Number(current.rows[0]!.latest))
          return 'conflict';
        const lines = [
          ...new Set(
            notes
              .split(/\r?\n/)
              .map((line) => line.trim())
              .filter(Boolean),
          ),
        ];
        await tx.execute({
          sql: `INSERT INTO persona_memories(persona,notes,through_row,revision) VALUES(?,?,?,?)
          ON CONFLICT(persona) DO UPDATE SET notes=excluded.notes,through_row=excluded.through_row,revision=excluded.revision`,
          args: [id, JSON.stringify(lines), through, revision + 1],
        });
      }
      await tx.execute({
        sql: 'UPDATE personas SET body=json_patch(body,?) WHERE id=?',
        args: [JSON.stringify(update.persona), id],
      });
      await tx.commit();
      return 'saved';
    } finally {
      tx.close();
    }
  }
  return {
    seed: (personas: readonly Persona[]) =>
      client.batch(
        personas.map((p) => ({
          sql: 'INSERT OR IGNORE INTO personas(id,body) VALUES (?,?)',
          args: [p.id, JSON.stringify(p)],
        })),
        'write',
      ),
    personas: async () =>
      (await run('SELECT body FROM personas WHERE archived=0 ORDER BY rowid')).rows.map(
        (r) => JSON.parse(String(r.body)) as Persona,
      ),
    personasWithLastCall: async () =>
      (
        await run(`SELECT p.body,s.started,json_extract(u.points,'$[0]') AS preview
        FROM personas p LEFT JOIN sessions s ON s.id=(SELECT id FROM sessions
          WHERE persona=p.id AND ended IS NOT NULL ORDER BY started DESC,rowid DESC LIMIT 1)
        LEFT JOIN summaries u ON u.session=s.id WHERE p.archived=0 ORDER BY p.rowid`)
      ).rows.map((r) => ({
        ...(JSON.parse(String(r.body)) as Persona),
        lastCall:
          r.started === null
            ? null
            : { started: Number(r.started), preview: r.preview === null ? null : String(r.preview) },
      })),
    persona: async (id: string) => {
      const row = (await run('SELECT body FROM personas WHERE id=? AND archived=0', id)).rows[0];
      return row ? (JSON.parse(String(row.body)) as Persona) : undefined;
    },
    createPersona: (p: Persona) => run('INSERT INTO personas(id,body) VALUES(?,?)', p.id, JSON.stringify(p)),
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
        (
          await run(`SELECT 1 FROM sessions s
      LEFT JOIN call_outcomes o ON o.session=s.id LEFT JOIN snapshots x ON x.session=s.id
      WHERE o.effective=1 OR (o.session IS NULL AND json_extract(x.value,'$.promptVersion') IS NULL
        AND s.ended-s.started >= 3000
        AND EXISTS(SELECT 1 FROM messages m WHERE m.session=s.id AND m.role='assistant' AND m.status='final' AND length(trim(m.content))>0)
        AND EXISTS(SELECT 1 FROM messages m WHERE m.session=s.id AND m.role='user' AND m.status='final' AND length(trim(m.content))>0))
      LIMIT 1`)
        ).rows.length,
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
       json_extract(x.value,'$.persona.name') AS name,json_extract(u.points,'$[0]') AS preview
       FROM sessions s LEFT JOIN snapshots x ON x.session=s.id LEFT JOIN summaries u ON u.session=s.id
       WHERE s.ended IS NOT NULL AND (? IS NULL OR s.persona=?) AND s.rowid<? ORDER BY s.rowid DESC LIMIT 30`,
          persona,
          persona,
          cursor,
        )
      ).rows,
    profile,
    editProfile,
    memory: async (id: string) => (await profile(id))?.memory.notes ?? [],
    queue: (id: string) => client.batch(queueJobs(id), 'write'),
    claim: async (kind: JobKind) => {
      const token = randomUUID();
      const row = (
        await run(
          `UPDATE jobs SET state='running',attempts=attempts+1,error=NULL,token=?
        WHERE rowid=(SELECT rowid FROM jobs WHERE state='pending' AND kind=? ORDER BY rowid LIMIT 1)
        RETURNING session`,
          token,
          kind,
        )
      ).rows[0];
      return row ? { session: String(row.session), kind, token } : undefined;
    },
    finishJob: async (
      job: { session: string; kind: JobKind; token: string },
      result: { points?: string[]; understoodEchoZh?: string; cards?: ReviewData['cards']; error?: string },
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
                genericContextZh: c.genericContextZh,
                genericContextEn: c.genericContextEn,
              }),
              ...owner,
            ],
          });
      }
      writes.push({
        sql: 'UPDATE jobs SET state=?,error=?,token=NULL WHERE session=? AND kind=? AND token=?',
        args: [result.error ? 'failed' : 'completed', result.error ?? null, ...owner],
      });
      await client.batch(writes, 'write');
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
      const [snap, jobs, summary, cards] = await client.batch(
        [
          'SELECT value FROM snapshots WHERE session=?',
          'SELECT kind,state,error FROM jobs WHERE session=?',
          'SELECT points,echo FROM summaries LEFT JOIN call_echoes USING(session) WHERE session=?',
          `SELECT c.message AS messageId,c.expression AS nativeExpression,c.explanation,d.details,m.content AS originalText
           FROM cards c JOIN messages m ON m.session=c.session AND m.id=c.message
           LEFT JOIN card_details d ON d.session=c.session AND d.message=c.message WHERE c.session=?`,
        ].map((sql) => ({ sql, args: [id] })),
        'read',
      );
      return {
        snapshot: snap!.rows[0] ? (JSON.parse(String(snap!.rows[0].value)) as CallSnapshot) : null,
        jobs: jobs!.rows.map((r) => ({
          kind: r.kind,
          state: r.state,
          error: r.error,
        })) as ReviewData['jobs'],
        points: summary!.rows[0] ? (JSON.parse(String(summary!.rows[0].points)) as string[]) : [],
        understoodEchoZh: summary!.rows[0]?.echo == null ? null : String(summary!.rows[0].echo),
        cards: cards!.rows.map((r) => ({
          ...JSON.parse(String(r.details ?? '{}')),
          messageId: String(r.messageId),
          originalText: String(r.originalText),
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
          ' VALUES(?,?,?,?)',
        id,
        msg,
        source,
        text,
      ),
    card: async (id: string, msg: string) =>
      (await run('SELECT expression,audio FROM cards WHERE session=? AND message=?', id, msg)).rows[0],
    saveAudio: (id: string, msg: string, wav: Buffer) =>
      run('UPDATE cards SET audio=? WHERE session=? AND message=? AND audio IS NULL', wav, id, msg),
  };
}
