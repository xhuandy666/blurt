import { learningStore, learningTables, queueJobs } from './learning.ts';
import type { CallSnapshot } from '@voicemate/shared';
import { createClient } from '@libsql/client';
import { drizzle } from 'drizzle-orm/libsql';
import { integer, sqliteTable, text, primaryKey } from 'drizzle-orm/sqlite-core';
import { asc, eq } from 'drizzle-orm';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { pathToFileURL } from 'node:url';

const sessions = sqliteTable('sessions', {
  id: text().primaryKey(),
  persona: text().notNull(),
  model: text().notNull(),
  voice: text().notNull(),
  started: integer().notNull(),
  ended: integer(),
  reason: text(),
});
const messages = sqliteTable(
  'messages',
  {
    session: text()
      .notNull()
      .references(() => sessions.id),
    id: text().notNull(),
    ordinal: integer().notNull(),
    role: text().notNull(),
    content: text().notNull(),
    status: text().notNull(),
  },
  (t) => [primaryKey({ columns: [t.session, t.id] })],
);

export async function openStore(path: string) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const client = createClient({ url: pathToFileURL(path).href });
  await client.executeMultiple(`
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, persona TEXT NOT NULL, model TEXT NOT NULL,
      voice TEXT NOT NULL, started INTEGER NOT NULL, ended INTEGER, reason TEXT);
    CREATE TABLE IF NOT EXISTS messages (session TEXT NOT NULL REFERENCES sessions(id), id TEXT NOT NULL,
      ordinal INTEGER NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, status TEXT NOT NULL,
      PRIMARY KEY(session,id), UNIQUE(session,ordinal));
    ${learningTables}
    INSERT OR IGNORE INTO jobs(session,kind) SELECT id,'summary' FROM sessions WHERE ended IS NULL;
    INSERT OR IGNORE INTO jobs(session,kind) SELECT id,'review' FROM sessions WHERE ended IS NULL;
    UPDATE sessions SET ended=unixepoch()*1000, reason='server_restart' WHERE ended IS NULL;
  `);
  const db = drizzle(client);
  return {
    ...learningStore(client),
    start: (id: string, persona: string, model: string, voice: string, snapshot?: CallSnapshot) =>
      client.batch(
        [
          {
            sql: 'INSERT INTO sessions(id,persona,model,voice,started) VALUES(?,?,?,?,?)',
            args: [id, persona, model, voice, Date.now()],
          },
          ...(snapshot
            ? [{ sql: 'INSERT INTO snapshots VALUES(?,?)', args: [id, JSON.stringify(snapshot)] }]
            : []),
        ],
        'write',
      ),
    save: (row: typeof messages.$inferInsert) =>
      db
        .insert(messages)
        .values(row)
        .onConflictDoUpdate({
          target: [messages.session, messages.id],
          set: { content: row.content, status: row.status },
        })
        .run(),
    end: (id: string, reason: string, effectiveCandidate?: boolean) =>
      client.batch(
        [
          {
            sql: 'UPDATE sessions SET ended=?,reason=? WHERE id=? AND ended IS NULL',
            args: [Date.now(), reason, id],
          },
          ...(effectiveCandidate === undefined
            ? []
            : [
                {
                  sql: `INSERT OR IGNORE INTO call_outcomes SELECT ?,? AND EXISTS(SELECT 1 FROM messages
              WHERE session=? AND role='user' AND status='final' AND length(trim(content))>0)`,
                  args: [id, Number(effectiveCandidate), id],
                },
              ]),
          ...queueJobs(id),
        ],
        'write',
      ),
    read: async (id: string) => {
      const session = await db.select().from(sessions).where(eq(sessions.id, id)).get();
      return (
        session && {
          ...session,
          messages: await db
            .select()
            .from(messages)
            .where(eq(messages.session, id))
            .orderBy(asc(messages.ordinal)),
        }
      );
    },
    close: () => client.close(),
  };
}

export type Store = Awaited<ReturnType<typeof openStore>>;
