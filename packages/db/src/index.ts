import { deleteSession, retentionTables } from './deletion.ts';
import { expressionTables, expressionStore } from './expressions.ts';
import { partnerTables, settleCall } from './partners.ts';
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
    ${partnerTables}
    ${expressionTables}
    ${retentionTables}
  `);
  for (const row of (await client.execute('SELECT id FROM sessions WHERE ended IS NULL')).rows) {
    const id = String(row.id);
    await client.batch([...settleCall(id, 'server_restart'), ...queueJobs(id)], 'write');
  }
  const db = drizzle(client);
  const operations = {
    ...learningStore(client),
    ...expressionStore(client),
    deleteSession: (id: string) => deleteSession(client, id),
    start: (id: string, persona: string, model: string, voice: string, snapshot?: CallSnapshot) =>
      client.batch(
        [
          'UPDATE call_sequence SET high_water=max(high_water,(SELECT coalesce(max(rowid),0) FROM sessions))+1',
          {
            sql: 'INSERT INTO sessions(rowid,id,persona,model,voice,started) SELECT high_water,?,?,?,?,? FROM call_sequence',
            args: [id, persona, model, voice, Date.now()],
          },
          {
            sql: "INSERT INTO call_expressions SELECT ?,id,phrase,CASE WHEN portable=1 THEN en ELSE 'ordinary use of the expression' END FROM expressions WHERE status='active'",
            args: [id],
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
      client.batch([...settleCall(id, reason, effectiveCandidate), ...queueJobs(id)], 'write'),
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
  };
  // libSQL's local client opens a second SQLite connection if an async transaction
  // is in flight. Queue just the database work so transcript writes and review
  // claims cannot collide with a contact or memory edit on that connection.
  let tail: Promise<unknown> = Promise.resolve();
  type Operations = typeof operations;
  type Queued = {
    [K in keyof Operations]: (
      ...args: Parameters<Operations[K]>
    ) => Promise<Awaited<ReturnType<Operations[K]>>>;
  };
  const queued = Object.fromEntries(
    Object.entries(operations).map(([name, operation]) => [
      name,
      (...args: never[]) => {
        const result = tail.then(() => (operation as (...input: never[]) => PromiseLike<unknown>)(...args));
        tail = result.catch(() => {});
        return result;
      },
    ]),
  ) as Queued;
  return { ...queued, close: () => client.close() };
}

export type Store = Awaited<ReturnType<typeof openStore>>;
