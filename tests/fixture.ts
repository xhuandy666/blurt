import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { AddressInfo } from 'node:net';
import WebSocket, { WebSocketServer } from 'ws';
import { startGateway } from '../apps/server/src/gateway.ts';

import { modelFixture } from './model-fixture.ts';

export class Inbox {
  events: Record<string, any>[] = [];
  async take(type: string, check = (_: Record<string, any>) => true) {
    const until = Date.now() + 7000;
    while (Date.now() < until) {
      const i = this.events.findIndex((e) => e.type === type && check(e));
      if (i !== -1) return this.events.splice(i, 1)[0];
      await new Promise((r) => setTimeout(r, 10));
    }
    throw Error(
      'Timed out waiting for ' +
        type +
        '. Observed ' +
        this.events
          .map((e) => e.type)
          .slice(-8)
          .join(', '),
    );
  }
}
export async function fixture(
  accessToken = '',
  apiKey = 'fixture-no-real-key',
  dbPath?: string,
  expressionTrial = false,
) {
  const temp = await mkdtemp(join(tmpdir(), 'voicemate-'));
  const upstream = new WebSocketServer({ host: '127.0.0.1', port: 0 });
  await once(upstream, 'listening');
  const inbox = new Inbox();
  let remote: WebSocket;
  upstream.on('connection', (ws) => {
    remote = ws;
    ws.on('message', (raw) => {
      const e = JSON.parse(raw.toString());
      if (e.type !== 'input_audio_buffer.append' || !inbox.events.some((m) => m.type === e.type))
        inbox.events.push(e);
      if (e.type === 'session.update') ws.send(JSON.stringify({ type: 'session.updated' }));
    });
  });
  const models = await modelFixture(apiKey);
  const handle = await startGateway({
    services: models.services,
    expressionTrial,
    host: '127.0.0.1',
    port: 0,
    webRoot: 'apps/mobile/dist',
    accessToken,
    dbPath: dbPath ?? join(temp, 'db'),
    upstream: 'ws://127.0.0.1:' + (upstream.address() as AddressInfo).port,
    config: () => ({
      apiKey,
      model: 'test',
      voice: 'marin',
      transcription: 'test-asr',
      instructions: 'test',
    }),
  });
  const port = (handle.server.address() as AddressInfo).port;
  const send = (e: object) => remote.send(JSON.stringify(e));
  return {
    url: 'http://127.0.0.1:' + port,
    ws: 'ws://127.0.0.1:' + port + '/api/call',
    inbox,
    models,
    handle,
    send,
    greeting(seconds = 1) {
      send({ type: 'response.created', response: { id: 'reply-1' } });
      send({ type: 'response.output_item.added', response_id: 'reply-1', item: { id: 'item-1' } });
      send({
        type: 'response.output_audio_transcript.done',
        response_id: 'reply-1',
        transcript: 'Hey! How was your day?',
      });
      const samples = new Int16Array(2400);
      samples.forEach((_, i) => {
        samples[i] = Math.round(600 * Math.sin((2 * Math.PI * 440 * i) / 24000));
      });
      for (let i = 0; i < seconds * 10; i++)
        send({
          type: 'response.output_audio.delta',
          response_id: 'reply-1',
          item_id: 'item-1',
          content_index: 0,
          delta: Buffer.from(samples.buffer).toString('base64'),
        });
    },
    async close() {
      for (const ws of handle.wss.clients) ws.terminate();
      for (const ws of upstream.clients) ws.terminate();
      await Promise.all([
        new Promise<void>((r) => upstream.close(() => r())),
        new Promise<void>((r) => handle.server.close(() => r())),
      ]);
      await new Promise((r) => setTimeout(r, 50));
      await handle.learn.close();
      await models.close();
      handle.db.close();
      await rm(temp, { force: true, recursive: true });
    },
  };
}
