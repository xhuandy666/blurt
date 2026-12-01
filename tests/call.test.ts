import { test } from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import WebSocket from 'ws';
import { fixture, Inbox } from './fixture.ts';
import { audioConfig } from '../packages/shared/src/index.ts';

test('greeting, ordered PCM, interruption after generation, late ASR and SQLite history', async (t) => {
  const f = await fixture('local-test');
  t.after(() => f.close());
  const ws = new WebSocket(f.ws);
  const events = new Inbox();
  ws.on('message', (raw) => events.events.push(JSON.parse(raw.toString())));
  await once(ws, 'open');
  const send = (e: object) => ws.send(JSON.stringify(e));
  send({ type: 'session.start', personaId: 'milo', token: 'local-test', audioConfig });
  const ready = await events.take('session.ready');
  const config = (await f.inbox.take('session.update')).session;
  assert.equal(config.audio.input.format.rate, 24000);
  assert.equal(config.audio.input.turn_detection.create_response, true);
  await f.inbox.take('response.create');
  f.greeting();
  assert.equal((await events.take('audio.chunk')).seq, 0);
  send({ type: 'audio.input', chunk: 'AAAAAA==' });
  assert.equal((await f.inbox.take('input_audio_buffer.append')).audio, 'AAAAAA==');
  f.send({ type: 'response.output_audio.done', response_id: 'reply-1' });
  f.send({ type: 'response.done', response: { id: 'reply-1', status: 'completed' } });
  f.send({ type: 'input_audio_buffer.speech_started', item_id: 'user-1' });
  await events.take('playback.clear');
  send({ type: 'control.interrupt', messageId: 'reply-1', playedMs: 160 });
  const trunc = await f.inbox.take('conversation.item.truncate');
  assert.equal(trunc.audio_end_ms, 160);
  assert.equal(trunc.item_id, 'item-1');
  assert.equal(
    f.inbox.events.some((e) => e.type === 'response.cancel'),
    false,
  );
  send({ type: 'session.end' });
  f.send({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'user-1',
    transcript: 'I have a 面试 tomorrow.',
  });
  await events.take('session.ended');
  const url = f.url + '/api/sessions/' + ready.sessionId;
  assert.equal((await fetch(url)).status, 401);
  const row = await (await fetch(url, { headers: { Authorization: 'Bearer local-test' } })).json();
  assert.equal(row.reason, 'hangup');
  assert.deepEqual(
    row.messages.map((m: any) => [m.role, m.content, m.status]),
    [
      ['assistant', '', 'incomplete'],
      ['user', 'I have a 面试 tomorrow.', 'final'],
    ],
  );
});

test('unconfigured service or invalid token explains the problem before opening an upstream session', async (t) => {
  for (const [key, token, message] of [
    ['', '', /OPENAI_API_KEY/],
    ['test', 'wrong', /口令/],
  ] as const) {
    const f = await fixture(key ? 'secret' : '', key);
    t.after(() => f.close());
    const ws = new WebSocket(f.ws);
    const events = new Inbox();
    ws.on('message', (raw) => events.events.push(JSON.parse(raw.toString())));
    await once(ws, 'open');
    ws.send(JSON.stringify({ type: 'session.start', token, personaId: 'milo', audioConfig }));
    assert.match((await events.take('error')).message, message);
    assert.equal(f.inbox.events.length, 0);
  }
});
