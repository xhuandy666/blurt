import { Hono } from 'hono';
import { z } from 'zod';
import type { Store } from '@voicemate/db';
import type { SavedExpression } from '@voicemate/shared';

const source = z
  .object({
    sessionId: z.string().min(1).max(160),
    messageId: z.string().min(1).max(160),
    selection: z.string().max(80).optional(),
  })
  .strict();
function escapeMarkdown(value: string) {
  return value
    .replace(/\s+/g, ' ')
    .trim()
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/([\\*_\x60~[\]{}()#+.!|$-])/g, '\\$1');
}
function markdown(items: SavedExpression[], includeOriginals: boolean) {
  const lines = ['# 我的表达本', ''];
  for (const item of items) {
    lines.push(
      '## ' + escapeMarkdown(item.phrase),
      '',
      item.status === 'active' ? '想再用' : '暂时放下',
      '',
      escapeMarkdown(item.contextZh),
      '',
      escapeMarkdown(item.contextEn),
      '',
    );
    if (includeOriginals)
      for (const s of item.sources) lines.push('我的原句 · ' + escapeMarkdown(s.original), '');
  }
  return lines.join('\n');
}
export function expressionRoutes(db: Store, trialAvailable: boolean) {
  const api = new Hono();
  api.use('*', async (c, next) => {
    c.header('Cache-Control', 'private, no-store');
    await next();
  });
  api.get('/', async (c) => c.json({ ...(await db.expressionBook()), trialAvailable }));
  api.get('/stats', async (c) => {
    const { count, unlocked } = await db.bookStats();
    return c.json({ count, unlocked });
  });
  api.get('/export', async (c) =>
    c.body(markdown((await db.expressionBook()).items, c.req.query('originals') === '1'), 200, {
      'Content-Type': 'text/markdown; charset=utf-8',
      'Content-Disposition': 'attachment; filename="blurt-expressions.md"',
      'Cache-Control': 'private, no-store',
    }),
  );
  api.patch('/trial', async (c) => {
    const p = z
      .object({ optedIn: z.boolean() })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: '试用选项无效' }, 400);
    if (p.data.optedIn && !trialAvailable) return c.json({ error: '当前服务尚未开放试用' }, 403);
    await db.optIntoExpressions(p.data.optedIn);
    return c.json({ optedIn: p.data.optedIn });
  });
  api.post('/', async (c) => {
    const p = source.safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: '请选择一张表达卡' }, 400);
    const id = await db.saveExpression(p.data.sessionId, p.data.messageId, p.data.selection);
    return id ? c.json({ id }) : c.json({ error: '请从这张卡的英文整句中选择一至四个连续单词' }, 422);
  });
  api.patch('/:id', async (c) => {
    const p = z
      .object({ status: z.enum(['active', 'paused']) })
      .strict()
      .safeParse(await c.req.json().catch(() => null));
    if (!p.success) return c.json({ error: '表达状态无效' }, 400);
    const result = await db.setExpressionStatus(c.req.param('id'), p.data.status);
    return result.rowsAffected ? c.json({ status: p.data.status }) : c.json({ error: '这条表达已移除' }, 404);
  });
  api.delete('/:id', async (c) => {
    await db.removeExpression(c.req.param('id'));
    return c.body(null, 204);
  });
  return api;
}
