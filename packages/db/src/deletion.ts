import type { Client, Transaction } from '@libsql/client';

export const retentionTables = `
CREATE TABLE IF NOT EXISTS call_sequence(singleton INTEGER PRIMARY KEY CHECK(singleton=1),high_water INTEGER NOT NULL,experienced INTEGER NOT NULL DEFAULT 0);
INSERT OR IGNORE INTO call_sequence(singleton,high_water) SELECT 1,coalesce(max(rowid),0) FROM sessions;
CREATE TABLE IF NOT EXISTS memory_evidence(memory TEXT NOT NULL REFERENCES memory_items(id) ON DELETE CASCADE,session TEXT NOT NULL REFERENCES sessions(id),message TEXT NOT NULL,seq INTEGER NOT NULL,details TEXT NOT NULL,PRIMARY KEY(memory,session,message));
CREATE INDEX IF NOT EXISTS evidence_by_session ON memory_evidence(session);
CREATE TRIGGER IF NOT EXISTS discard_memory_evidence AFTER DELETE ON memory_items BEGIN
 DELETE FROM memory_evidence WHERE memory=OLD.id;
END;
`;

export const effectiveCalls = `SELECT 1 FROM sessions s
 LEFT JOIN call_outcomes o ON o.session=s.id LEFT JOIN snapshots x ON x.session=s.id
 WHERE o.effective=1 OR (o.session IS NULL AND json_extract(x.value,'$.promptVersion') IS NULL
 AND s.ended-s.started>=3000
 AND EXISTS(SELECT 1 FROM messages m WHERE m.session=s.id AND m.role='assistant' AND m.status='final' AND length(trim(m.content))>0)
 AND EXISTS(SELECT 1 FROM messages m WHERE m.session=s.id AND m.role='user' AND m.status='final' AND length(trim(m.content))>0))`;

async function detachMemories(tx: Transaction, session: string) {
  const affected = (
    await tx.execute({
      sql: `SELECT id,manual FROM memory_items WHERE source=? UNION SELECT i.id,i.manual FROM memory_items i JOIN memory_evidence e ON e.memory=i.id WHERE e.session=?`,
      args: [session, session],
    })
  ).rows;
  await tx.execute({ sql: 'DELETE FROM memory_evidence WHERE session=?', args: [session] });
  for (const memory of affected) {
    const id = String(memory.id);
    const remaining = (
      await tx.execute({
        sql: 'SELECT * FROM memory_evidence WHERE memory=? ORDER BY seq DESC,rowid DESC',
        args: [id],
      })
    ).rows;
    const latest = remaining[0];
    if (memory.manual) {
      // The owner edited the wording. Drop old derived text, while keeping their edit.
      await tx.execute({
        sql: "UPDATE memory_items SET source=?,message=?,source_row=?,topic=zh,aliases='[]',en='' WHERE id=?",
        args: [latest?.session ?? null, latest?.message || null, latest?.seq ?? 0, id],
      });
    } else if (!latest) {
      await tx.execute({ sql: 'DELETE FROM memory_items WHERE id=?', args: [id] });
    } else {
      const facts = remaining.map((r) => JSON.parse(String(r.details)));
      const fact = facts[0];
      const aliases = [...new Set(facts.flatMap((f) => [f.topic, ...f.aliases]))];
      await tx.execute({
        sql: `UPDATE memory_items SET topic=?,aliases=?,zh=?,en=?,kind=?,sensitivity=?,date=?,expires=?,source=?,message=?,source_row=? WHERE id=?`,
        args: [
          fact.topic,
          JSON.stringify(aliases),
          fact.zh,
          fact.en,
          fact.kind,
          facts.some((f) => f.sensitivity === 'respond_only') ? 'respond_only' : fact.sensitivity,
          fact.date,
          fact.expires,
          latest.session,
          latest.message || null,
          latest.seq,
          id,
        ],
      });
    }
  }
}
export async function deleteSession(db: Client, id: string) {
  const tx = await db.transaction('write');
  try {
    const call = (
      await tx.execute({ sql: 'SELECT persona,ended,rowid AS seq FROM sessions WHERE id=?', args: [id] })
    ).rows[0];
    if (!call) return 'missing';
    if (call.ended === null) return 'active';
    await tx.execute(
      'UPDATE call_sequence SET experienced=1 WHERE experienced=0 AND EXISTS(' + effectiveCalls + ')',
    );
    await detachMemories(tx, id);
    await tx.execute({
      sql: `UPDATE partner_state SET revision=revision+1,generation=generation+1,
      promotion=CASE WHEN promotion=? THEN NULL ELSE promotion END,
      micro=CASE WHEN micro_row=? THEN NULL ELSE micro END WHERE persona=?`,
      args: [id, call.seq, call.persona],
    });
    // Child-first, including pre-v1.0 tables without cascades. The expression
    // itself belongs to the owner and is independent of its source cards.
    for (const table of [
      'expression_sources',
      'expression_hits',
      'call_expressions',
      'hint_offers',
      'hint_displays',
      'lifeline_uses',
      'translations',
      'peek_translations',
      'card_details',
      'cards',
      'call_echoes',
      'summaries',
      'micro_retries',
      'jobs',
      'call_outcomes',
      'call_presence',
      'snapshots',
      'messages',
    ]) {
      await tx.execute({ sql: 'DELETE FROM ' + table + ' WHERE session=?', args: [id] });
    }
    await tx.execute({ sql: 'DELETE FROM sessions WHERE id=?', args: [id] });
    await tx.commit();
    return 'deleted';
  } finally {
    tx.close();
  }
}
