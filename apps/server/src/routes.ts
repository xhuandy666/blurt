import { Hono, type Context } from 'hono';
import { expressionRoutes } from './expressions.ts';
import { bodyLimit } from 'hono/body-limit';
import { randomUUID } from 'node:crypto';
import {
  contactEdit,
  personaFields,
  settingsPatch,
  jobKind,
  memoryChange,
  relationChange,
  voiceName,
  type Persona,
  type CallSnapshot,
} from '@voicemate/shared';
import type { Store } from '@voicemate/db';
import type { SettingsStore } from './settings.ts';
import type { LearningService } from './learning.ts';

export function apiRoutes(
  db: Store,
  settings: SettingsStore,
  learn: LearningService,
  authorize: (token: string, host: string) => boolean,
  endCall: (id: string) => Promise<void>,
  flushPeek: (id: string, message: string) => Promise<void> | undefined,
  sample: (p: Persona, voice: string, signal: AbortSignal) => Promise<Buffer>,
  expressionTrial = false,
) {
  const api = new Hono();
  const tickets = new Map<string, number>();
  function valid(token: string, host: string) {
    return authorize(token, host) || (tickets.get(token) ?? 0) > Date.now();
  }
  api.use('*', (c, next) =>
    bodyLimit({ maxSize: c.req.path.endsWith('/profile') ? 128000 : 32000 })(c, next),
  );
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    const origin = c.req.header('origin');
    if (origin && new URL(origin).host !== new URL(c.req.url).host)
      return c.json({ error: '来源不匹配' }, 403);
    await next();
  });
  api.post('/auth', async (c) => {
    const body = await json(c);
    if (!authorize(typeof body?.token === 'string' ? body.token : '', new URL(c.req.url).hostname))
      return c.json({ error: '访问口令不正确' }, 401);
    for (const [t, expiry] of tickets) if (expiry <= Date.now()) tickets.delete(t);
    const token = randomUUID();
    tickets.set(token, Date.now() + 3600000);
    return c.json({ token, expiresIn: 3600 });
  });
  api.use('*', async (c, next) => {
    if (!valid(c.req.header('authorization')?.replace(/^Bearer /, '') ?? '', new URL(c.req.url).hostname))
      return c.json({ error: '需要访问口令' }, 401);
    await next();
  });
  api.route('/expressions', expressionRoutes(db, expressionTrial));
  api.get('/settings', async (c) => c.json(await settings.masked()));
  api.patch('/settings', async (c) => {
    const p = settingsPatch.safeParse(await json(c));
    if (!p.success) return c.json({ error: '服务配置格式无效' }, 400);
    await settings.patch(p.data);
    return c.json(await settings.masked());
  });
  api.get('/personas', async (c) => {
    const all = c.req.query('view') === 'all';
    if (c.req.query('lastCall') === '1') return c.json(await db.personasWithLastCall(all));
    if (all) return c.json(await db.directory());
    const contacts = await db.personas();
    return c.json(contacts.map((p) => ({ id: p.id, ...personaFields.strip().parse(p) })));
  });
  api.get('/personas/:id', async (c) => {
    const p = await db.persona(c.req.param('id'));
    return p ? c.json(p) : c.json({ error: '找不到伙伴' }, 404);
  });
  api.get('/personas/:id/profile', async (c) => {
    const profile = await db.profile(c.req.param('id'));
    return profile ? c.json(profile) : c.json({ error: '找不到联系人' }, 404);
  });
  api.patch('/personas/:id/profile', async (c) => {
    const patch = contactEdit.safeParse(await json(c));
    if (!patch.success) return c.json({ error: '请检查姓名、关系、人设和记忆的长度。' }, 400);
    const result = await db.editProfile(c.req.param('id'), patch.data);
    if (result === 'missing') return c.json({ error: '找不到联系人' }, 404);
    if (result === 'conflict') return c.json({ error: '这份记忆已更新，请重新载入资料后编辑。' }, 409);
    const profile = await db.profile(c.req.param('id'));
    return profile ? c.json(profile) : c.json({ error: '找不到联系人' }, 404);
  });
  api.post('/personas', async (c) => {
    const p = personaFields.safeParse(await json(c));
    if (!p.success) return c.json({ error: '人设字段无效' }, 400);
    const persona = { ...p.data, id: randomUUID() };
    await db.createPersona(persona, c.req.query('entry') === 'corner' ? 'directory' : 'contact');
    return c.json(persona, 201);
  });
  api.post('/personas/:id/memories', async (c) => {
    const body = memoryChange.safeParse(await json(c));
    if (!body.success) return c.json({ error: '请检查记忆内容。' }, 400);
    const id = c.req.param('id'),
      result = await db.mutateMemory(id, body.data);
    if (result === 'missing') return c.json({ error: '找不到伙伴或记忆' }, 404);
    if (result === 'conflict')
      return c.json({ error: '记忆已经更新，或这个话题已翻篇。请重新载入资料。' }, 409);
    return c.json(await db.profile(id));
  });
  api.post('/personas/:id/relationship', async (c) => {
    const body = relationChange.safeParse(await json(c));
    if (!body.success) return c.json({ error: '关系参数无效' }, 400);
    const id = c.req.param('id'),
      result = await db.moveBack(id, body.data);
    if (result === 'missing') return c.json({ error: '找不到伙伴' }, 404);
    if (result === 'conflict') return c.json({ error: '联系人关系已更新，请刷新后再试。' }, 409);
    return c.json(await db.profile(id));
  });
  api.post('/personas/:id/voice-sample', async (c) => {
    const p = await db.persona(c.req.param('id')),
      voice = voiceName.safeParse(c.req.query('voice'));
    if (!p) return c.json({ error: '找不到伙伴' }, 404);
    if (!voice.success) return c.json({ error: '音色名称无效' }, 400);
    try {
      const audio = await sample(
        c.req.query('mode') === 'native' ? { ...p, mode: 'native' } : p,
        voice.data,
        AbortSignal.any([c.req.raw.signal, AbortSignal.timeout(12000)]),
      );
      return c.body(new Uint8Array(audio), 200, {
        'Content-Type': 'audio/wav',
        'Cache-Control': 'private, no-store',
      });
    } catch (e) {
      if (e instanceof Error && e.message === 'busy')
        return c.json({ error: '有通话或试音正在进行，请结束后试听。' }, 409);
      return c.json({ error: '暂时无法试听，请检查音色和语音服务配置。' }, 502);
    }
  });
  api.patch('/personas/:id', async (c) => {
    const p = personaFields.partial().safeParse(await json(c));
    if (!p.success) return c.json({ error: '人设字段无效' }, 400);
    const updated = await db.patchPersona(c.req.param('id'), p.data);
    return updated ? c.json(updated) : c.json({ error: '找不到伙伴' }, 404);
  });
  api.delete('/personas/:id', async (c) =>
    (await db.archivePersona(c.req.param('id'))) ? c.body(null, 204) : c.json({ error: '找不到伙伴' }, 404),
  );
  api.get('/sessions', async (c) => {
    const cursor = Number(c.req.query('cursor') ?? Number.MAX_SAFE_INTEGER);
    if (!Number.isSafeInteger(cursor) || cursor <= 0) return c.json({ error: '分页游标无效' }, 400);
    const rows = await db.history(c.req.query('personaId') ?? null, cursor);
    return c.json({ sessions: rows, nextCursor: rows.length === 30 ? rows.at(-1)?.cursor : null });
  });
  api.get('/sessions/:id', async (c) => {
    const row = await db.read(c.req.param('id'));
    return row ? c.json(row) : c.json({ error: '找不到通话' }, 404);
  });
  api.delete('/sessions/:id', async (c) => {
    const result = await db.deleteSession(c.req.param('id'));
    if (result === 'active') return c.json({ error: '这通电话正在收尾，请挂断后再删除。' }, 409);
    return c.body(null, 204);
  });
  api.post('/sessions/:id/end', async (c) => {
    const id = c.req.param('id');
    await endCall(id);
    const row = await db.read(id);
    return row ? c.json({ sessionId: id, ended: row.ended }) : c.json({ error: '找不到通话' }, 404);
  });
  api.get('/sessions/:id/review', async (c) => {
    const id = c.req.param('id'),
      row = await db.read(id);
    if (!row) return c.json({ error: '找不到通话' }, 404);
    let parts = await db.reviewParts(id);
    if (row.ended && !parts.jobs.length) {
      await db.queue(id);
      learn.wake();
      parts = await db.reviewParts(id);
    }
    return c.json({ ...row, ...parts, promotion: await db.promotion(id) });
  });
  api.post('/sessions/:id/jobs/:kind/retry', async (c) => {
    const kind = jobKind.safeParse(c.req.param('kind'));
    if (!kind.success) return c.json({ error: '任务类型无效' }, 400);
    const id = c.req.param('id');
    if (!(await db.read(id))) return c.json({ error: '找不到通话' }, 404);
    if (!(await db.retry(id, kind.data))) return c.json({ error: '只有失败的任务可以重试' }, 409);
    learn.wake();
    return c.json({ state: 'pending' }, 202);
  });
  api.post('/sessions/:id/messages/:message/translation', async (c) => {
    const id = c.req.param('id'),
      row = await db.read(id),
      msg = row?.messages.find((m) => m.id === c.req.param('message'));
    if (!msg) return c.json({ error: '找不到发言' }, 404);
    if (!row?.ended || !msg.content.trim() || msg.status !== 'final')
      return c.json({ error: '发言尚未完成' }, 409);
    try {
      const previous = row.messages[row.messages.indexOf(msg) - 1];
      return c.json({
        translation: await learn.translation(
          id,
          msg.id,
          msg.content,
          previous?.status === 'final' ? previous.content : '',
        ),
      });
    } catch {
      return c.json({ error: '翻译失败，可以重试。' }, 502);
    }
  });
  api.post('/sessions/:id/messages/:message/peek-translation', async (c) => {
    const id = c.req.param('id');
    const message = c.req.param('message');
    const pending = flushPeek(id, message);
    if (!pending) return c.json({ error: '这句已更新或电话已结束' }, 409);
    await pending;
    const row = await db.read(id);
    const msg = row?.messages.find(
      (m) => m.id === message && m.role === 'assistant' && m.status === 'final' && m.content.trim(),
    );
    if (!row || row.ended || !msg || msg.id !== c.req.param('message'))
      return c.json({ error: '这一句已更新' }, 409);
    try {
      const previous = row.messages[row.messages.indexOf(msg) - 1];
      return c.json({
        translation: await learn.translation(
          id,
          msg.id,
          msg.content,
          previous?.status === 'final' ? previous.content : '',
          'zh',
        ),
      });
    } catch {
      return c.json({ error: '暂时翻不出来，可以再试一次。' }, 502);
    }
  });
  api.post('/sessions/:id/cards/:message/audio', async (c) => {
    const id = c.req.param('id'),
      row = await db.read(id);
    if (!row) return c.json({ error: '找不到通话' }, 404);
    const { snapshot } = await db.reviewParts(id);
    const speech: CallSnapshot['speech'] = snapshot?.speech ?? {
      provider: 'openai',
      voice: row.voice,
      model: 'gpt-4o-mini-tts',
      baseUrl: 'https://api.openai.com/v1',
    };
    try {
      const audio = await learn.audio(id, c.req.param('message'), speech);
      return audio
        ? c.body(new Uint8Array(audio), 200, {
            'Content-Type': 'audio/wav',
            'Cache-Control': 'private, no-store',
          })
        : c.json({ error: '找不到表达卡' }, 404);
    } catch {
      return c.json({ error: '朗读失败，请检查本次通话音色对应的 TTS 配置。' }, 502);
    }
  });
  api.onError((_err, c) => c.json({ error: '操作失败，请检查服务端配置或数据目录。' }, 500));
  return { api, valid };
}
async function json(c: Context) {
  if (!c.req.header('content-type')?.includes('application/json')) return null;
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}
