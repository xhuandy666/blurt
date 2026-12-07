import assert from 'node:assert/strict';
import { once } from 'node:events';
import { DatabaseSync } from 'node:sqlite';
import { openStore } from '../packages/db/src/index.ts';
import { defaultPersonas } from '../packages/persona/src/index.ts';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import WebSocket from 'ws';
import { audioConfig, realtimePacing, type CallSnapshot } from '../packages/shared/src/index.ts';
import { fixture, Inbox } from './fixture.ts';

type Fixture = Awaited<ReturnType<typeof fixture>>;
async function socket(url: string) {
  const ws = new WebSocket(url),
    events = new Inbox();
  ws.on('message', (data) => events.events.push(JSON.parse(data.toString())));
  await once(ws, 'open');
  return { ws, events, send: (e: object) => ws.send(JSON.stringify(e)) };
}
async function dial(f: Fixture, personaId: string) {
  const c = await socket(f.ws);
  c.send({ type: 'session.start', personaId, audioConfig, supportsHintReceipts: true });
  const { sessionId: id } = await c.events.take('session.ready');
  const config = (await f.inbox.take('session.update')).session;
  const opening = (await f.inbox.take('response.create')).response.instructions;
  return { ...c, id: String(id), config, opening };
}
async function hangup(c: Awaited<ReturnType<typeof dial>>) {
  c.send({ type: 'session.end' });
  await c.events.take('session.ended');
}
async function poll<T>(read: () => Promise<T>, done: (value: T) => boolean) {
  for (let i = 0; i < 200; i++) {
    const v = await read();
    if (done(v)) return v;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw Error('Expected state was never reached');
}
async function review(f: Fixture, id: string, state: 'completed' | 'failed' = 'completed') {
  return poll(
    () => f.handle.db.reviewParts(id),
    (r) =>
      r.jobs.find((j) => j.kind === 'summary')?.state === state &&
      r.jobs.find((j) => j.kind === 'review')?.state === 'completed',
  );
}
async function begin(f: Fixture, personaId: string, id: string) {
  const profile = await f.handle.db.profile(personaId);
  assert.ok(profile);
  const snapshot: CallSnapshot = {
    persona: profile.persona,
    mode: 'native',
    speech: { provider: 'openai', voice: 'marin', model: 'fixture', baseUrl: 'https://fixture.invalid' },
    memoryRevision: profile.generation,
    expressionReceipts: true,
    promptVersion: 'fixture',
  };
  await f.handle.db.start(id, personaId, 'fixture', 'marin', snapshot);
}
async function words(f: Fixture, session: string, content: string, id = 'user', ordinal = 0, role = 'user') {
  await f.handle.db.save({ session, id, ordinal, role, content, status: 'final' });
}
async function settle(f: Fixture, id: string, eligible = false) {
  await f.handle.db.end(id, 'hangup', eligible);
  f.handle.learn.wake();
}
const retry = (f: Fixture, id: string) =>
  fetch(f.url + '/api/sessions/' + id + '/jobs/summary/retry', { method: 'POST' });

test('line check uses authenticated isolated audio and neither consumes a first call nor permits concurrent dialing', async (t) => {
  const f = await fixture('fixture-token');
  t.after(() => f.close());
  const denied = await socket(f.ws.replace('/call', '/diagnostics'));
  denied.send({ type: 'authorize', token: 'wrong' });
  await denied.events.take('error');
  const check = await socket(f.ws.replace('/call', '/diagnostics'));
  check.send({ type: 'authorize', token: 'fixture-token' });
  await check.events.take('authorized');
  const busy = await socket(f.ws);
  busy.send({ type: 'session.start', token: 'fixture-token', personaId: 'milo', audioConfig });
  assert.match((await busy.events.take('error')).message, /试音/);
  check.send({ type: 'listen' });
  await check.events.take('ready');
  await f.inbox.take('response.create');
  f.greeting();
  await check.events.take('chunk');
  f.send({ type: 'response.output_audio.done', response_id: 'reply-1' });
  await check.events.take('done');
  const closed = once(check.ws, 'close');
  check.send({ type: 'played' });
  await closed;
  assert.equal(await f.handle.db.hasEffectiveCall(), false);
  assert.deepEqual(await f.handle.db.history(null, Number.MAX_SAFE_INTEGER), []);
  assert.equal((await f.handle.db.profile('milo'))?.items?.length, 0);
});

test('slow and natural pace, mixed speech, unfinished thought and a blank lifeline retain the active turn', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  for (const pace of ['relaxed', 'natural'] as const) {
    await f.handle.db.patchPersona('milo', { pace });
    const c = await dial(f, 'milo');
    assert.equal(
      c.config.audio.input.turn_detection.silence_duration_ms,
      realtimePacing[pace].silence_duration_ms,
    );
    assert.match(c.config.instructions, /unfinished thought wait/);
    assert.match(c.config.instructions, /mixed with Mandarin/);
    assert.doesNotMatch(c.opening.split('\n').at(-1), /Chinese|Mandarin|mixing|bilingual/i);
    assert.equal(c.config.audio.input.turn_detection.silence_duration_ms, 410);
    assert.equal(c.config.audio.input.turn_detection.prefix_padding_ms, 300);
    assert.equal(c.config.audio.input.turn_detection.threshold, 0.5);
    f.send({ type: 'input_audio_buffer.speech_started', item_id: 'turn' });
    f.send({
      type: 'conversation.item.input_audio_transcription.delta',
      item_id: 'turn',
      delta: 'I went to the… uh…',
    });
    await c.events.take('transcript', (e) => e.text?.includes('uh'));
    c.send({ type: 'lifeline.request', requestId: 'help', turnId: 'turn' });
    const hints = await c.events.take('lifeline.suggestions');
    const request = f.models.requests
      .filter((r) => r.body.messages?.[0].content.includes('Help a Chinese'))
      .at(-1);
    assert.equal(JSON.parse(request!.body.messages[1].content).userPartialUtterance, 'I went to the… uh…');
    assert.match(hints.suggestions[0].targetText, /___/);
    assert.equal(hints.suggestions[1].type, 'bounce');
    f.send({
      type: 'conversation.item.input_audio_transcription.completed',
      item_id: 'turn',
      transcript: 'My boss is 太卷了 today.',
    });
    await c.events.take('transcript', (e) => e.final);
    await hangup(c);
    assert.equal((await f.handle.db.read(c.id))?.messages[0].content, 'My boss is 太卷了 today.');
  }
});

