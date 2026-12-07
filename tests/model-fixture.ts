import { createServer } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { scope, type Services } from '../packages/shared/src/index.ts';

// All model traffic in the integration suite terminates on loopback.
export async function modelFixture(apiKey: string) {
  const requests: { path: string; body: any }[] = [];
  const custom: { answer?: (prompt: string, input: any) => unknown } = {};
  const controls = {
    pauseSummary: false,
    failReview: false,
    delayFirstSpeech: false,
    invalidStatus: false,
    pauseStatus: false,
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(Buffer.from(c));
    const path = req.url!,
      raw = Buffer.concat(chunks);
    if (path.endsWith('/audio/transcriptions')) {
      requests.push({ path, body: raw });
      res.end(JSON.stringify({ text: 'I have a 面试 tomorrow.' }));
      return;
    }
    const body = JSON.parse(raw.toString());
    requests.push({ path, body });
    if (path.endsWith('/audio/speech')) {
      const first = body.input === 'Hey there!';
      if (first && controls.delayFirstSpeech) await new Promise((r) => setTimeout(r, 180));
      res.end(Buffer.alloc(4800, first ? 1 : 2));
      return;
    }
    if (body.stream) {
      res.writeHead(200, { 'Content-Type': 'text/event-stream' });
      for (const text of ['Hey there! ', 'How was your day?'])
        res.write('data: ' + JSON.stringify({ choices: [{ delta: { content: text } }] }) + '\n\n');
      res.end('data: [DONE]\n\n');
      return;
    }
    const prompt = body.messages[0].content;
    const override = await custom.answer?.(prompt, JSON.parse(body.messages[1].content));
    if (override !== undefined) {
      res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(override) } }] }));
      return;
    }
    let answer: unknown;
    if (prompt.includes('understoodEchoZh')) {
      if (controls.pauseSummary) return;
      const pool = JSON.parse(body.messages[1].content).statusPool;
      answer = {
        understoodEchoZh: '你说明天有一场面试。',
        points: ['Interview tomorrow'],
        nextMicroStatusZh: controls.invalidStatus ? 'invalid' : pool?.[0],
      };
    } else if (prompt.includes('nextMicroStatusZh')) {
      if (controls.pauseStatus) return;
      answer = { nextMicroStatusZh: JSON.parse(body.messages[1].content).statusPool.at(-1) };
    } else if (prompt.includes('nativeExpression')) {
      if (controls.failReview) {
        res.writeHead(503);
        res.end();
        return;
      }
      const pairs = JSON.parse(body.messages[1].content) as { messageId: string; original: string }[];
      answer = {
        reusedSavedExpressions: [],
        cards: pairs
          .filter((p) => p.original.includes('面试'))
          .map((p) => ({
            messageId: p.messageId,
            category: 'gap_fill',
            originalText: p.original,
            focusPhrase: 'interview',
            genericContextZh: '谈到面试安排',
            genericContextEn: 'talking about an interview',
            nativeExpression: 'I have an interview tomorrow.',
            explanation: '面试可以用 interview。',
          })),
      };
    } else if (prompt.includes('Translate')) answer = { translation: '我明天有一场面试。' };
    else
      answer = {
        options: [
          {
            type: 'answer',
            english: 'For me, it was ___.',
            cueZh: '说自己的感受',
            slotHintZh: '填中文也可以',
            matchedSavedExpressionId: null,
          },
          {
            type: 'bounce',
            english: 'What about you?',
            cueZh: '问问对方',
            slotHintZh: null,
            matchedSavedExpressionId: null,
          },
        ],
      };
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(answer) } }] }));
  }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  const baseUrl = 'http://127.0.0.1:' + (server.address() as AddressInfo).port + '/v1';
  const services = () =>
    Object.fromEntries(scope.options.map((k) => [k, { baseUrl, apiKey, model: 'test-' + k }])) as Services;
  return {
    services,
    requests,
    custom,
    controls,
    async close() {
      server.closeAllConnections();
      await new Promise<void>((r) => server.close(() => r()));
    },
  };
}
