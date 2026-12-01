import { Hono } from 'hono';
import { serve } from '@hono/node-server';
import { serveStatic } from '@hono/node-server/serve-static';
import { WebSocket, WebSocketServer } from 'ws';
import { createServer as createHttpsServer } from 'node:https';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import {
  audioConfig,
  clientEvent,
  type ServerEvent,
  type Persona,
  type Services,
  type CallSnapshot,
} from '@voicemate/shared';
import {
  OpenAIRealtime,
  CascadeProvider,
  type VoiceProvider,
  type Hooks,
  type RealtimeConfig,
} from '@voicemate/voice-engine';
import { defaultPersonas, callInstructions } from '@voicemate/persona';
import { settingsStore, defaultServices, serviceAvailable } from './settings.ts';
import { learningService } from './learning.ts';
import { apiRoutes } from './routes.ts';
import { openStore } from '@voicemate/db';

type Options = {
  host: string;
  port: number;
  dbPath: string;
  webRoot: string;
  accessToken: string;
  tls?: { cert: Buffer; key: Buffer };
  config(): RealtimeConfig;
  services?: () => Services;
  upstream?: string; // Inject a loopback service in integration tests.
};
const loopback = (host: string) => ['localhost', '127.0.0.1', '[::1]', '::1'].includes(host);
function equal(a: string, b: string) {
  const first = Buffer.from(a),
    second = Buffer.from(b);
  return first.length === second.length && timingSafeEqual(first, second);
}