test('existing default voices follow their portraits once and preserve customized voices', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'blurt-voice-'));
  const path = join(dir, 'db');
  const db = await openStore(path);
  try {
    await db.seed(defaultPersonas);
    const old = new DatabaseSync(path);
    try {
      old.exec(`DELETE FROM blurt_migrations WHERE name='portrait-voices-v2';
        UPDATE personas SET body=json_set(body,'$.voice','marin','$.edgeVoice','en-US-JennyNeural') WHERE id='milo';
        UPDATE personas SET body=json_set(body,'$.voice','echo') WHERE id='tom';`);
    } finally {
      old.close();
    }
    await db.seed(defaultPersonas);
    assert.equal((await db.persona('milo'))?.voice, 'cedar');
    assert.equal((await db.persona('milo'))?.edgeVoice, defaultPersonas[0].edgeVoice);
    assert.equal((await db.persona('tom'))?.voice, 'echo');
    await db.patchPersona('milo', { voice: 'marin' });
    await db.seed(defaultPersonas);
    assert.equal((await db.persona('milo'))?.voice, 'marin');
  } finally {
    db.close();
    await rm(dir, { recursive: true, force: true });
  }
});

test('expression cards keep valid turns, tolerate duplicate nominations and repair a malformed response once', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const candidate = {
    messageId: 'source',
    category: 'gap_fill',
    focusPhrase: 'interview',
    nativeExpression: 'I have an interview tomorrow.',
    explanation: '说到面试时可以用 interview。',
    genericContextZh: '谈到面试安排',
    genericContextEn: 'discussing an interview',
  };
  let requests = 0;
  f.models.custom.answer = (prompt) => {
    if (!prompt.includes('nativeExpression')) return;
    requests++;
    if (requests === 1) return { cards: [{ ...candidate, messageId: 'unknown' }] };
    return { cards: [null, { ...candidate, focusPhrase: 'nonexistent' }, candidate, candidate] };
  };
  await begin(f, 'milo', 'repair');
  await words(f, 'repair', 'I have a 面试 tomorrow.', 'source');
  await settle(f, 'repair', true);
  const result = await review(f, 'repair');
  assert.equal(requests, 2);
  assert.equal(result.cards.length, 1);
  assert.equal(result.cards[0].messageId, 'source');
  assert.equal(result.cards[0].originalText, 'I have a 面试 tomorrow.');
});

