import { sampleRate } from '@voicemate/shared';

export class CallAudio {
  readonly ctx: AudioContext & { readonly sinkId?: string; setSinkId?(id: string): Promise<void> };
  private stream?: MediaStream;
  private recorder?: AudioWorkletNode;
  private disposed = false;
  private silence?: GainNode;
  private tracks = new Set<AudioBufferSourceNode>();
  private schedule: { start: number; length: number }[] = [];
  private next = 0;
  private ended = false;
  private loudFrames = 0;
  private muted = false;
  private playingId = '';
  private selectedOutput?: MediaDeviceInfo;
  private refreshOutput = async () => {
    const selected = this.selectedOutput;
    if (!selected || this.disposed) return;
    try {
      const devices = await navigator.mediaDevices.enumerateDevices();
      if (
        this.disposed ||
        this.selectedOutput !== selected ||
        devices.some((d) => d.deviceId === selected.deviceId)
      )
        return;
      this.selectedOutput = undefined;
      await this.ctx.setSinkId?.('');
    } catch {
      // Device enumeration can be unavailable after permission is revoked.
    }
  };
  constructor(
    private frame: (chunk: string) => void,
    private speech: () => void,
    private finished: (id: string) => void,
    private level: (value: number) => void,
    private failure: (message: string) => void,
    private playbackStart: (id: string, at: number) => void,
  ) {
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
      throw Error('请从本机 localhost 或手机信任的 HTTPS 地址打开，以使用麦克风。');
    this.ctx = new AudioContext();
    navigator.mediaDevices.addEventListener?.('devicechange', this.refreshOutput);
  }

  prepareOutput() {
    return this.ctx.resume();
  }
  async open() {
    const resume = this.ctx.resume(); // Called directly inside the dial gesture.
    const [stream] = await Promise.all([
      navigator.mediaDevices
        .getUserMedia({
          audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
        })
        .then((s) => {
          if (this.disposed) s.getTracks().forEach((t) => t.stop());
          else {
            this.stream = s;
            for (const track of s.getAudioTracks())
              track.onended = () => {
                if (!this.disposed) this.failure('麦克风连接已中断，可重新拨号。');
              };
          }
          return s;
        }),
      resume,
    ]);
    if (this.disposed) return;
    await this.ctx.audioWorklet.addModule('/mic-worklet.js');
    if (this.disposed) return;
    this.recorder = new AudioWorkletNode(this.ctx, 'capture-24k');
    this.ctx.createMediaStreamSource(stream).connect(this.recorder);
    this.silence = this.ctx.createGain();
    this.silence.gain.value = 0;
    this.recorder.connect(this.silence).connect(this.ctx.destination);
    this.recorder.port.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      if (this.disposed || this.muted) return;
      const samples = new Int16Array(data);
      let energy = 0;
      for (const value of samples) energy += (value / 32768) ** 2;
      const rms = Math.sqrt(energy / samples.length);
      this.level(rms);
      this.frame(btoa(String.fromCharCode(...new Uint8Array(data))));
      this.loudFrames = rms >= 0.035 ? this.loudFrames + 1 : 0;
      if (this.loudFrames === 3) this.speech();
    };
  }
  mute(value: boolean) {
    this.muted = value;
    this.loudFrames = 0;
    this.stream?.getAudioTracks().forEach((t) => {
      t.enabled = !value;
    });
  }
  private devices() {
    return navigator.mediaDevices as MediaDevices & { selectAudioOutput?: () => Promise<MediaDeviceInfo> };
  }
  outputRoute() {
    if (!this.ctx.setSinkId || !this.devices().selectAudioOutput) return 'system';
    return this.selectedOutput && this.ctx.sinkId === this.selectedOutput.deviceId
      ? this.selectedOutput.label || '选择输出'
      : '选择输出';
  }
  async toggleRoute() {
    const device = await this.devices().selectAudioOutput?.();
    if (!device || this.disposed || !this.ctx.setSinkId) return;
    await this.ctx.setSinkId(device.deviceId);
    this.selectedOutput = device;
  }
  play(id: string, base64: string) {
    if (this.disposed) return;
    if (this.playingId !== id) {
      this.clear();
      this.playingId = id;
    }
    const bytes = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
    const pcm = new Int16Array(bytes.buffer);
    if (!pcm.length) return;
    const buffer = this.ctx.createBuffer(1, pcm.length, sampleRate);
    const data = buffer.getChannelData(0);
    for (let i = 0; i < pcm.length; i++) data[i] = pcm[i] / 32768;
    const source = this.ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(this.ctx.destination);
    const start = Math.max(this.ctx.currentTime + 0.008, this.next);
    if (!this.schedule.length && typeof this.ctx.getOutputTimestamp === 'function') {
      const stamp = this.ctx.getOutputTimestamp();
      if (stamp.performanceTime && stamp.contextTime !== undefined)
        this.playbackStart(id, stamp.performanceTime + (start - stamp.contextTime) * 1000);
    }
    this.next = start + buffer.duration;
    this.schedule.push({ start, length: buffer.duration });
    this.tracks.add(source);
    source.onended = () => {
      this.tracks.delete(source);
      source.disconnect();
      if (this.ended && !this.tracks.size && this.playingId === id) this.finish(id);
    };
    source.start(start);
  }
  done(id: string) {
    if (!this.playingId) this.playingId = id;
    if (this.playingId !== id) return;
    this.ended = true;
    if (!this.tracks.size) this.finish(id);
  }
  private finish(id: string) {
    this.clear();
    this.finished(id);
  }
  clear() {
    const now = this.ctx.currentTime;
    const heard = this.schedule.reduce((sum, s) => sum + Math.min(s.length, Math.max(0, now - s.start)), 0);
    this.ended = false;
    this.playingId = '';
    this.next = 0;
    this.schedule = [];
    for (const s of this.tracks) {
      s.onended = null;
      s.stop();
      s.disconnect();
    }
    this.tracks.clear();
    return Math.floor(1000 * heard);
  }
  close() {
    if (this.disposed) return;
    this.disposed = true;
    navigator.mediaDevices.removeEventListener?.('devicechange', this.refreshOutput);
    this.clear();
    this.stream?.getTracks().forEach((t) => t.stop());
    this.recorder?.disconnect();
    this.recorder?.port.close();
    this.silence?.disconnect();
    void this.ctx.close().catch(() => {});
  }
}
