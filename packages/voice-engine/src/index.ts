import WebSocket from 'ws';
import { realtimePacing, sampleRate, type Pace, type ServerEvent } from '@voicemate/shared';

export interface RealtimeConfig {
  apiKey: string;
  model: string;
  voice: string;
  transcription: string;
  instructions: string;
  pace?: Pace;
  opening?: string;
}
export interface Hooks {
  ready(): void;
  event(event: ServerEvent): void;
  fail(message: string): void;
}
interface Reply {
  id: string;
  item?: string;
  part: number;
  transcript: string;
  seq: number;
  sentBytes: number;
  generating: boolean;
  interrupted: boolean;
  finished: boolean;
}
export interface VoiceProvider {
  connect(): void;
  pushAudio(chunk: string): void;
  interrupt(id: string, playedMs: number): void;
  playbackFinished(id: string): void;
  commitAudio?(turnId: string): void;
  disconnect(): void;
}
// Realtime owns turn commits through server VAD. The client owns the speaker queue.
export class OpenAIRealtime implements VoiceProvider {
  private socket?: WebSocket;
  private reply?: Reply;
  private ready = false;
  private closed = false;
  private turns: string[][] = [[]];
  private userText = new Map<string, string>();
  constructor(
    private config: RealtimeConfig,
    private hooks: Hooks,
    private endpoint = 'wss://api.openai.com/v1/realtime',
  ) {}

  connect() {
    const url = new URL(this.endpoint);
    url.searchParams.set('model', this.config.model);
    const ws = new WebSocket(url, {
      headers: { Authorization: 'Bearer ' + this.config.apiKey },
      handshakeTimeout: 10000,
    });
    this.socket = ws;
    ws.on('open', () =>
      this.send({
        type: 'session.update',
        session: {
          type: 'realtime',
          output_modalities: ['audio'],
          max_output_tokens: 180,
          instructions: this.config.instructions,
          audio: {
            input: {
              format: { type: 'audio/pcm', rate: sampleRate },
              transcription: { model: this.config.transcription },
              turn_detection: {
                type: 'server_vad',
                ...realtimePacing[this.config.pace ?? 'relaxed'],
                create_response: true,
                interrupt_response: false,
              },
            },
            output: { format: { type: 'audio/pcm', rate: sampleRate }, voice: this.config.voice },
          },
        },
      }),
    );
    ws.on('message', (raw) => {
      if (this.closed) return;
      try {
        this.receive(JSON.parse(raw.toString()));
      } catch {
        this.hooks.fail('Realtime 返回了无法解析的事件。');
      }
    });
    ws.on('error', (error) => {
      if (this.closed) return;
      const status = error.message.match(/Unexpected server response: (\d+)/)?.[1];
      this.hooks.fail(
        status
          ? 'Realtime 连接被拒绝（HTTP ' + status + '），请检查模型权限、密钥和额度。'
          : '无法连接 OpenAI Realtime，请检查服务端网络。',
      );
    });
    ws.on('close', () => {
      if (!this.closed) this.hooks.fail('Realtime 连接已关闭，可以重新拨号。');
    });
  }

