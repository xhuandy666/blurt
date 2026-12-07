import { randomUUID } from 'node:crypto';
import type { Services, SpeechSnapshot } from '@voicemate/shared';
import type { Hooks, VoiceProvider } from './index.ts';
import { transcribe, chatStream, synthesize, type ChatLine } from './services.ts';

export class SentenceChunker {
  private tail = '';
  push(text: string, final = false) {
    this.tail += text;
    const out: string[] = [];
    let start = 0;
    for (let i = 0; i < this.tail.length; i++) {
      const c = this.tail[i],
        part = this.tail.slice(start, i + 1);
      if (c === '.' && (/\b(?:Dr|Mr|Mrs|Ms|e\.g|i\.e)\.$/i.test(part) || /\d\.$/.test(part))) continue;
      if (
        /[.!?。！？\n]/.test(c) ||
        (/[,:;，；]/.test(c) && part.trim().split(/\s+/).length >= 8) ||
        (part.length >= 200 && /\s/.test(c))
      ) {
        if (part.trim()) out.push(part.trim());
        start = i + 1;
      }
    }
    this.tail = this.tail.slice(start);
    if (final && this.tail.trim()) {
      out.push(this.tail.trim());
      this.tail = '';
    }
    return out;
  }
}
export class CascadeProvider implements VoiceProvider {
  private closed = false;
  private lifetime = new AbortController();
  private frames: Buffer[] = [];
  private bytes = 0;
  private silence = 0;
  private utterance?: string;
  private lastCommit?: string;
  private userVersion = 0;
  private asrQueue = Promise.resolve();
  private history: ChatLine[] = [];
  private reply?: { id: string; cancel: AbortController; text: string };
  constructor(
    private services: Services,
    private speech: SpeechSnapshot,
    private prompt: string,
    private hooks: Hooks,
    private opening = 'Start the call with a short personal greeting.',
  ) {}
  connect() {
    this.hooks.ready();
    void this.respond(true);
  }
  pushAudio(chunk: string) {
    if (this.closed) return;
    const frame = Buffer.from(chunk, 'base64');
    if (!frame.length) return;
    let energy = 0;
    for (let i = 0; i < frame.length; i += 2) energy += (frame.readInt16LE(i) / 32768) ** 2;
    const voiced = Math.sqrt(energy / (frame.length / 2)) >= 0.015;
    this.frames.push(frame);
    this.bytes += frame.length;
    if (voiced && !this.utterance) {
      this.userVersion++;
      this.utterance = randomUUID();
      this.silence = 0;
      if (this.reply) {
        const id = this.reply.id;
        this.hooks.event({ type: 'playback.clear', messageId: id });
        this.interrupt(id);
      }
      this.hooks.event({
        type: 'transcript',
        role: 'user',
        messageId: this.utterance,
        text: '',
        final: false,
      });
    }
    if (!this.utterance) {
      while (this.bytes > 14400 && this.frames.length > 1) this.bytes -= this.frames.shift()!.length;
      return;
    }
    this.silence = voiced ? 0 : this.silence + frame.length;
    if (this.silence >= 26400 || this.bytes >= 48000 * 30) this.commitAudio(this.utterance);
  }
  commitAudio(turnId: string) {
    if (!this.utterance || this.lastCommit === turnId) return;
    this.lastCommit = turnId;
    const id = this.utterance,
      version = this.userVersion,
      pcm = Buffer.concat(this.frames);
    this.frames = [];
    this.bytes = 0;
    this.silence = 0;
    this.utterance = undefined;
    this.hooks.event({ type: 'state.changed', state: 'thinking' });
    this.asrQueue = this.asrQueue
      .then(async () => {
        if (this.closed) return;
        const text = await transcribe(this.services.asr, pcm, this.lifetime.signal);
        if (this.closed) return;
        this.hooks.event({ type: 'transcript', role: 'user', messageId: id, text, final: true });
        if (this.closed) return;
        if (text) this.history.push({ role: 'user', content: text });
        if (version === this.userVersion) {
          if (text) void this.respond(false);
          else this.hooks.event({ type: 'state.changed', state: 'listening' });
        }
      })
      .catch(() => {
        if (!this.closed) this.hooks.fail('语音识别失败，请检查 ASR 配置。');
      });
  }
  private async respond(greeting: boolean) {
    const r = { id: randomUUID(), cancel: new AbortController(), text: '' };
    this.reply = r;
    const signal = r.cancel.signal;
    const emit = this.hooks.event;
    emit({ type: 'state.changed', state: 'thinking', messageId: r.id });
    emit({ type: 'transcript', messageId: r.id, role: 'assistant', text: '', final: false });
    const chunker = new SentenceChunker();
    let ordered = Promise.resolve(),
      pending = 0,
      seq = 0;
    const submit = async (text: string) => {
      if (pending >= 2) await ordered;
      signal.throwIfAborted();
      pending++;
      const audio = synthesize(this.services.tts, this.speech, text, signal);
      // Observe errors immediately even if an earlier sentence is still playing.
      void audio.catch(() => {});
      ordered = ordered
        .then(async () => {
          const pcm = await audio;
          signal.throwIfAborted();
          for (let offset = 0; offset < pcm.length; offset += 9600)
            emit({
              type: 'audio.chunk',
              messageId: r.id,
              seq: seq++,
              sampleRate: 24000,
              chunk: pcm.subarray(offset, offset + 9600).toString('base64'),
            });
        })
        .finally(() => {
          pending--;
        });
      void ordered.catch(() => {});
    };
    try {
      let first = 0,
        users = 0;
      for (let i = this.history.length - 1; i >= 0; i--)
        if (this.history[i].role === 'user' && ++users === 16) {
          first = i;
          break;
        }
      if (first) this.history.splice(0, first);
      const messages: ChatLine[] = [
        {
          role: 'system',
          content: this.prompt + (greeting ? '\n' + this.opening : ''),
        },
        ...this.history,
      ];
      if (greeting) messages.push({ role: 'user', content: '[Call connected. Greet me first.]' });
      for await (const delta of chatStream(this.services.chat, messages, signal)) {
        signal.throwIfAborted();
        r.text += delta;
        emit({ type: 'transcript', messageId: r.id, role: 'assistant', text: r.text, final: false });
        for (const part of chunker.push(delta)) await submit(part);
      }
      for (const part of chunker.push('', true)) await submit(part);
      await ordered;
      signal.throwIfAborted();
      if (!seq) throw Error('回复没有音频。');
      emit({ type: 'transcript', messageId: r.id, role: 'assistant', text: r.text, final: true });
      emit({ type: 'audio.done', messageId: r.id });
    } catch {
      if (!signal.aborted && !this.closed) {
        r.cancel.abort();
        this.hooks.fail('级联回复失败，请检查对话模型及语音合成服务。');
      }
    }
  }
  playbackFinished(id: string) {
    if (this.reply?.id !== id) return;
    this.history.push({ role: 'assistant', content: this.reply.text });
    this.reply = undefined;
    this.hooks.event({ type: 'state.changed', state: 'listening' });
  }
  interrupt(id: string) {
    if (this.reply?.id !== id) return;
    this.reply.cancel.abort();
    this.reply = undefined;
    this.hooks.event({
      type: 'transcript',
      role: 'assistant',
      messageId: id,
      text: '',
      final: true,
      interrupted: true,
    });
    this.hooks.event({ type: 'state.changed', state: 'listening' });
  }
  disconnect() {
    this.closed = true;
    this.lifetime.abort();
    this.reply?.cancel.abort();
    this.frames = [];
  }
}