test('Andy to Tom passes only generic language to both upstream prompts and credits actual user speech', async (t) => {
  const f = await fixture('', 'loopback', undefined, true);
  t.after(() => f.close());
  const db = f.handle.db,
    privateFact = 'At Orchid Gym with Andy, I almost gave up.';
  f.models.custom.answer = (prompt, turns) => {
    if (!prompt.includes('nativeExpression')) return;
    const source = turns.find((line: any) => line.original === privateFact);
    return {
      cards: source
        ? [
            {
              messageId: source.messageId,
              originalText: privateFact,
              category: 'natural_upgrade',
              focusPhrase: 'give up',
              contextKey: 'persistence',
              transferable: true,
              nativeExpression: 'I was ready to give up.',
              genericContextZh: '一度想放弃',
              genericContextEn: 'considering stopping',
              explanation: '当时想放弃。',
            },
          ]
        : [],
      reusedSavedExpressions: turns
        .filter((line: any) => line.original.includes('gave up') && line.eligibleSavedExpressions.length)
        .map((line: any) => ({
          messageId: line.messageId,
          expressionId: line.eligibleSavedExpressions[0].id,
        })),
    };
  };
  await begin(f, 'andy', 'gym');
  await words(f, 'gym', privateFact);
  await settle(f, 'gym', true);
  await review(f, 'gym');
  const asset = await db.saveExpression('gym', 'user');
  assert.ok(asset);
  await db.optIntoExpressions(true);
  const tom = await dial(f, 'tom');
  assert.match(tom.config.instructions, /give up/);
  assert.match(tom.config.instructions, /Never introduce a topic/);
  tom.send({ type: 'lifeline.request', requestId: 'help', turnId: 'opening' });
  await tom.events.take('lifeline.suggestions');
  const request = f.models.requests
    .filter((r) => r.body.messages?.[0].content.includes('Help a Chinese'))
    .at(-1)!;
  const input = JSON.parse(request.body.messages[1].content);
  assert.equal(input.activeSavedExpressions[0].phrase, 'give up');
  assert.doesNotMatch(JSON.stringify([tom.config, tom.opening, input]), /orchid|健身|Andy|I almost gave up/i);
  await hangup(tom);
  for (const [id, text, assisted] of [
    ['free', 'I gave up halfway through the book.', false],
    ['help', 'I gave up after chapter two.', true],
    ['cooking', 'I like cooking rice.', false],
  ] as const) {
    await begin(f, 'tom', id);
    await words(f, id, text);
    if (assisted) {
      const option = { targetText: 'I gave up ___.', nativeHint: '后来呢', matchedSavedExpressionId: asset };
      await db.showHints(id, 'h', 'opening', [option]);
      await db.attachHints(id, 'h', 'user');
    }
    await words(f, id, 'Sometimes I give up.', 'partner', 1, 'assistant');
    await settle(f, id, true);
    const result = await review(f, id);
    assert.deepEqual(
      result.hits?.map((h) => [h.messageId, h.mode]),
      id === 'cooking' ? [] : [['user', assisted ? 'lifebuoy_assisted' : 'spontaneous']],
    );
    assert.equal(result.cards.length, 0);
  }
  assert.equal(await db.deleteSession('gym'), 'deleted');
  const book = await db.expressionBook();
  assert.equal(book.items[0].phrase, 'give up');
  assert.deepEqual(book.items[0].sources, []);
  const md = await (await fetch(f.url + '/api/expressions/export?originals=1')).text();
  assert.match(md, /give up/);
  assert.doesNotMatch(md, /Orchid|Andy|Gym/i);
});

