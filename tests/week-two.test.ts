import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import { audioConfig, type ReviewData } from '../packages/shared/src/index.ts';
import { fixture, Inbox } from './fixture.ts';

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function connect(f: Fixture, mode: 'native' | 'cascade' = 'native', personaId = 'milo', token = '') {
  const ws = new WebSocket(f.ws),
    events = new Inbox();
  ws.on('message', (r) => events.events.push(JSON.parse(r.toString())));
  await once(ws, 'open');
  const send = (e: object) => ws.send(JSON.stringify(e));
  send({ type: 'session.start', personaId, mode, token, audioConfig });
  const ready = await events.take('session.ready');
  assert.equal(ready.providerMode, mode);
  return { ws, events, send, id: String(ready.sessionId) };
}
async function until<T>(read: () => Promise<T>, ok: (v: T) => boolean) {
  for (let i = 0; i < 160; i++) {
    const r = await read();
    if (ok(r)) return r;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw Error('Timed out waiting for persisted state');
}
const readReview = (f: Fixture, id: string): Promise<ReviewData> =>
  fetch(f.url + '/api/sessions/' + id + '/review').then((r) => r.json());
for (const mode of ['native', 'cascade'] as const)
  test(
    mode + ' uses the shared call protocol, two hints, review, cached translation/audio and redial memory',
    async (t) => {
      const f = await fixture();
      t.after(() => f.close());
      f.models.controls.pauseSummary = true;
      f.models.controls.failReview = true;
      const c = await connect(f, mode);
      if (mode === 'native') {
        await f.inbox.take('session.update');
        await f.inbox.take('response.create');
        f.greeting();
        f.send({ type: 'response.output_audio.done', response_id: 'reply-1' });
      }
      const chunk = await c.events.take('audio.chunk');
      await c.events.take('audio.done');
      c.send({ type: 'playback.finished', messageId: chunk.messageId });
      c.send({ type: 'lifeline.request', requestId: 'hint', turnId: chunk.messageId });
      const hints = await c.events.take('lifeline.suggestions');
      assert.equal(hints.suggestions.length, 2);
      if (mode === 'native') {
        f.send({ type: 'input_audio_buffer.speech_started', item_id: 'user-2' });
        f.send({
          type: 'conversation.item.input_audio_transcription.completed',
          item_id: 'user-2',
          transcript: 'I have a 面试 tomorrow.',
        });
      } else {
        const raw = Buffer.alloc(960);
        for (let i = 0; i < 480; i++) raw.writeInt16LE(2000, i * 2);
        for (let i = 0; i < 6; i++) c.send({ type: 'audio.input', chunk: raw.toString('base64') });
        for (let i = 0; i < 30; i++)
          c.send({ type: 'audio.input', chunk: Buffer.alloc(960).toString('base64') });
      }
      const user = await c.events.take('transcript', (e) => e.role === 'user' && e.final);
      assert.ok(user.text.includes('面试'));
      if (mode === 'cascade') {
        await c.events.take('audio.done', (e) => e.messageId !== chunk.messageId);
        assert.ok(
          f.models.requests.find((r) => r.path.endsWith('/audio/transcriptions'))?.body.includes('RIFF'),
        );
      }
      c.send({ type: 'session.end' });
      await c.events.take('session.ended');
      const root = f.url + '/api/sessions/' + c.id;
      const failed = await until(
        () => readReview(f, c.id),
        (r) => r.jobs.some((j) => j.kind === 'review' && j.state === 'failed'),
      );
      assert.equal(failed.messages.filter((m) => m.role === 'user').length, 1);
      f.models.controls.failReview = false;
      assert.equal((await fetch(root + '/jobs/review/retry', { method: 'POST' })).status, 202);
      const reviewed = await until(
        () => readReview(f, c.id),
        (r) => r.cards.length === 1,
      );
      assert.equal(reviewed.cards[0].messageId, user.messageId);
      const translate = () =>
        fetch(root + '/messages/' + user.messageId + '/translation', { method: 'POST' }).then((r) =>
          r.json(),
        );
      assert.deepEqual(await Promise.all([translate(), translate()]), [
        { translation: '我明天有一场面试。' },
        { translation: '我明天有一场面试。' },
      ]);
      assert.equal(
        f.models.requests.filter((r) => r.body.messages?.[0].content.includes('Translate the entire'))
          .length,
        1,
      );
      await fetch(f.url + '/api/personas/milo', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ voice: 'cedar' }),
      });
      const url = root + '/cards/' + user.messageId + '/audio';
      for (let i = 0; i < 2; i++)
        assert.equal(
          Buffer.from(await (await fetch(url, { method: 'POST' })).arrayBuffer())
            .subarray(0, 4)
            .toString(),
          'RIFF',
        );
      const spoken = f.models.requests.filter(
        (r) => r.path.endsWith('/audio/speech') && r.body.input === 'I have an interview tomorrow.',
      );
      assert.equal(spoken.length, 1);
      assert.equal(spoken[0].body.voice, 'marin');
      const next = await connect(f);
      const settings = await f.inbox.take('session.update');
      assert.ok(settings.session.instructions.includes('面试'));
      next.send({ type: 'session.end' });
      await next.events.take('session.ended');
      const other = await connect(f, 'native', 'iris');
      const otherSettings = await f.inbox.take('session.update');
      assert.ok(!otherSettings.session.instructions.includes('面试'));
      other.send({ type: 'session.end' });
      await other.events.take('session.ended');
    },
  );

