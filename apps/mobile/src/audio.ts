import { requireNativeModule, NativeModule } from 'expo';
import { AppState } from 'react-native';
import { getRecordingPermissionsAsync, requestRecordingPermissionsAsync } from 'expo-audio';
type Events = {
  frame: (e: { chunk: string; level: number }) => void;
  finished: (e: { id: string }) => void;
  playbackStart: (e: { id: string; elapsedMs: number }) => void;
  audioError: (e: { message: string }) => void;
};
declare class AudioModule extends NativeModule<Events> {
  start(): void;
  route?(): string;
  toggleRoute?(): void;
  mute(on: boolean): void;
  enqueue(id: string, chunk: string): void;
  done(id: string): void;
  clear(): number;
  stop(): void;
}
export class CallAudio {
  private module?: AudioModule;
  private subscriptions: { remove(): void }[] = [];
  private closed = false;
  private muted = false;
  private loudMs = 0;
  constructor(
    private frame: (chunk: string) => void,
    private speech: () => void,
    private finished: (id: string) => void,
    private level: (n: number) => void,
    private failure: (s: string) => void,
    private playbackStart: (id: string, at: number) => void,
  ) {}
  async prepareOutput() {
    /* Native output is activated with the audio session in open(). */
  }
  async open() {
    const existing = await getRecordingPermissionsAsync();
    const permission = existing.granted ? existing : await requestRecordingPermissionsAsync();
    if (this.closed) return;
    if (!permission.granted) throw Error('麦克风权限未开启。请在系统设置中允许 Blurt 使用麦克风，再拨一次。');
    // Android's system permission dialog may temporarily background the Activity.
    if (AppState.currentState !== 'active') {
      await new Promise<void>((resolve, reject) => {
        const sub = AppState.addEventListener('change', (state) => {
          if (state === 'active') {
            clearTimeout(timer);
            sub.remove();
            resolve();
          }
        });
        const timer = setTimeout(() => {
          sub.remove();
          reject(Error('请返回 Blurt 后重新拨号。'));
        }, 3000);
      });
    }
    if (this.closed) return;
    const mod = (this.module = requireNativeModule<AudioModule>('VoiceAudio'));
    this.subscriptions = [
      mod.addListener('frame', ({ chunk, level }) => {
        if (this.closed || this.muted) return;
        this.frame(chunk);
        this.level(level);
        const previous = this.loudMs;
        this.loudMs = level >= 0.035 ? previous + (chunk.length * 0.75) / 48 : 0;
        if (previous < 60 && this.loudMs >= 60) this.speech();
      }),
      mod.addListener('finished', ({ id }) => {
        if (!this.closed) this.finished(id);
      }),
      mod.addListener('playbackStart', ({ id, elapsedMs }) => {
        if (!this.closed) this.playbackStart(id, performance.now() - elapsedMs);
      }),
      mod.addListener('audioError', ({ message }) => {
        if (!this.closed) this.failure(message);
      }),
    ];
    mod.start();
  }
  mute(on: boolean) {
    this.muted = on;
    this.loudMs = 0;
    this.module?.mute(on);
  }
  play(id: string, chunk: string) {
    this.module?.enqueue(id, chunk);
  }
  outputRoute() {
    return this.module?.route?.() ?? 'system';
  }
  async toggleRoute() {
    this.module?.toggleRoute?.();
  }
  done(id: string) {
    this.module?.done(id);
  }
  clear() {
    return this.module?.clear() ?? 0;
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    this.subscriptions.forEach((s) => s.remove());
    this.module?.stop();
    this.module = undefined;
  }
}
