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
  realtimePacing,
  type Suggestion,
} from '@voicemate/shared';
import {
  OpenAIRealtime,
  CascadeProvider,
  wav,
  synthesize,
  type VoiceProvider,
  type Hooks,
  type RealtimeConfig,
} from '@voicemate/voice-engine';
import { defaultPersonas, callInstructions, openingInstructions, promptVersion } from '@voicemate/persona';
import { settingsStore, defaultServices, serviceAvailable } from './settings.ts';
import { learningService } from './learning.ts';
import { apiRoutes } from './routes.ts';
import { diagnosticSocket } from './diagnostics.ts';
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
  expressionTrial?: boolean;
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
  const calls = new Map<
    string,
    { owner: WebSocket; end(): Promise<void>; flushPeek(message: string): Promise<void> | undefined }
  >();
  let active: WebSocket | undefined,
    auxBusy = false;
  function reserveAudio() {
    if (active || auxBusy) return;
    auxBusy = true;
    return () => {
      auxBusy = false;
    };
  }
  const { api, valid } = apiRoutes(
    db,
    settings,
    learn,
    authorized,
    async (id) => {
      await calls.get(id)?.end();
    },
    (id, message) => calls.get(id)?.flushPeek(message),
    async (p, voice, signal) => {
      const release = reserveAudio();
      if (!release) throw Error('busy');
      try {
        const services = await settings.get();
        const words = "Hey there. It's good to hear from you.";
        if (p.mode === 'cascade')
          return wav(
            await synthesize(
              services.tts,
              { provider: p.tts, voice, model: services.tts.model, baseUrl: services.tts.baseUrl },
              words,
              signal,
            ),
          );
        const native = services.native;
        if (!native.apiKey) throw Error('missing key');
        return await new Promise<Buffer>((resolve, reject) => {
          const chunks: Buffer[] = [];
          let bytes = 0;
          const fail = (message: string) => {
            stop();
            reject(Error(message));
          };
          const abort = () => fail('试听已结束');
          const stop = () => {
            signal.removeEventListener('abort', abort);
            provider.disconnect();
          };
          const provider = new OpenAIRealtime(
            {
              ...options.config(),
              apiKey: native.apiKey,
              model: native.model,
              voice,
              instructions: 'Read the supplied English greeting once, verbatim.',
              opening: words,
            },
            {
              ready() {},
              fail,
              event(e) {
                if (e.type === 'audio.chunk') {
                  const chunk = Buffer.from(e.chunk, 'base64');
                  bytes += chunk.length;
                  if (bytes > 48000 * 8) {
                    fail('试听过长');
                    return;
                  }
                  chunks.push(chunk);
                }
                if (e.type === 'audio.done') {
                  stop();
                  if (bytes) resolve(wav(Buffer.concat(chunks)));
                  else reject(Error('empty preview'));
                }
              },
            },
            options.upstream ?? native.baseUrl.replace(/^http/, 'ws').replace(/\/+$/, '') + '/realtime',
          );
          signal.throwIfAborted();
          signal.addEventListener('abort', abort, { once: true });
          provider.connect();
        });
      } finally {
        release();
      }
    },
    !!options.expressionTrial,
  );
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
  app.get('/expressions', shell);
  app.get('/contacts/:persona', shell);
  app.get('/call/:persona', shell);
  app.get('/review/:session', shell);
  app.get('/', (c) => c.text('请先运行 pnpm build 构建 Blurt 客户端。', 503));
  const transport = options.tls ? { createServer: createHttpsServer, serverOptions: options.tls } : {};
  const server = serve({ fetch: app.fetch, hostname: options.host, port: options.port, ...transport });
  const wss = new WebSocketServer({ noServer: true, maxPayload: 32768, perMessageDeflate: false });
  server.on('upgrade', (req, socket, head) => {
    try {
      const host = req.headers.host;
      const origin = req.headers.origin;
      if (
        !host ||
        (req.url !== '/api/call' && req.url !== '/api/diagnostics') ||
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
  wss.on('connection', (ws: WebSocket, req) => {
    if (req.url === '/api/diagnostics') {
      diagnosticSocket(
        ws,
        (token) => valid(token, new URL('http://' + req.headers.host).hostname),
        reserveAudio,
        async (hooks) => {
          const native = (await settings.get()).native;
          if (!native.apiKey) throw Error('missing key');
          return new OpenAIRealtime(
            {
              ...options.config(),
              model: native.model,
              apiKey: native.apiKey,
              instructions: 'Read a short audio line check once.',
              opening: 'Say only: Hey, can you hear me?',
            },
            hooks,
            options.upstream ?? native.baseUrl.replace(/^http/, 'ws').replace(/\/+$/, '') + '/realtime',
          );
        },
      );
      return;
    }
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
    const lines = new Map<string, { role: string; content: string; final: boolean }>();
    let turn = 'opening';
    type HintOffer = { request: string; turn: string; options: Suggestion[]; shown: boolean; user?: string };
    const offers = new Map<string, HintOffer>();
    let readyAt = 0,
      endedAt = 0,
      heard = false;
    const sentAudio = new Set<string>();
    let lastPlayed = '';
    let openingMemoryId: string | undefined;
    let hintRequest: AbortController | undefined;
    let requestingId = '';
    let writes = Promise.resolve();
    const ordinals = new Map<string, number>();
    const pendingUsers = new Set<string>();
    const checkpoints = new Map<string, ReturnType<typeof setTimeout>>();
    let dbError = false;
    const timer = setTimeout(() => fail('连接超时，请检查服务端和网络后重新拨号。'), 18000);
    let drain: ReturnType<typeof setTimeout> | undefined;
    let presenceTimer: ReturnType<typeof setTimeout> | undefined;
    function recordHearing() {
      if (heard) return;
      heard = true;
      enqueue(() => db.heard(id));
      const memoryId = openingMemoryId;
      if (memoryId) enqueue(() => db.cool(memoryId));
    }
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
      checkpoints.forEach(clearTimeout);
      checkpoints.clear();
      clearTimeout(presenceTimer);
      hintRequest?.abort();
      provider?.disconnect();
      await starting;
      for (const [messageId, line] of lines) {
        if (!line.final && line.content)
          enqueue(() =>
            db.save({
              session: id,
              id: messageId,
              ordinal: ordinals.get(messageId)!,
              role: line.role,
              content: line.content,
              status: 'incomplete',
            }),
          );
      }
      await writes;
      if (started) {
        try {
          await db.end(id, reason, heard && readyAt > 0 && (endedAt || performance.now()) - readyAt >= 3000);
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
      endedAt = performance.now();
      clearTimeout(presenceTimer);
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
      if (e.type === 'audio.chunk') sentAudio.add(e.messageId);
      if (e.type === 'transcript') {
        if (ending && (!pendingUsers.has(e.messageId) || e.role !== 'user')) return;
        const previous = lines.get(e.messageId);
        if (previous?.final && !e.interrupted && (!e.final || !e.text.trim())) return;
        const first = !ordinals.has(e.messageId);
        const toLink: HintOffer[] = [];
        if (first) {
          for (const offer of offers.values()) {
            if (offer.turn !== turn || offer.user) continue;
            if (e.role === 'user') {
              offer.user = e.messageId;
              toLink.push(offer);
            } else offers.delete(offer.request);
          }
          ordinals.set(e.messageId, ordinals.size);
          turn = e.messageId;
          hintRequest?.abort();
        }
        const interrupted = e.interrupted || (e.final && !e.text.trim());
        const content = interrupted && e.role === 'user' ? e.text.trim() || previous?.content || '' : e.text;
        const confirmed = e.final && !interrupted;
        lines.set(e.messageId, { role: e.role, content, final: confirmed });
        if (e.role === 'user') {
          if (e.final) pendingUsers.delete(e.messageId);
          else pendingUsers.add(e.messageId);
        }
        const ordinal = ordinals.get(e.messageId)!;
        const publish = { ...e, ...(interrupted ? { interrupted: true } : {}), text: content, ordinal };
        if (first || e.final || (!previous?.content && content)) {
          clearTimeout(checkpoints.get(e.messageId));
          checkpoints.delete(e.messageId);
          if (first && e.final) send({ ...publish, final: false });
          enqueue(async () => {
            await db.save({
              session: id,
              id: e.messageId,
              ordinal,
              role: e.role,
              content,
              status: confirmed ? 'final' : 'incomplete',
            });
            if (e.final) send(publish);
          });
          for (const offer of toLink) {
            enqueue(() => db.linkOffer(id, offer.request, e.messageId));
            if (offer.shown) enqueue(() => db.attachHints(id, offer.request, e.messageId));
          }
        } else if (!checkpoints.has(e.messageId)) {
          checkpoints.set(
            e.messageId,
            setTimeout(() => {
              checkpoints.delete(e.messageId);
              const line = lines.get(e.messageId);
              if (line && !line.final && !closed)
                enqueue(() =>
                  db.save({
                    session: id,
                    id: e.messageId,
                    ordinal,
                    role: e.role,
                    content: line.content,
                    status: 'incomplete',
                  }),
                );
            }, 250),
          );
        }
        if (!e.final) send(publish);
      } else if (!ending) send(e);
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
          const prior = e.previousSessionId ? calls.get(e.previousSessionId) : undefined;
          const previous = active && prior?.owner === active ? prior : undefined;
          if (started || (active && !previous) || auxBusy) {
            fail(auxBusy ? '正在试音，请结束后再拨号。' : '已有通话进行中，请先挂断。');
            return;
          }
          if (!valid(e.token ?? '', new URL('http://' + req.headers.host).hostname)) {
            fail('访问口令不正确。');
            return;
          }
          active = ws;
          starting = (async () => {
            if (previous) await previous.end();
            if (ending) return;
            const [profile, services, experienced] = await Promise.all([
              db.profile(e.personaId),
              settings.get(),
              db.hasEffectiveCall(),
            ]);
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
            const pace = p.pace ?? 'relaxed';
            const firstMilo = !experienced && p.id === 'milo';
            const stranger = p.status === 'directory' && !p.met;
            const opening = e.topicHint
              ? 'topic'
              : firstMilo
                ? 'first_milo'
                : stranger
                  ? 'stranger'
                  : 'familiar';
            const all = profile.items ?? [];
            const usable = all.filter(
              (m) =>
                !m.muted && (!m.expires || m.expires > Date.now()) && profile.callMemoryIds?.includes(m.id),
            );
            const follow =
              opening === 'familiar'
                ? usable.find((m) => m.kind === 'ongoing' && !m.cooled && m.sensitivity === 'normal')
                : undefined;
            const greeting = openingInstructions(
              opening,
              p.microStatus ?? '',
              e.topicHint,
              follow?.contentEn || follow?.contentZh,
            );
            openingMemoryId = follow?.id;
            const snapshot: CallSnapshot = {
              persona: { ...p, pace },
              mode,
              speech,
              promptVersion,
              opening,
              entryPoint: e.entryPoint ?? (p.status === 'directory' ? 'corner' : 'contacts'),
              hasTopic: !!e.topicHint,
              expressionReceipts: e.supportsHintReceipts === true,
              memoryRevision: profile.generation ?? 0,
              ...(mode === 'native'
                ? {
                    realtime: {
                      pace,
                      vad: realtimePacing[pace],
                      opening,
                    },
                  }
                : {}),
            };
            const model = services[mode === 'native' ? 'native' : 'chat'].model;
            await db.start(id, p.id, model, speech.voice, snapshot);
            started = true;
            const seeds = options.expressionTrial ? await db.expressionSuggestions(id, true) : [];
            const instructions = callInstructions(
              p,
              stranger
                ? []
                : [
                    ...usable
                      .filter((m) => m.id !== follow?.id)
                      .slice(0, 24)
                      .map((m) => m.contentEn || m.contentZh),
                    ...(profile.pendingNotes ?? []),
                  ],
              pace,
              stranger,
              seeds,
            );
            if (ending) return;
            calls.set(id, {
              owner: ws,
              end() {
                end('hangup');
                return finished;
              },
              flushPeek: (message) => (!ending && message === lastPlayed ? writes : undefined),
            });
            const hooks: Hooks = {
              ready() {
                if (ending) return;
                ready = true;
                readyAt = performance.now();
                enqueue(() => db.ready(id));
                presenceTimer = setTimeout(() => {
                  if (!ending) enqueue(() => db.lasted(id));
                }, 3000);
                clearTimeout(timer);
                send({
                  type: 'session.ready',
                  sessionId: id,
                  providerMode: mode,
                  audioConfig,
                  hintReceipts: true,
                  heartbeat: true,
                });
                console.info('Voice ready', {
                  session: id,
                  mode,
                  model,
                  voice: speech.voice,
                  pace: snapshot.realtime?.pace,
                  promptVersion,
                  connectMs: Math.round(performance.now() - startedAt),
                });
              },
              event,
              fail,
            };
            provider =
              mode === 'cascade'
                ? new CascadeProvider(services, speech, instructions, hooks, greeting)
                : new OpenAIRealtime(
                    {
                      ...config,
                      model,
                      apiKey: services.native.apiKey,
                      voice: speech.voice,
                      instructions,
                      opening: greeting,
                      pace,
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
        if (e.type === 'session.ping') {
          send({ type: 'session.pong' });
          return;
        }
        if (e.type === 'lifeline.shown') {
          const shown = offers.get(e.requestId);
          if (!shown || shown.shown || shown.request !== e.requestId || shown.turn !== e.turnId) return;
          shown.shown = true;
          enqueue(() => db.showHints(id, shown.request, shown.turn, shown.options));
          if (shown.user) enqueue(() => db.attachHints(id, shown.request, shown.user!));
          return;
        }
        if (e.type === 'lifeline.dismiss') {
          if (e.turnId === turn && e.requestId === requestingId) hintRequest?.abort();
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
          requestingId = e.requestId;
          const history: { role: string; content: string }[][] = [];
          for (const line of lines.values()) {
            if (!line.final || !line.content) continue;
            if (line.role === 'user' || !history.length) history.push([]);
            history.at(-1)!.push({ role: line.role, content: line.content });
          }
          const partialId = [...pendingUsers].at(-1);
          const partial = partialId ? (lines.get(partialId)?.content ?? '') : '';
          void learn
            .hints(
              id,
              persona.name + ' / ' + persona.relationship,
              history.slice(-6),
              partial,
              AbortSignal.any([request.signal, AbortSignal.timeout(6000)]),
            )
            .then((suggestions) => {
              if (ending || request.signal.aborted || turn !== e.turnId) return;
              const offer = {
                request: e.requestId,
                turn,
                options: suggestions,
                shown: false,
                user: pendingUsers.has(turn) ? turn : undefined,
              };
              offers.set(offer.request, offer);
              enqueue(() => db.offerHints(id, offer.request, suggestions, offer.user));
              send({ type: 'lifeline.suggestions', requestId: e.requestId, turnId: e.turnId, suggestions });
            })
            .catch(() => {
              if (!ending && !request.signal.aborted)
                send({
                  type: 'lifeline.error',
                  requestId: e.requestId,
                  turnId: e.turnId,
                  message: '暂时没想出参考句，直接夹中文说也可以。',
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
        } else if (e.type === 'control.interrupt') {
          if (sentAudio.has(e.messageId) && e.playedMs > 0) recordHearing();
          provider.interrupt(e.messageId, e.playedMs);
        } else if (e.type === 'playback.finished') {
          if (sentAudio.has(e.messageId)) {
            recordHearing();
            lastPlayed = e.messageId;
          }
          provider.playbackFinished(e.messageId);
        }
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