export async function startGateway(options: Options) {
  if (!loopback(options.host) && !options.accessToken)
    throw Error('局域网监听需要配置 VOICEMATE_ACCESS_TOKEN。');
  const db = await openStore(options.dbPath);
  const app = new Hono();
  const authorized = (token: string, host: string) =>
    options.accessToken ? equal(token, options.accessToken) : loopback(host);
  await db.seed(
    defaultPersonas.map((p) => ({ ...p, voice: p.id === 'milo' ? options.config().voice : p.voice })),
  );
  const settings = settingsStore(
    db,
    options.dbPath + '.key',
    options.services ?? (() => defaultServices(options.config())),
  );
  const learn = learningService(db, settings);
  const calls = new Map<string, () => Promise<void>>();
  const { api, valid } = apiRoutes(db, settings, learn, authorized, async (id) => {
    await calls.get(id)?.();
  });
  app.get('/api/health', async (c) => {
    const services = await settings.get();
    const native = Boolean(services.native.apiKey),
      both = serviceAvailable(services.asr) && serviceAvailable(services.chat);
    return c.json({
      configured: native,
      requiresToken: Boolean(options.accessToken),
      available: { native, cascadeEdge: both, cascadeOpenAI: both && serviceAvailable(services.tts) },
    });
  });
  app.route('/api', api);
  app.use('*', serveStatic({ root: options.webRoot }));
  const shell = serveStatic({ root: options.webRoot, rewriteRequestPath: () => '/index.html' });
  app.get('/settings', shell);
  app.get('/contacts/:persona', shell);
  app.get('/call/:persona', shell);
  app.get('/review/:session', shell);
  app.get('/', (c) => c.text('请先运行 pnpm build 构建 VoiceMate 客户端。', 503));
  const transport = options.tls ? { createServer: createHttpsServer, serverOptions: options.tls } : {};
  const server = serve({ fetch: app.fetch, hostname: options.host, port: options.port, ...transport });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32768, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    try {
      const host = req.headers.host;
      const origin = req.headers.origin;
      if (
        !host ||
        req.url !== '/api/call' ||
        (origin && new URL(origin).host !== host) ||
        (!options.accessToken && !loopback(new URL('http://' + host).hostname))
      ) {
        socket.destroy();
        return;
      }
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
    } catch {
      socket.destroy();
    }
  });
  learn.wake();
  server.once('close', () => void learn.close());
  let active: WebSocket | undefined;
  wss.on('connection', (ws: WebSocket, req) => {
    const id = randomUUID();
    const startedAt = performance.now();
    let alive = true;
    ws.on('pong', () => {
      alive = true;
    });
    const heartbeat = setInterval(() => {
      if (!alive) {
        ws.terminate();
        return;
      }
      alive = false;
      if (ws.readyState === WebSocket.OPEN) ws.ping();
    }, 15000);
    ws.once('close', () => clearInterval(heartbeat));
    let started = false,
      ready = false,
      ending = false,
      closed = false;
    let provider: VoiceProvider | undefined;
    let persona: Persona | undefined;
    let starting = Promise.resolve();
    let resolveEnd!: () => void;
    const finished = new Promise<void>((resolve) => {
      resolveEnd = resolve;
    });
    const lines = new Map<string, { role: string; content: string }>();
    let turn = 'opening',
      helpDelivered = false;
    let hintRequest: AbortController | undefined;
    let writes = Promise.resolve();
    const ordinals = new Map<string, number>();
    const pendingUsers = new Set<string>();
    let dbError = false;
    const timer = setTimeout(() => fail('连接超时，请检查服务端和网络后重新拨号。'), 18000);
    let drain: ReturnType<typeof setTimeout> | undefined;
    let reason = 'hangup';
    function send(e: ServerEvent) {
      if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(e));
    }
    function enqueue(fn: () => PromiseLike<unknown>) {
      writes = writes
        .then(async () => {
          await fn();
        })
        .catch(() => {
          dbError = true;
          fail('无法保存通话，请检查服务端数据目录。');
        });
    }
    async function finish() {
      if (closed) return;
      closed = true;
      ending = true;
      clearTimeout(timer);
      clearTimeout(drain);
      hintRequest?.abort();
      provider?.disconnect();
      await starting;
      await writes;
      if (started) {
        try {
          await db.end(id, reason);
          learn.wake();
        } catch {
          dbError = true;
        }
      }
      if (!dbError && started) send({ type: 'session.ended', sessionId: id });
      if (active === ws) active = undefined;
      calls.delete(id);
      resolveEnd();
      ws.close();
    }
    function end(why: string) {
      if (closed || ending) return;
      ending = true;
      reason = why;
      provider?.commitAudio?.('hangup-' + id);
      // A final ASR event can trail the last audio frame even after a local hangup.
      if (pendingUsers.size && ready) drain = setTimeout(() => void finish(), 1500);
      else void finish();
    }
    function fail(message: string) {
      if (closed) return;
      send({ type: 'error', message });
      reason = 'error';
      void finish();
    }
    function event(e: ServerEvent) {
      if (closed) return;
      if (e.type === 'transcript') {
        if (ending && (!pendingUsers.has(e.messageId) || e.role !== 'user')) return;
        const first = !ordinals.has(e.messageId);
        const usedHelp = first && e.role === 'user' && helpDelivered;
        if (first) {
          ordinals.set(e.messageId, ordinals.size);
          turn = e.messageId;
          hintRequest?.abort();
          helpDelivered = false;
        }
        if (e.final && !e.interrupted && e.text) lines.set(e.messageId, { role: e.role, content: e.text });
        if (e.interrupted) lines.delete(e.messageId);
        if (e.role === 'user') {
          if (e.final) pendingUsers.delete(e.messageId);
          else pendingUsers.add(e.messageId);
        }
        if (first || e.final) {
          const ordinal = ordinals.get(e.messageId)!;
          enqueue(() =>
            db.save({
              session: id,
              id: e.messageId,
              ordinal,
              role: e.role,
              content: e.text,
              status: e.interrupted ? 'incomplete' : e.final ? 'final' : 'incomplete',
            }),
          );
          if (usedHelp) enqueue(() => db.markHelp(id, e.messageId));
        }
      }
      if (!ending || e.type === 'transcript') send(e);
      if (ending && !pendingUsers.size) void finish();
    }
    ws.on('message', (raw, binary) => {
      if (ending) return;
      try {
        const parsed = binary ? null : clientEvent.safeParse(JSON.parse(raw.toString()));
        if (!parsed?.success) {
          fail('通话消息格式不正确。');
          return;
        }
        const e = parsed.data;
        if (e.type === 'session.end') {
          end('hangup');
          return;
        }
        if (e.type === 'session.start') {
          if (started || active) {
            fail('已有通话进行中，请先挂断。');
            return;
          }
          if (!valid(e.token ?? '', new URL('http://' + req.headers.host).hostname)) {
            fail('访问口令不正确。');
            return;
          }
          active = ws;
          starting = (async () => {
            const [profile, services] = await Promise.all([db.profile(e.personaId), settings.get()]);
            if (ending) return;
            if (!profile) {
              fail('找不到这个伙伴。');
              return;
            }
            const p = profile.persona;
            persona = p;
            const mode = e.mode ?? p.mode;
            const config = options.config();
            const tts = mode === 'native' ? 'openai' : p.tts;
            if (mode === 'native' && !services.native.apiKey) {
              fail('请先在服务端配置 OPENAI_API_KEY，再重新拨号。');
              return;
            }
            if (
              mode === 'cascade' &&
              (!serviceAvailable(services.asr) ||
                !serviceAvailable(services.chat) ||
                (tts === 'openai' && !serviceAvailable(services.tts)))
            ) {
              fail('请配置级联通话使用的 ASR、对话模型和 TTS 服务。');
              return;
            }
            const speech = {
              provider: tts,
              voice: tts === 'edge' ? p.edgeVoice : p.voice,
              model: services.tts.model,
              baseUrl: services.tts.baseUrl,
            };
            const snapshot: CallSnapshot = { persona: p, mode, speech };
            const model = services[mode === 'native' ? 'native' : 'chat'].model;
            const instructions = callInstructions(p, profile.memory.notes);
            await db.start(id, p.id, model, speech.voice, snapshot);
            started = true;
            if (ending) return;
            calls.set(id, () => {
              end('hangup');
              return finished;
            });
            const hooks: Hooks = {
              ready() {
                if (ending) return;
                ready = true;
                clearTimeout(timer);
                send({ type: 'session.ready', sessionId: id, providerMode: mode, audioConfig });
                console.info('Voice ready', {
                  session: id,
                  mode,
                  model,
                  voice: speech.voice,
                  connectMs: Math.round(performance.now() - startedAt),
                });
              },
              event,
              fail,
            };
            provider =
              mode === 'cascade'
                ? new CascadeProvider(services, speech, instructions, hooks)
                : new OpenAIRealtime(
                    {
                      ...config,
                      model,
                      apiKey: services.native.apiKey,
                      voice: speech.voice,
                      instructions,
                    },
                    hooks,
                    options.upstream ??
                      services.native.baseUrl.replace(/^http/, 'ws').replace(/\/+$/, '') + '/realtime',
                  );
            provider.connect();
          })().catch(() => fail('无法初始化通话，请检查服务配置。'));
          return;
        }
        if (!ready || !provider) {
          fail('通话尚未就绪。');
          return;
        }
        if (e.type === 'lifeline.request') {
          if (e.turnId !== turn || !persona) {
            send({
              type: 'lifeline.error',
              requestId: e.requestId,
              turnId: e.turnId,
              message: '话题已更新，请再点一次。',
            });
            return;
          }
          if (hintRequest && !hintRequest.signal.aborted) return;
          const request = (hintRequest = new AbortController());
          const ctx = [...ordinals.keys()].flatMap((k) => (lines.has(k) ? [lines.get(k)!] : [])).slice(-4);
          void learn
            .hints(persona.name + ' / ' + persona.relationship, ctx, request.signal)
            .then((suggestions) => {
              if (ending || request.signal.aborted || turn !== e.turnId) return;
              helpDelivered = true;
              send({ type: 'lifeline.suggestions', requestId: e.requestId, turnId: e.turnId, suggestions });
            })
            .catch(() => {
              if (!ending && !request.signal.aborted)
                send({
                  type: 'lifeline.error',
                  requestId: e.requestId,
                  turnId: e.turnId,
                  message: '暂时无法生成提示，可重试。',
                });
            })
            .finally(() => {
              if (hintRequest === request) hintRequest = undefined;
            });
          return;
        }
        if (e.type === 'audio.commit') {
          provider.commitAudio?.(e.turnId);
          return;
        }
        if (e.type === 'audio.input') {
          if (Buffer.byteLength(e.chunk, 'base64') % 2) {
            fail('PCM 音频帧长度无效。');
            return;
          }
          provider.pushAudio(e.chunk);
        } else if (e.type === 'control.interrupt') provider.interrupt(e.messageId, e.playedMs);
        else if (e.type === 'playback.finished') provider.playbackFinished(e.messageId);
      } catch {
        fail('通话消息处理失败。');
      }
    });
    ws.on('error', () => end('disconnect'));
    ws.on('close', () => end('disconnect'));
  });
  if (!server.listening)
    await new Promise<void>((resolve, reject) => {
      server.once('listening', resolve);
      server.once('error', reject);
    });
  return { server, db, wss, learn };
}