test('interrupted summary is reclaimed after reopening SQLite without duplicating completed cards', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'voicemate-recover-'));
  const path = join(dir, 'history.db');
  try {
    const f = await fixture('', 'loopback', path);
    try {
      f.models.controls.pauseSummary = true;
      const db = f.handle.db;
      await db.start('old', 'milo', 'test', 'marin');
      await db.save({
        session: 'old',
        id: 'line',
        ordinal: 0,
        role: 'user',
        content: 'I have a 面试 tomorrow.',
        status: 'final',
      });
      await db.end('old', 'hangup');
      f.handle.learn.wake();
      await until(
        () => readReview(f, 'old'),
        (r) => r.cards.length === 1 && r.jobs.some((j) => j.kind === 'summary' && j.state === 'running'),
      );
    } finally {
      await f.close();
    }
    const next = await fixture('', 'loopback', path);
    try {
      const result = await until(
        () => readReview(next, 'old'),
        (r) => r.jobs.every((j) => j.state === 'completed'),
      );
      assert.equal(result.cards.length, 1);
      assert.deepEqual(result.points, ['Interview tomorrow']);
      assert.equal(
        next.models.requests.filter((r) => r.body.messages?.[0].content.includes('nativeExpression'))
          .length,
        0,
      );
    } finally {
      await next.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('authenticated settings redact credentials, bind them to the configured endpoint, and archive personas', async (t) => {
  const f = await fixture('pass');
  t.after(() => f.close());
  const url = f.url + '/api';
  assert.equal((await fetch(url + '/settings')).status, 401);
  const { token } = await (
    await fetch(url + '/auth', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: 'pass' }),
    })
  ).json();
  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' };
  const patch = (body: object) =>
    fetch(url + '/settings', { method: 'PATCH', headers, body: JSON.stringify(body) });
  const a = await (await patch({ review: { apiKey: 'fixture-sensitive', model: 'review-mock' } })).json();
  assert.equal(a.review.hasKey, true);
  assert.ok(!JSON.stringify(a).includes('fixture-sensitive'));
  assert.ok(!JSON.stringify(await f.handle.db.settings()).includes('fixture-sensitive'));
  const b = await (await patch({ review: { baseUrl: 'http://localhost:11111/v1' } })).json();
  assert.equal(b.review.hasKey, false);
  const { id, ...base } = (await (await fetch(url + '/personas', { headers })).json())[0];
  const created = await (
    await fetch(url + '/personas', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...base, name: 'Test' }),
    })
  ).json();
  assert.equal((await fetch(url + '/personas/' + created.id, { method: 'DELETE', headers })).status, 204);
  assert.equal((await fetch(url + '/personas/' + created.id, { headers })).status, 404);
});