test('deleting a call reattributes a shared memory, removes sole evidence and preserves a user edit', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const db = f.handle.db;
  f.models.custom.answer = (prompt, input) => {
    if (!prompt.includes('understoodEchoZh')) return;
    return {
      points: [],
      understoodEchoZh: '记得你的近况。',
      nextMicroStatusZh: input.statusPool[0],
      candidates: input.pairs.map((p: any) => ({
        contentZh: p.original,
        contentEn: p.original,
        sourceMessageId: p.messageId,
        kind: 'stable',
        sensitivity: 'normal',
        topic: p.messageId,
        aliases: [p.messageId],
        relatedIds: [],
        expiresOn: null,
      })),
    };
  };
  await begin(f, 'iris', 'older');
  await words(f, 'older', 'First shared fact', 'shared');
  await settle(f, 'older');
  await review(f, 'older');
  await begin(f, 'iris', 'newer');
  await words(f, 'newer', 'Second shared fact', 'shared');
  await words(f, 'newer', 'Only this call', 'single', 1);
  await words(f, 'newer', 'Change this fact', 'edited', 2);
  await settle(f, 'newer');
  await review(f, 'newer');
  const profile = (await db.profile('iris'))!;
  const edited = profile.items!.find((i) => i.topic === 'edited')!;
  await db.mutateMemory('iris', {
    action: 'edit',
    id: edited.id,
    revision: profile.memory.revision,
    contentZh: '我的手动修改',
    kind: 'stable',
    sensitivity: 'respond_only',
  });
  const url = f.url + '/api/sessions/newer';
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(url, { method: 'DELETE' })).status, 204);
  assert.equal((await fetch(url + '/review')).status, 404);
  const items = (await db.profile('iris'))!.items!;
  assert.deepEqual(items.map((i) => i.contentZh).sort(), ['First shared fact', '我的手动修改'].sort());
  assert.equal(items.find((i) => i.topic === 'shared')?.sourceSession, 'older');
  assert.equal(items.find((i) => i.manual)?.sourceSession, null);
});

test('accidental dial and an effective short answer produce distinct, idempotent contact outcomes', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const db = f.handle.db;
  await begin(f, 'andy', 'short');
  await words(f, 'short', 'Tea.');
  await settle(f, 'short');
  assert.equal((await db.persona('andy'))?.status, 'directory');
  await begin(f, 'andy', 'heard');
  await words(f, 'heard', 'Tea.');
  await settle(f, 'heard', true);
  const promotion = await db.promotion('heard');
  assert.ok(promotion);
  await db.end('heard', 'disconnect', true);
  assert.equal((await db.persona('andy'))?.status, 'contact');
  assert.deepEqual(await db.promotion('heard'), promotion);
  await db.moveBack('andy', { revision: promotion.revision, promotionSession: 'heard' });
  assert.equal((await db.persona('andy'))?.status, 'directory');
});

test('three old summaries remain readable after muting, but none can feed the next call', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const db = f.handle.db;
  const subject = 'OrchidInterview42';
  await db.mutateMemory('milo', {
    action: 'add',
    contentZh: subject,
    kind: 'ongoing',
    sensitivity: 'respond_only',
    revision: 0,
  });
  f.models.custom.answer = (prompt, input) =>
    prompt.includes('understoodEchoZh')
      ? { points: [subject], understoodEchoZh: '聊到了面试。', nextMicroStatusZh: input.statusPool[0] }
      : undefined;
  for (const id of ['day-one', 'day-two', 'day-three']) {
    await begin(f, 'milo', id);
    await words(f, id, subject);
    await settle(f, id, true);
    await review(f, id);
  }
  const p = (await db.profile('milo'))!;
  await db.mutateMemory('milo', { action: 'mute', id: p.items![0].id, revision: p.memory.revision });
  const c = await dial(f, 'milo');
  assert.ok(!JSON.stringify([c.config, c.opening]).includes(subject));
  await hangup(c);
  for (const id of ['day-one', 'day-two', 'day-three'])
    assert.deepEqual((await db.reviewParts(id)).points, [subject]);
});

