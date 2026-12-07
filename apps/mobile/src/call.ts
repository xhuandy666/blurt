import {
  audioConfig,
  type ClientEvent,
  type DialOptions,
  type ServerEvent,
  type Suggestion,
} from '@voicemate/shared';
import { CallAudio } from './audio';

export type Phase = 'idle' | 'connecting' | 'thinking' | 'speaking' | 'listening' | 'ended';
type Hooks = {
  phase(p: Phase): void;
  transcript(e: Extract<ServerEvent, { type: 'transcript' }>): void;
  error(s: string): void;
  level(n: number): void;
  ready(session: string): void;
  hangingUp(): void;
  heardReply(id: string): void;
  help(items: Suggestion[], loading: boolean, error?: string, requestId?: string): void;
};
export class Call {
  private ws?: WebSocket;
  private audio?: CallAudio;
  audioOpened = false;
  private ready = false;
  private turn = 'opening';
  private seen = new Set<string>();
  private request?: string;
  private hintReceipts = false;
  private offered?: { id: string; turn: string; items: Suggestion[]; shown: boolean };
  private cascade = false;
  private ended = false;
  private released = false;
  private activeReply?: string;
  private cancelled = new Set<string>();
  private deadline?: ReturnType<typeof setTimeout>;
  private heartbeat?: ReturnType<typeof setInterval>;
  private lastEvent = 0;
  private started = performance.now();
  private measuredReply?: string;
  private firstPacketAt = 0;
  private endpointAt?: number;
  private lastVoiceAt?: number;
  private sequence = 0;
  constructor(
    private hooks: Hooks,
    private origin: string,
  ) {}
  async dial(
    token: string,
    personaId = 'milo',
    mode: 'native' | 'cascade' = 'native',
    options: DialOptions = {},
    previousSessionId?: string,
  ) {
    try {
      this.hooks.phase('connecting');
      this.audio = new CallAudio(
        (chunk) => {
          if (!this.ready || this.ended) return;
          if ((this.ws?.bufferedAmount ?? 0) > 240000) {
            this.fail('网络发送过慢，请重新拨号。');
            return;
          }
          this.send({ type: 'audio.input', chunk });
        },
        () => this.interrupt(),
        (id) => {
          if (id !== this.activeReply) return;
          this.send({ type: 'playback.finished', messageId: id });
          if (id === this.measuredReply) this.hooks.heardReply(id);
          this.activeReply = undefined;
          this.hooks.phase('listening');
        },
        (n) => {
          if (n >= 0.035) this.lastVoiceAt = performance.now();
          this.hooks.level(n);
        },
        (message) => this.fail(message),
        (id, at) => {
          if (id !== this.measuredReply) return;
          console.info('VoiceMate timing', {
            stage: 'playout_estimate',
            packetToPlayoutMs: Math.round(at - this.firstPacketAt),
          });
        },
      );
      await this.audio.open();
      this.audioOpened = true;
      if (this.ended) return;
      const ws = (this.ws = new WebSocket(this.origin.replace(/^http/, 'ws') + '/api/call'));
      this.deadline = setTimeout(() => this.fail('连接超时，请检查服务是否在线。'), 20000);
      ws.onopen = () =>
        this.send({
          type: 'session.start',
          personaId,
          mode,
          token,
          audioConfig,
          supportsHintReceipts: true,
          previousSessionId,
          ...options,
        });
      ws.onmessage = ({ data }) => {
        try {
          this.receive(JSON.parse(data));
        } catch {
          this.fail('收到无法播放的通话数据。');
        }
      };
      ws.onerror = () => this.fail('连接失败，请检查服务地址或网络。');
      ws.onclose = () => {
        if (!this.ended) this.fail('通话连接已断开，可以重新拨号。');
        this.release();
      };
    } catch (err) {
      if (this.ended) return;
      const e = err as Error;
      this.fail(
        e.name === 'NotAllowedError'
          ? '麦克风权限未开启。请允许此网站使用麦克风，再拨一次。'
          : e.name === 'NotFoundError'
            ? '未找到麦克风，请连接输入设备后重试。'
            : e.message || '音频设备初始化失败，请检查麦克风和扬声器后重拨。',
      );
    }
  }
  private send(e: ClientEvent) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(e));
  }
  private receive(e: ServerEvent) {
    if (this.released) return;
    this.lastEvent = performance.now();
    if (e.type === 'error') {
      this.fail(e.message);
      return;
    }
    if (e.type === 'transcript') {
      if (!this.seen.has(e.messageId)) {
        this.seen.add(e.messageId);
        this.turn = e.messageId;
        this.request = undefined;
        this.offered = undefined;
        this.hooks.help([], false);
      }
      this.hooks.transcript(e);
      return;
    }
    if (e.type === 'session.ended') {
      this.ended = true;
      this.release();
      return;
    }
    if (this.ended) return;
    switch (e.type) {
      case 'session.ready':
        this.ready = true;
        if (e.heartbeat && !this.heartbeat) {
          this.heartbeat = setInterval(() => {
            if (this.ended) return;
            if (performance.now() - this.lastEvent > 15000)
              this.fail('网络连接已中断，可以查看原话或重新接通。');
            else this.send({ type: 'session.ping' });
          }, 5000);
        }
        clearTimeout(this.deadline);
        this.cascade = e.providerMode === 'cascade';
        this.hintReceipts = !!e.hintReceipts;
        this.hooks.ready(e.sessionId);
        this.hooks.phase('listening');
        console.info('VoiceMate timing', {
          stage: 'ready',
          ms: Math.round(performance.now() - this.started),
        });
        break;
      case 'lifeline.error':
      case 'lifeline.suggestions':
        if (e.requestId === this.request && e.turnId === this.turn) {
          this.request = undefined;
          if (e.type === 'lifeline.suggestions')
            this.offered = { id: e.requestId, turn: e.turnId, items: e.suggestions, shown: false };
          this.hooks.help(
            e.type === 'lifeline.suggestions' ? e.suggestions : [],
            false,
            e.type === 'lifeline.error' ? e.message : undefined,
            e.requestId,
          );
        }
        break;
      case 'state.changed':
        if (e.messageId) this.activeReply = e.messageId;
        if (e.state === 'thinking' && !e.messageId) {
          this.endpointAt = performance.now();
          if (this.lastVoiceAt)
            console.info('VoiceMate timing', {
              stage: 'endpoint',
              lastLoudFrameToEndpointMs: Math.round(this.endpointAt - this.lastVoiceAt),
            });
        }
        this.hooks.phase(e.state);
        break;
      case 'audio.chunk':
        if (this.cancelled.has(e.messageId)) return;
        this.activeReply = e.messageId;
        if (this.measuredReply !== e.messageId) {
          this.measuredReply = e.messageId;
          const now = performance.now();
          this.firstPacketAt = now;
          console.info('VoiceMate timing', {
            stage: 'first_audio',
            callMs: Math.round(now - this.started),
            endpointToPacketMs: this.endpointAt && Math.round(now - this.endpointAt),
            lastLoudFrameToPacketMs: this.lastVoiceAt && Math.round(now - this.lastVoiceAt),
          });
        }
        this.audio?.play(e.messageId, e.chunk);
        this.hooks.phase('speaking');
        break;
      case 'audio.done':
        if (!this.cancelled.has(e.messageId)) this.audio?.done(e.messageId);
        break;
      case 'playback.clear':
        if (e.messageId === this.activeReply) this.interrupt();
        break;
    }
  }
  private interrupt() {
    const id = this.activeReply;
    if (!id || this.cancelled.has(id)) return;
    this.cancelled.add(id);
    this.activeReply = undefined;
    this.send({ type: 'control.interrupt', messageId: id, playedMs: this.audio?.clear() ?? 0 });
    this.hooks.phase('listening');
  }
  lifeline() {
    if (!this.ready || this.ended || this.request) return;
    if (this.offered) {
      this.hooks.help(this.offered.items, false, undefined, this.offered.id);
      return;
    }
    this.request = 'event-' + ++this.sequence;
    this.hooks.help([], true);
    this.send({ type: 'lifeline.request', requestId: this.request, turnId: this.turn });
  }
  mute(v: boolean) {
    if (v && this.cascade) this.send({ type: 'audio.commit', turnId: 'event-' + ++this.sequence });
    this.audio?.mute(v);
  }
  hintsShown(id: string) {
    const offered = this.offered;
    if (
      !this.hintReceipts ||
      this.ended ||
      !offered ||
      offered.shown ||
      offered.id !== id ||
      offered.turn !== this.turn
    )
      return;
    offered.shown = true;
    this.send({ type: 'lifeline.shown', requestId: id, turnId: this.turn });
  }
  dismissHints() {
    this.offered = undefined;
    if (this.request && this.hintReceipts)
      this.send({ type: 'lifeline.dismiss', requestId: this.request, turnId: this.turn });
    this.request = undefined;
    this.hooks.help([], false);
  }
  outputRoute() {
    return this.audio?.outputRoute() ?? 'system';
  }
  async toggleRoute() {
    await this.audio?.toggleRoute();
  }
  hangup(reason = 'hangup') {
    if (this.ended) return;
    console.info('VoiceMate lifecycle', { stage: reason, ready: this.ready });
    this.interrupt();
    this.ended = true;
    this.audio?.close();
    if (reason === 'hangup') this.hooks.hangingUp();
    else if (reason === 'navigation') this.hooks.error('离开通话后已挂断。');
    else if (reason === 'background')
      this.hooks.error('通话因切到后台或设备中断而结束，可以查看原话或重新接通。');
    if (this.ws?.readyState === WebSocket.OPEN) {
      this.send({ type: 'session.end' });
      clearTimeout(this.deadline);
      this.deadline = setTimeout(() => this.release(), 2500);
    } else this.release();
  }
  private fail(message: string) {
    if (this.ended) return;
    this.hooks.error(message);
    this.ended = true;
    this.release();
  }
  private release() {
    if (this.released) return;
    this.released = true;
    clearInterval(this.heartbeat);
    clearTimeout(this.deadline);
    this.audio?.close();
    this.ws?.close();
    this.hooks.phase('ended');
  }
}