test('Edge speech adapter decodes 24 kHz MP3 frames and closes the upstream connection', async (t) => {
  const { MsEdgeTTS } = await import('msedge-tts');
  const { Readable } = await import('node:stream');
  const { synthesize } = await import('../packages/voice-engine/src/services.ts');
  const frame = Buffer.alloc(144);
  // A valid, silent MPEG-2 Layer III frame, 48 kb/s, 24 kHz mono.
  frame.set([0xff, 0xf3, 0x64, 0xc0]);
  const metadata = t.mock.method(MsEdgeTTS.prototype, 'setMetadata', async () => {});
  const stream = t.mock.method(MsEdgeTTS.prototype, 'toStream', () => ({
    audioStream: Readable.from(Array(8).fill(frame)),
  }));
  const close = t.mock.method(MsEdgeTTS.prototype, 'close', () => {});
  const pcm = await synthesize(
    { apiKey: '', baseUrl: '', model: '' },
    { provider: 'edge', voice: 'en-US-GuyNeural', model: '', baseUrl: '' },
    'I <3 tea & toast.',
    new AbortController().signal,
  );
  assert.equal(metadata.mock.calls[0].arguments[0], 'en-US-GuyNeural');
  assert.equal(stream.mock.calls[0].arguments[0], 'I &lt;3 tea &amp; toast.');
  assert.equal(pcm.length, 4608 * 2);
  assert.equal(close.mock.callCount(), 1);
});

test('cascade preserves sentence order and cannot replay cancelled in-flight TTS', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  f.models.controls.delayFirstSpeech = true;
  const a = await connect(f, 'cascade');
  const first = await a.events.take('audio.chunk'),
    second = await a.events.take('audio.chunk');
  assert.deepEqual(
    [first, second].map((e) => [e.seq, Buffer.from(e.chunk, 'base64')[0]]),
    [
      [0, 1],
      [1, 2],
    ],
  );
  a.send({ type: 'session.end' });
  await a.events.take('session.ended');

  const b = await connect(f, 'cascade');
  const reply = await b.events.take('state.changed', (e) => !!e.messageId);
  b.send({ type: 'control.interrupt', messageId: reply.messageId, playedMs: 0 });
  await b.events.take('transcript', (e) => e.interrupted === true);
  await new Promise((r) => setTimeout(r, 230));
  assert.equal(
    b.events.events.some((e) => e.type === 'audio.chunk' && e.messageId === reply.messageId),
    false,
  );
  b.send({ type: 'session.end' });
  await b.events.take('session.ended');
});

test('contact memory edits replace earlier notes, preserve later calls and reject stale saves atomically', async (t) => {
  const f = await fixture('contact-token');
  t.after(() => f.close());
  const db = f.handle.db,
    endpoint = f.url + '/api/personas/milo/profile';
  const headers = { Authorization: 'Bearer contact-token', 'Content-Type': 'application/json' };
  assert.equal((await fetch(endpoint)).status, 401);
  async function conversation(id: string, text: string) {
    await db.start(id, 'milo', 'test', 'marin');
    await db.save({ session: id, id: 'line', ordinal: 0, role: 'user', content: text, status: 'final' });
    await db.end(id, 'hangup');
  }
  async function update(memory: { through: number; revision: number }, notes: string, name: string) {
    return fetch(endpoint, {
      method: 'PATCH',
      headers,
      body: JSON.stringify({
        persona: { name },
        memory: { through: memory.through, revision: memory.revision, notes },
      }),
    });
  }
  await conversation('first-contact', 'obsolete memory');
  const first = await (await fetch(endpoint, { headers })).json();
  assert.deepEqual(first.memory.notes, ['obsolete memory']);
  await conversation('second-contact', 'new conversation');
  assert.equal((await update(first.memory, 'loves jazz', 'Milo Lee')).status, 200);
  const edited = await (await fetch(endpoint, { headers })).json();
  assert.deepEqual(edited.memory.notes, ['loves jazz', 'new conversation']);
  assert.equal((await update(first.memory, 'stale notes', 'Wrong name')).status, 409);
  assert.equal((await db.persona('milo'))?.name, 'Milo Lee');
  assert.deepEqual(await db.memory('iris'), []);
  const call = await connect(f, 'native', 'milo', 'contact-token');
  const session = await f.inbox.take('session.update');
  assert.match(session.session.instructions, /loves jazz/);
  assert.doesNotMatch(session.session.instructions, /obsolete memory/);
  call.send({ type: 'session.end' });
  await call.events.take('session.ended');
  assert.equal((await update(edited.memory, '', 'Milo Lee')).status, 200);
  assert.deepEqual(await db.memory('milo'), []);
  assert.equal((await db.read('first-contact'))?.messages[0].content, 'obsolete memory');
  await conversation('third-contact', 'new memory after clearing');
  assert.deepEqual(await db.memory('milo'), ['new memory after clearing']);
});