  private send(data: object) {
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify(data));
  }

  pushAudio(chunk: string) {
    if (this.ready) this.send({ type: 'input_audio_buffer.append', audio: chunk });
  }
  interrupt(id: string, playedMs: number) {
    const r = this.reply;
    if (!r || r.id !== id || r.interrupted || r.finished) return;
    r.interrupted = true;
    if (r.generating) this.send({ type: 'response.cancel', response_id: r.id });
    if (r.item && r.sentBytes)
      this.send({
        type: 'conversation.item.truncate',
        item_id: r.item,
        content_index: r.part,
        audio_end_ms: Math.min(playedMs, Math.floor(r.sentBytes / 48)),
      });
    this.hooks.event({
      type: 'transcript',
      role: 'assistant',
      messageId: r.id,
      text: '',
      final: true,
      interrupted: true,
    });
    this.hooks.event({ type: 'state.changed', state: 'listening' });
  }
  playbackFinished(id: string) {
    if (this.reply?.id !== id || this.reply.interrupted) return;
    this.reply.finished = true;
    this.hooks.event({ type: 'state.changed', state: 'listening' });
  }
  disconnect() {
    this.closed = true;
    if (this.socket?.readyState === WebSocket.CONNECTING) this.socket.terminate();
    else this.socket?.close();
  }

  // The upstream union has different payload shapes for each event name.
  private receive(e: Record<string, any>) {
    const emit = this.hooks.event;
    switch (e.type) {
      case 'conversation.item.added': {
        const item = e.item;
        if (!item?.id || !['user', 'assistant'].includes(item.role)) return;
        if (item.role === 'user') {
          this.turns.push([]);
          // The first bucket holds the greeting. Keep at most 16 user turns.
          if (this.turns.length > 16)
            for (const item_id of this.turns.shift()!)
              this.send({ type: 'conversation.item.delete', item_id });
        }
        this.turns[this.turns.length - 1].push(item.id);
        return;
      }
      case 'session.updated':
        if (this.ready) return;
        if (e.session?.audio?.input?.turn_detection) {
          const actual = e.session.audio.input.turn_detection;
          const expected = realtimePacing[this.config.pace ?? 'relaxed'];
          if (
            actual.type !== 'server_vad' ||
            actual.silence_duration_ms !== expected.silence_duration_ms ||
            actual.prefix_padding_ms !== expected.prefix_padding_ms ||
            typeof actual.threshold !== 'number' ||
            Math.abs(actual.threshold - expected.threshold) > 0.001
          ) {
            this.hooks.fail('这次通话的节奏设置没有生效，请检查语音设置后重新接通。');
            return;
          }
        }
        this.ready = true;
        this.hooks.ready();
        this.send({
          type: 'response.create',
          response: {
            instructions:
              this.config.instructions +
              '\n' +
              (this.config.opening ?? 'Open with one concrete everyday question.'),
          },
        });
        return;
      case 'input_audio_buffer.speech_started':
        if (this.reply && !this.reply.interrupted && !this.reply.finished)
          emit({ type: 'playback.clear', messageId: this.reply.id });
        emit({ type: 'transcript', messageId: e.item_id, role: 'user', text: '', final: false });
        return;
      case 'input_audio_buffer.speech_stopped':
        emit({ type: 'state.changed', state: 'thinking' });
        return;
      case 'conversation.item.input_audio_transcription.delta': {
        const text = (this.userText.get(e.item_id) ?? '') + e.delta;
        this.userText.set(e.item_id, text);
        emit({ type: 'transcript', messageId: e.item_id, role: 'user', text, final: false });
        return;
      }
      case 'conversation.item.input_audio_transcription.completed':
        this.userText.delete(e.item_id);
        emit({ type: 'transcript', messageId: e.item_id, role: 'user', text: e.transcript, final: true });
        return;
      case 'conversation.item.input_audio_transcription.failed':
        this.userText.delete(e.item_id);
        emit({
          type: 'transcript',
          messageId: e.item_id,
          role: 'user',
          text: '',
          final: true,
          interrupted: true,
        });
        return;
      case 'response.created':
        this.reply = {
          id: e.response.id,
          part: 0,
          seq: 0,
          sentBytes: 0,
          transcript: '',
          generating: true,
          interrupted: false,
          finished: false,
        };
        emit({ type: 'state.changed', state: 'thinking', messageId: this.reply.id });
        emit({ type: 'transcript', messageId: this.reply.id, role: 'assistant', text: '', final: false });
        return;
      case 'error': {
        const code = String(e.error?.code ?? 'upstream_error');
        if (code === 'response_cancel_not_active') return;
        this.hooks.fail(
          'Realtime 请求失败（' +
            code.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80) +
            '），请检查服务端配置和额度。',
        );
        return;
      }
    }
    const r = this.reply;
    if (!r || (e.response_id ?? e.response?.id) !== r.id) return;
    if (e.type === 'response.done') {
      r.generating = false;
      if (e.response.status === 'failed') {
        const code = String(e.response.status_details?.error?.code ?? 'generation_failed')
          .replace(/[^a-zA-Z0-9_-]/g, '')
          .slice(0, 80);
        this.hooks.fail('Realtime 生成失败（' + code + '），请检查账户额度及模型配置。');
      }
      return;
    }
    if (r.interrupted) return;
    switch (e.type) {
      case 'response.output_item.added':
        r.item = e.item.id;
        break;
      case 'response.output_audio.delta':
        r.item = e.item_id;
        r.part = e.content_index;
        r.sentBytes += Buffer.byteLength(e.delta, 'base64');
        emit({ type: 'audio.chunk', messageId: r.id, seq: r.seq++, sampleRate, chunk: e.delta });
        break;
      case 'response.output_audio.done':
        emit({ type: 'audio.done', messageId: r.id });
        break;
      case 'response.output_audio_transcript.delta':
      case 'response.output_audio_transcript.done': {
        const final = e.type.endsWith('.done');
        r.transcript = final ? e.transcript : r.transcript + e.delta;
        emit({ type: 'transcript', role: 'assistant', messageId: r.id, text: r.transcript, final });
        break;
      }
    }
  }
}

export { CascadeProvider, SentenceChunker } from './cascade.ts';
export { structured, synthesize, wav } from './services.ts';
