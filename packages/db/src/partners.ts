import { randomUUID } from 'node:crypto';
import type { Client, Transaction, InStatement, Row } from '@libsql/client';
import type {
  Persona,
  ContactEdit,
  ContactProfile,
  MemoryItem,
  MemoryChange,
  MemoryProposal,
  RelationChange,
} from '@voicemate/shared';

export const partnerTables = `
CREATE TABLE IF NOT EXISTS blurt_migrations(name TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS partner_state(persona TEXT PRIMARY KEY REFERENCES personas(id),place TEXT NOT NULL,
 relation_version INTEGER NOT NULL DEFAULT 0, met INTEGER NOT NULL DEFAULT 0, promotion TEXT,
 revision INTEGER NOT NULL DEFAULT 0,generation INTEGER NOT NULL DEFAULT 0,cutoff INTEGER NOT NULL DEFAULT 0,
 micro TEXT, micro_row INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS memory_items(id TEXT PRIMARY KEY,persona TEXT NOT NULL REFERENCES personas(id),
 topic TEXT NOT NULL,aliases TEXT NOT NULL,zh TEXT NOT NULL,en TEXT NOT NULL,kind TEXT NOT NULL,sensitivity TEXT NOT NULL,
 date INTEGER NOT NULL,expires INTEGER,source TEXT,message TEXT,source_row INTEGER NOT NULL DEFAULT 0,
 muted INTEGER NOT NULL DEFAULT 0,cooled INTEGER NOT NULL DEFAULT 0,manual INTEGER NOT NULL DEFAULT 0,legacy INTEGER NOT NULL DEFAULT 0,
 screened_generation INTEGER NOT NULL DEFAULT -1);
CREATE INDEX IF NOT EXISTS memory_by_persona ON memory_items(persona,muted,kind);
CREATE TABLE IF NOT EXISTS call_presence(session TEXT PRIMARY KEY REFERENCES sessions(id),
 ready_at INTEGER,heard INTEGER NOT NULL DEFAULT 0,three_seconds INTEGER NOT NULL DEFAULT 0);
`;
type Executor = Pick<Client, 'execute'>;
async function rows(db: Executor, sql: string, ...args: (string | number | null)[]) {
  return (await db.execute({ sql, args })).rows;
}
async function atomic<T>(db: Client, mode: 'read' | 'write', fn: (tx: Transaction) => Promise<T>) {
  const tx = await db.transaction(mode);
  try {
    const result = await fn(tx);
    await tx.commit();
    return result;
  } finally {
    tx.close();
  }
}
const selectPartner = `SELECT p.body,state.* FROM personas p JOIN partner_state state ON state.persona=p.id WHERE p.archived=0`;
function partner(r: Row): Persona {
  const body = JSON.parse(String(r.body)) as Persona;
  return {
    ...body,
    portraitId: body.portraitId ?? (['milo', 'iris', 'leo'].includes(body.id) ? body.id : 'custom'),
    status: r.place as Persona['status'],
    relationVersion: Number(r.relation_version),
    met: !!r.met,
    microStatus: String(r.micro ?? body.statusPool?.[0] ?? '正好有空聊两句'),
  };
}
function item(r: Row): MemoryItem {
  return {
    id: String(r.id),
    topic: String(r.topic),
    aliases: JSON.parse(String(r.aliases)),
    contentZh: String(r.zh),
    contentEn: String(r.en),
    kind: r.kind as MemoryItem['kind'],
    sensitivity: r.sensitivity as MemoryItem['sensitivity'],
    date: Number(r.date),
    expires: r.expires == null ? null : Number(r.expires),
    muted: !!r.muted,
    cooled: !!r.cooled,
    manual: !!r.manual,
    sourceSession: r.source as string | null,
    sourceMessage: r.message as string | null,
  };
}
const day = 86400000;
const fresh = (m: MemoryItem) => !m.muted && (!m.expires || m.expires > Date.now());
function normalized(value: string) {
  return value
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
function keys(m: { topic: string; aliases: string[]; contentZh: string; contentEn: string }) {
  return [m.topic, ...m.aliases, m.contentZh, m.contentEn].map(normalized).filter(Boolean);
}
function related(a: ReturnType<typeof keys>, b: ReturnType<typeof keys>) {
  return a.some((x) =>
    b.some((y) => x === y || (x.length >= 3 && y.length >= 3 && (x.includes(y) || y.includes(x)))),
  );
}
async function insertManual(
  tx: Executor,
  id: string,
  text: string,
  kind: MemoryItem['kind'] = 'stable',
  sensitivity: MemoryItem['sensitivity'] = 'respond_only',
) {
  await rows(
    tx,
    `INSERT INTO memory_items(id,persona,topic,aliases,zh,en,kind,sensitivity,date,expires,manual)
    VALUES(?,?,?,'[]',?,'',?,?,?,?,1)`,
    randomUUID(),
    id,
    text,
    text,
    kind,
    sensitivity,
    Date.now(),
    kind === 'ongoing' ? Date.now() + 10 * day : null,
  );
}
async function clearPartnerMemory(tx: Executor, id: string) {
  await rows(tx, 'DELETE FROM memory_items WHERE persona=?', id);
  await rows(tx, 'DELETE FROM persona_memories WHERE persona=?', id);
  await rows(
    tx,
    `UPDATE partner_state SET micro=NULL,cutoff=max(cutoff,(SELECT coalesce(max(rowid),0) FROM sessions WHERE persona=?1)),generation=generation+1,revision=revision+1 WHERE persona=?1`,
    id,
  );
}
// The same guarded statements settle a normal hangup and an interrupted gateway once.
export function settleCall(id: string, reason: string, eligible?: boolean): InStatement[] {
  return [
    {
      sql: `INSERT OR IGNORE INTO call_outcomes SELECT s.id,coalesce(?,(SELECT heard AND three_seconds FROM call_presence WHERE session=s.id),0)
      AND EXISTS(SELECT 1 FROM messages m WHERE m.session=s.id AND m.role='user' AND m.status='final' AND length(trim(m.content))>0)
      FROM sessions s WHERE s.id=? AND s.ended IS NULL`,
      args: [eligible === undefined ? null : Number(eligible), id],
    },
    {
      sql: `UPDATE partner_state SET met=1,
      promotion=CASE WHEN place='directory' THEN ?1 ELSE promotion END,
      relation_version=relation_version+(place='directory'),place='contact'
      WHERE persona=(SELECT persona FROM sessions WHERE id=?1 AND ended IS NULL)
      AND EXISTS(SELECT 1 FROM call_outcomes WHERE session=?1 AND effective=1)
      AND EXISTS(SELECT 1 FROM personas p WHERE p.id=partner_state.persona AND p.archived=0)
      AND relation_version=(SELECT json_extract(value,'$.persona.relationVersion') FROM snapshots WHERE session=?1)`,
      args: [id],
    },
    // Imports completed statements from legacy callers which never wrote a phase-two snapshot.
    {
      sql: `INSERT INTO memory_items(id,persona,topic,aliases,zh,en,kind,sensitivity,date,source,message,source_row,legacy)
      SELECT lower(hex(randomblob(16))),s.persona,m.content,'[]',m.content,'','stable','respond_only',s.started,s.id,m.id,s.rowid,1
      FROM sessions s JOIN messages m ON m.session=s.id JOIN partner_state st ON st.persona=s.persona
      WHERE s.id=? AND s.ended IS NULL AND s.rowid>st.cutoff AND m.role='user' AND m.status='final' AND length(trim(m.content))>0
      AND NOT EXISTS (SELECT 1 FROM snapshots x WHERE x.session=s.id)
      AND NOT EXISTS(SELECT 1 FROM memory_items i WHERE i.persona=s.persona AND (i.zh=m.content OR i.muted=1 AND instr(lower(m.content),lower(i.topic))>0))
      AND NOT EXISTS(SELECT 1 FROM lifeline_uses h WHERE h.session=m.session AND h.message=m.id)
      ORDER BY m.ordinal DESC LIMIT 3`,
      args: [id],
    },
    {
      sql: 'UPDATE sessions SET ended=?,reason=? WHERE id=? AND ended IS NULL',
      args: [Date.now(), reason, id],
    },
  ];
}

export function partnerStore(client: Client) {
  async function seed(seeds: readonly Persona[]) {
    await atomic(client, 'write', async (tx) => {
      if ((await rows(tx, "SELECT 1 FROM blurt_migrations WHERE name='corner-v1'")).length) return;
      const old = await rows(
        tx,
        'SELECT p.*,m.notes,m.revision,m.through_row FROM personas p LEFT JOIN persona_memories m ON m.persona=p.id',
      );
      for (const r of old) {
        const id = String(r.id),
          through = Number(r.through_row ?? 0);
        await rows(
          tx,
          `INSERT INTO partner_state(persona,place,met,revision,cutoff) VALUES(?,'contact',1,?,?)`,
          id,
          Number(r.revision ?? 0),
          through,
        );
        const notes = new Set<string>(JSON.parse(String(r.notes ?? '[]')));
        for (const note of notes) await insertManual(tx, id, note);
        // Keep the previous three summaries and the unsummarized latest call as editable, respond-only items.
        const history = await rows(
          tx,
          `SELECT s.rowid AS n,s.id,s.started,u.points FROM sessions s LEFT JOIN summaries u ON u.session=s.id
          WHERE s.persona=? AND s.ended IS NOT NULL AND s.rowid>? ORDER BY s.started DESC,s.rowid DESC`,
          id,
          through,
        );
        let summaries = 0;
        for (const [index, h] of history.entries()) {
          const points: string[] = JSON.parse(String(h.points ?? '[]'));
          const lines = points.length
            ? points.map((content) => ({ content, message: null as string | null }))
            : index === 0
              ? (
                  await rows(
                    tx,
                    `SELECT m.content,m.id FROM messages m WHERE session=? AND role='user' AND status='final' AND length(trim(content))>0
              AND NOT EXISTS(SELECT 1 FROM lifeline_uses l WHERE l.session=m.session AND l.message=m.id) ORDER BY ordinal DESC LIMIT 3`,
                    String(h.id),
                  )
                )
                  .reverse()
                  .map((m) => ({ content: String(m.content), message: String(m.id) }))
              : [];
          for (const line of lines) {
            if (notes.has(line.content)) continue;
            notes.add(line.content);
            await rows(
              tx,
              `INSERT INTO memory_items(id,persona,topic,aliases,zh,en,kind,sensitivity,date,source,message,source_row,legacy)
              VALUES(?,?,?,'[]',?,'','stable','respond_only',?,?,?,?,1)`,
              randomUUID(),
              id,
              line.content,
              line.content,
              Number(h.started),
              String(h.id),
              line.message,
              Number(h.n),
            );
          }
          if (points.length && ++summaries === 3) break;
        }
      }
      for (const seed of seeds) {
        const existing = old.find((r) => r.id === seed.id);
        if (existing?.archived) continue;
        if (existing && ['milo', 'iris', 'leo'].includes(seed.id)) {
          const body = JSON.parse(String(existing.body));
          // Preserve the identities of the original demo contacts, including hand-edited versions.
          const extra =
            seed.id === 'milo'
              ? { group: seed.group, domains: seed.domains, statusPool: seed.statusPool }
              : { group: '日常闲聊', domains: ['日常聊天'], statusPool: ['正好有空聊两句', '手边有杯热茶'] };
          await rows(
            tx,
            'UPDATE personas SET body=? WHERE id=?',
            JSON.stringify({ ...extra, ...body }),
            seed.id,
          );
          continue;
        }
        let id = seed.id;
        if (existing) {
          id = 'blurt-' + id;
          while ((await rows(tx, 'SELECT 1 FROM personas WHERE id=?', id)).length) id = 'blurt-' + id;
        }
        await rows(tx, 'INSERT INTO personas(id,body) VALUES(?,?)', id, JSON.stringify({ ...seed, id }));
        await rows(
          tx,
          'INSERT INTO partner_state(persona,place) VALUES(?,?)',
          id,
          seed.id === 'milo' ? 'contact' : 'directory',
        );
      }
      await rows(tx, "INSERT INTO blurt_migrations VALUES('corner-v1')");
    });
    await atomic(client, 'write', async (tx) => {
      if ((await rows(tx, "SELECT 1 FROM blurt_migrations WHERE name='portrait-voices-v2'")).length) return;
      for (const seed of seeds) {
        // Only original demo partners predate portraitId. A legacy custom contact may share a new seed's id.
        const portrait =
          "coalesce(json_extract(body,'$.portraitId'), CASE WHEN id IN ('milo','iris','leo') THEN id END)=?";
        const previous = seed.id === 'milo' ? 'marin' : seed.id === 'tom' ? 'cedar' : undefined;
        if (previous && previous !== seed.voice)
          await rows(
            tx,
            `UPDATE personas SET body=json_set(body,'$.voice',?)
            WHERE ${portrait} AND json_extract(body,'$.voice')=?`,
            seed.voice,
            seed.id,
            previous,
          );
        if (seed.edgeVoice !== 'en-US-JennyNeural')
          await rows(
            tx,
            `UPDATE personas SET body=json_set(body,'$.edgeVoice',?)
            WHERE ${portrait} AND json_extract(body,'$.edgeVoice')='en-US-JennyNeural'`,
            seed.edgeVoice,
            seed.id,
          );
      }
      await rows(tx, "INSERT INTO blurt_migrations VALUES('portrait-voices-v2')");
    });
  }
  async function list(all = false, lastCall = false) {
    return (
      await rows(
        client,
        `SELECT p.body,state.*,s.started,s.id AS session_id,
        CASE WHEN s.rowid>state.cutoff AND NOT EXISTS(SELECT 1 FROM memory_items i WHERE i.persona=p.id AND i.muted=1)
             THEN json_extract(u.points,'$[0]') END AS preview
        FROM personas p JOIN partner_state state ON state.persona=p.id
      LEFT JOIN sessions s ON s.id=(SELECT id FROM sessions WHERE persona=p.id AND ended IS NOT NULL ORDER BY started DESC,rowid DESC LIMIT 1)
      LEFT JOIN summaries u ON u.session=s.id
      WHERE p.archived=0 AND (? OR state.place='contact') ORDER BY p.rowid`,
        Number(all),
      )
    ).map((r) => ({
      ...partner(r),
      ...(lastCall
        ? {
            lastCall:
              r.started == null
                ? null
                : {
                    id: String(r.session_id),
                    started: Number(r.started),
                    preview: r.preview == null ? null : String(r.preview),
                  },
          }
        : {}),
    }));
  }
  async function readProfile(id: string): Promise<ContactProfile | undefined> {
    return atomic(client, 'read', async (tx) => {
      const [r] = await rows(tx, selectPartner + ' AND p.id=?', id);
      if (!r) return;
      const stored = await rows(
        tx,
        'SELECT * FROM memory_items WHERE persona=? ORDER BY manual DESC,date DESC,rowid DESC',
        id,
      );
      const items = stored.map(item);
      const [last] = await rows(
        tx,
        'SELECT coalesce(max(rowid),0) AS n FROM sessions WHERE persona=? AND ended IS NOT NULL',
        id,
      );
      const blocked = items.some((m) => m.muted);
      // During settlement only the newest call can provide temporary, respond-only context.
      // A user edit or a closed topic disables this unstructured path immediately.
      const pendingNotes = blocked
        ? []
        : (
            await rows(
              tx,
              `SELECT content FROM messages m WHERE m.session=(
        SELECT s.id FROM sessions s JOIN snapshots x ON x.session=s.id JOIN jobs j ON j.session=s.id
        WHERE s.persona=? AND s.rowid=? AND s.rowid>? AND j.kind='summary' AND j.state IN ('running','pending','failed')
          AND json_extract(x.value,'$.memoryRevision')=?)
        AND role='user' AND status='final' AND length(trim(content))>0 AND NOT EXISTS(
          SELECT 1 FROM lifeline_uses h WHERE h.session=m.session AND h.message=m.id)
        ORDER BY ordinal DESC LIMIT 3`,
              id,
              Number(last.n),
              Number(r.cutoff),
              Number(r.generation),
            )
          ).map((m) => String(m.content).slice(0, 600));
      return {
        persona: partner(r),
        items,
        memory: {
          notes: items.filter(fresh).map((m) => m.contentZh),
          revision: Number(r.revision),
          through: Number(last.n),
        },
        generation: Number(r.generation),
        pendingNotes,
        callMemoryIds: stored
          .filter((m) => !blocked || (!m.legacy && m.screened_generation === r.generation))
          .map((m) => String(m.id)),
      };
    });
  }
  async function mutateMemory(id: string, change: MemoryChange) {
    return atomic(client, 'write', async (tx) => {
      const [r] = await rows(tx, selectPartner + ' AND p.id=?', id);
      if (!r) return 'missing';
      if (Number(r.revision) !== change.revision) return 'conflict';
      if (change.action === 'clear') {
        await clearPartnerMemory(tx, id);
        return 'saved';
      }
      const items = (await rows(tx, 'SELECT * FROM memory_items WHERE persona=?', id)).map(item);
      if (change.action === 'add') {
        if (items.some((m) => m.muted && related(keys(m), [normalized(change.contentZh)]))) return 'conflict';
        await insertManual(tx, id, change.contentZh, change.kind, change.sensitivity);
      } else {
        const target = items.find((m) => m.id === change.id);
        if (!target) return 'missing';
        if (change.action === 'edit') {
          if (target.muted || items.some((m) => m.muted && related(keys(m), [normalized(change.contentZh)])))
            return 'conflict';
          await rows(
            tx,
            "UPDATE memory_items SET zh=?,en='',aliases=?,kind=?,sensitivity=?,manual=1,expires=? WHERE id=?",
            change.contentZh,
            JSON.stringify([...new Set([...target.aliases, target.contentZh])]),
            change.kind,
            change.sensitivity,
            change.kind === 'stable' ? null : (target.expires ?? Date.now() + 10 * day),
            target.id,
          );
        } else {
          // Resolve transitive aliases and shared utterances as one topic, including older duplicate rows.
          const group = [target];
          for (const member of group)
            for (const m of items)
              if (
                !group.includes(m) &&
                (related(keys(member), keys(m)) ||
                  (member.sourceMessage &&
                    member.sourceSession === m.sourceSession &&
                    member.sourceMessage === m.sourceMessage))
              )
                group.push(m);
          for (const m of group)
            await rows(
              tx,
              'UPDATE memory_items SET muted=? WHERE id=?',
              Number(change.action === 'mute'),
              m.id,
            );
        }
      }
      await rows(
        tx,
        'UPDATE partner_state SET revision=revision+1,generation=generation+1,micro=NULL WHERE persona=?',
        id,
      );
      return 'saved';
    });
  }
  async function editProfile(id: string, change: ContactEdit) {
    return atomic(client, 'write', async (tx) => {
      const [r] = await rows(tx, selectPartner + ' AND p.id=?', id);
      if (!r) return 'missing';
      if (change.memory) {
        const { revision, through, notes } = change.memory;
        const [last] = await rows(
          tx,
          'SELECT coalesce(max(rowid),0) AS n FROM sessions WHERE persona=? AND ended IS NOT NULL',
          id,
        );
        if (revision !== Number(r.revision) || through > Number(last.n)) return 'conflict';
        const items = await rows(tx, 'SELECT * FROM memory_items WHERE persona=?', id);
        const wanted = new Set(
          notes
            .split(/\r?\n/)
            .map((s) => s.trim())
            .filter(Boolean),
        );
        const closed = items.filter((m) => m.muted).map((m) => keys(item(m)));
        for (const line of wanted) if (closed.some((k) => related(k, [normalized(line)]))) return 'conflict';
        for (const m of items) {
          if (m.muted) continue;
          if (wanted.delete(String(m.zh))) continue;
          // Legacy bulk replacement has its own history cutoff. Explicit topic
          // tombstones survive that operation and can only be restored by ID.
          if (Number(m.source_row) <= through)
            await rows(tx, 'DELETE FROM memory_items WHERE id=?', String(m.id));
        }
        for (const line of wanted) await insertManual(tx, id, line);
        await rows(
          tx,
          'UPDATE partner_state SET cutoff=max(cutoff,?),revision=revision+1,generation=generation+1,micro=NULL WHERE persona=?',
          through,
          id,
        );
      }
      await rows(
        tx,
        'UPDATE personas SET body=json_patch(body,?) WHERE id=?',
        JSON.stringify(change.persona),
        id,
      );
      return 'saved';
    });
  }
  async function moveBack(id: string, change: RelationChange) {
    return atomic(client, 'write', async (tx) => {
      const [r] = await rows(tx, selectPartner + ' AND p.id=?', id);
      if (!r) return 'missing';
      if (
        r.place !== 'contact' ||
        Number(r.relation_version) !== change.revision ||
        (change.promotionSession && change.promotionSession !== r.promotion)
      )
        return 'conflict';
      await rows(
        tx,
        "UPDATE partner_state SET place='directory',relation_version=relation_version+1,promotion=NULL WHERE persona=?",
        id,
      );
      if (change.clearMemory) await clearPartnerMemory(tx, id);
      return 'saved';
    });
  }
  return {
    seed,
    profile: readProfile,
    editProfile,
    mutateMemory,
    moveBack,
    personas: () => list(),
    personasWithLastCall: (all = false) => list(all, true),
    directory: () => list(true),
    persona: async (id: string) => {
      const [r] = await rows(client, selectPartner + ' AND p.id=?', id);
      return r ? partner(r) : undefined;
    },
    memory: async (id: string) => (await readProfile(id))?.memory.notes ?? [],
    createPersona: (p: Persona, place: 'contact' | 'directory' = 'contact') =>
      client.batch(
        [
          { sql: 'INSERT INTO personas(id,body) VALUES(?,?)', args: [p.id, JSON.stringify(p)] },
          { sql: 'INSERT INTO partner_state(persona,place) VALUES(?,?)', args: [p.id, place] },
        ],
        'write',
      ),
    promotion: async (session: string) => {
      const [r] = await rows(
        client,
        selectPartner + " AND state.promotion=? AND state.place='contact'",
        session,
      );
      return r ? { revision: Number(r.relation_version) } : null;
    },
    ready: (session: string) =>
      rows(client, 'INSERT OR IGNORE INTO call_presence(session,ready_at) VALUES(?,?)', session, Date.now()),
    heard: (session: string) => rows(client, 'UPDATE call_presence SET heard=1 WHERE session=?', session),
    lasted: (session: string) =>
      rows(client, 'UPDATE call_presence SET three_seconds=1 WHERE session=?', session),
    cool: (id: string) =>
      rows(client, "UPDATE memory_items SET cooled=1 WHERE id=? AND kind='ongoing' AND muted=0", id),
  };
}

// This runs in the same write transaction that completes the owned summary job.
export async function applyProposal(
  tx: Transaction,
  job: { session: string; token: string },
  proposal: MemoryProposal,
) {
  const [r] = await rows(
    tx,
    `SELECT s.persona,s.started,s.rowid AS seq,state.*,p.body,x.value FROM sessions s
    JOIN snapshots x ON x.session=s.id JOIN partner_state state ON state.persona=s.persona
    JOIN personas p ON p.id=s.persona JOIN jobs j ON j.session=s.id
    WHERE s.id=? AND j.kind='summary' AND j.token=? AND j.state='running' AND p.archived=0`,
    job.session,
    job.token,
  );
  if (
    !r ||
    Number(r.seq) <= Number(r.cutoff) ||
    Number(r.generation) !== proposal.revision ||
    JSON.parse(String(r.value)).memoryRevision !== proposal.revision
  )
    return;
  const id = String(r.persona),
    seq = Number(r.seq),
    date = Number(r.started);
  const existing = await rows(tx, 'SELECT * FROM memory_items WHERE persona=?', id);
  for (const safeId of proposal.safeIds)
    await rows(
      tx,
      `UPDATE memory_items SET screened_generation=?
    WHERE id=? AND persona=? AND muted=0 AND legacy=0`,
      proposal.revision,
      safeId,
      id,
    );
  for (const memoryId of proposal.resolvedIds) {
    await rows(
      tx,
      "UPDATE memory_items SET cooled=1 WHERE persona=? AND id=? AND kind='ongoing' AND source_row<=?",
      id,
      memoryId,
      seq,
    );
  }
  let changed = false;
  for (const candidate of proposal.candidates) {
    const [source] = await rows(
      tx,
      "SELECT content FROM messages WHERE session=? AND id=? AND role='user' AND status='final' AND length(trim(content))>0",
      job.session,
      candidate.sourceMessageId,
    );
    if (!source) continue;
    const terms = keys(candidate);
    const matches = existing.filter(
      (row) =>
        candidate.relatedIds.includes(String(row.id)) ||
        related(keys(item(row)), terms) ||
        (row.muted && row.source === job.session && row.message === candidate.sourceMessageId),
    );
    if (
      candidate.relatedIds.some((key) => !existing.some((row) => row.id === key)) ||
      matches.some((row) => row.muted || row.manual || Number(row.source_row) > seq)
    )
      continue;
    const current = matches[0];
    const aliases = [...new Set([...candidate.aliases, ...(current ? keys(item(current)) : [])])];
    const sensitivity =
      candidate.sensitivity === 'respond_only' || matches.some((m) => m.sensitivity === 'respond_only')
        ? 'respond_only'
        : 'normal';
    const expires =
      candidate.kind === 'stable'
        ? null
        : candidate.expiresOn
          ? Date.parse(candidate.expiresOn + 'T23:59:59Z')
          : date + 10 * day;
    const memoryId = current ? String(current.id) : randomUUID();
    // Before replacing a legacy item, capture only its most recent attributable
    // wording. Historical releases did not retain all contributing messages.
    if (current?.source) {
      await rows(
        tx,
        `INSERT OR IGNORE INTO memory_evidence SELECT id,source,coalesce(message,''),source_row,
      json_object('topic',zh,'aliases',json('[]'),'zh',zh,'en',en,'kind',kind,'sensitivity',sensitivity,'date',date,'expires',expires)
      FROM memory_items WHERE id=? AND EXISTS(SELECT 1 FROM sessions WHERE id=memory_items.source)`,
        memoryId,
      );
    }
    await rows(
      tx,
      `INSERT INTO memory_items(id,persona,zh,en,kind,sensitivity,date,expires,topic,aliases,source,message,source_row)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET zh=excluded.zh,en=excluded.en,kind=excluded.kind,
      sensitivity=excluded.sensitivity,date=excluded.date,expires=excluded.expires,aliases=excluded.aliases,
      source=excluded.source,message=excluded.message,source_row=excluded.source_row`,
      memoryId,
      id,
      candidate.contentZh,
      candidate.contentEn,
      candidate.kind,
      sensitivity,
      date,
      expires,
      current ? String(current.topic) : candidate.topic,
      JSON.stringify(aliases),
      job.session,
      candidate.sourceMessageId,
      seq,
    );
    await rows(
      tx,
      'INSERT OR REPLACE INTO memory_evidence VALUES(?,?,?,?,?)',
      memoryId,
      job.session,
      candidate.sourceMessageId,
      seq,
      JSON.stringify({
        topic: candidate.topic,
        aliases: candidate.aliases,
        zh: candidate.contentZh,
        en: candidate.contentEn,
        kind: candidate.kind,
        sensitivity: candidate.sensitivity,
        date,
        expires,
      }),
    );
    const [updated] = await rows(tx, 'SELECT * FROM memory_items WHERE id=?', memoryId);
    await rows(tx, 'UPDATE memory_items SET screened_generation=? WHERE id=?', proposal.revision, memoryId);
    if (current) existing.splice(existing.indexOf(current), 1, updated);
    else existing.push(updated);
    changed = true;
  }
  // The model selects a persona-owned line, so a private user event cannot become directory copy.
  const pool: string[] = JSON.parse(String(r.body)).statusPool ?? [];
  const eligible = pool.length > 0 && seq >= Number(r.micro_row);
  const valid =
    pool.includes(proposal.status) &&
    Array.from(proposal.status).length <= 15 &&
    !existing.some((m) => m.muted && related(keys(item(m)), [normalized(proposal.status)]));
  if (eligible)
    await rows(
      tx,
      'UPDATE partner_state SET micro=?,micro_row=? WHERE persona=?',
      valid ? proposal.status : null,
      seq,
      id,
    );
  if (changed || proposal.resolvedIds.length)
    await rows(tx, 'UPDATE partner_state SET revision=revision+1 WHERE persona=?', id);
  return eligible && !valid;
}