test('hanging up mid-playback retains an incomplete line even after upstream transcript completion', async (t) => {
  const f = await fixture();
  t.after(() => f.close());
  const c = await dial(f, 'milo');
  f.greeting(2);
  await c.events.take('audio.chunk');
  await c.events.take('transcript', (e) => e.final && e.role === 'assistant');
  c.send({ type: 'control.interrupt', messageId: 'reply-1', playedMs: 120 });
  await hangup(c);
  const [line] = (await f.handle.db.read(c.id))!.messages;
  assert.equal(line.status, 'incomplete');
  assert.equal(line.content, '');
});

test('partial summary survives restart and retries only the missing status', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'blurt-partial-')),
    path = join(dir, 'test.db');
  try {
    const f = await fixture('', 'loopback', path);
    try {
      f.models.controls.invalidStatus = true;
      await begin(f, 'milo', 'partial');
      await words(f, 'partial', 'I have a 面试 tomorrow.');
      await settle(f, 'partial');
      const first = await review(f, 'partial', 'failed');
      assert.ok(first.understoodEchoZh);
      assert.equal(first.jobs.find((j) => j.kind === 'summary')?.missing, 'microStatus');
      f.models.controls.pauseStatus = true;
      assert.equal((await retry(f, 'partial')).status, 202);
      await poll(
        () => Promise.resolve(f.models.requests),
        (rs) => rs.some((r) => r.body.messages?.[0].content.startsWith('Select one line')),
      );
      assert.equal((await retry(f, 'partial')).status, 409);
    } finally {
      await f.close();
    }
    const next = await fixture('', 'loopback', path);
    try {
      const result = await review(next, 'partial');
      assert.equal(result.understoodEchoZh, '你说明天有一场面试。');
      assert.equal(result.cards.length, 1);
      const requests = next.models.requests.filter((r) => r.body.messages);
      assert.equal(requests.length, 1);
      assert.deepEqual(Object.keys(JSON.parse(requests[0].body.messages[1].content)), ['statusPool']);
      assert.equal(
        (await next.handle.db.persona('milo'))?.microStatus,
        (await next.handle.db.persona('milo'))?.statusPool?.at(-1),
      );
    } finally {
      await next.close();
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('muting a topic or deleting the call while a micro-status retry is running fences its late write', async (t) => {
  for (const action of ['mute', 'delete'] as const) {
    const f = await fixture();
    t.after(() => f.close());
    const db = f.handle.db;
    await db.mutateMemory('milo', {
      action: 'add',
      contentZh: '家人争吵',
      kind: 'ongoing',
      sensitivity: 'respond_only',
      revision: 0,
    });
    f.models.controls.invalidStatus = true;
    await begin(f, 'milo', 'late');
    await words(f, 'late', 'I have a 面试 tomorrow.');
    await settle(f, 'late');
    await review(f, 'late', 'failed');
    const profile = (await db.profile('milo'))!;
    const before = await dial(f, 'milo');
    assert.match(before.config.instructions, /家人争吵/);
    assert.doesNotMatch(before.opening.split('\n').at(-1)!, /家人争吵/);
    await hangup(before);
    let started!: () => void, complete!: () => void;
    const pending = new Promise<void>((r) => {
      started = r;
    });
    const gate = new Promise<void>((r) => {
      complete = r;
    });
    f.models.custom.answer = async (prompt, input) => {
      if (!prompt.startsWith('Select one line')) return;
      started();
      await gate;
      return { nextMicroStatusZh: input.statusPool.at(-1) };
    };
    assert.equal((await retry(f, 'late')).status, 202);
    await pending;
    try {
      if (action === 'mute')
        await db.mutateMemory('milo', {
          action: 'mute',
          id: profile.items![0].id,
          revision: profile.memory.revision,
        });
      else assert.equal(await db.deleteSession('late'), 'deleted');
    } finally {
      complete();
    }
    if (action === 'mute') {
      const r = await review(f, 'late');
      assert.ok(r.understoodEchoZh);
      assert.equal((await db.persona('milo'))?.microStatus, profile.persona.statusPool?.[0]);
      const next = await dial(f, 'milo');
      assert.doesNotMatch(next.config.instructions, /家人争吵/);
      await hangup(next);
    } else {
      await f.handle.learn.close();
      assert.equal(await db.read('late'), undefined);
      assert.deepEqual((await db.reviewParts('late')).jobs, []);
    }
  }
});
