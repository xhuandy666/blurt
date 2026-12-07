import { WebSocket } from 'ws';
import { diagnosticCommand, type DiagnosticEvent } from '@voicemate/shared';
import type { VoiceProvider, Hooks } from '@voicemate/voice-engine';

function guidance(message: string) {
  if (/quota|billing|rate_limit|429|额度不足/i.test(message))
    return '语音额度不足或请求受限。请检查供应商余额和限额，再试一次。';
  if (/401|invalid_api_key|missing key/i.test(message)) return '请在「实时语音」检查服务密钥并保存。';
  if (/model|403|404|模型不可用/i.test(message))
    return '请在「实时语音」检查模型名称、接口地址及模型访问权限。';
  return '语音线路未能完成试音。请检查网关到实时服务的网络及模型配置。';
}
export function diagnosticSocket(
  ws: WebSocket,
  authorized: (token: string) => boolean,
  reserve: () => undefined | (() => void),
  makeProvider: (hooks: Hooks) => Promise<VoiceProvider>,
) {
  let state: 'auth' | 'mic' | 'connecting' | 'audio' | 'playout' = 'auth';
  let closed = false,
    bytes = 0,
    provider: VoiceProvider | undefined,
    release: (() => void) | undefined;
  let timer: ReturnType<typeof setTimeout>;
  const emit = (event: DiagnosticEvent) => {
    if (!closed && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(event));
  };
  function stop(message?: string) {
    if (closed) return;
    if (message) emit({ type: 'error', message });
    closed = true;
    clearTimeout(timer);
    provider?.disconnect();
    release?.();
    ws.close();
  }
  function deadline(ms: number, message: string) {
    clearTimeout(timer);
    timer = setTimeout(() => stop(message), ms);
  }
  deadline(8000, '试音连接超时，请重试。');
  ws.on('close', () => stop());
  ws.on('error', () => stop());
  ws.on('message', async (raw, binary) => {
    try {
      const parsed = !binary && diagnosticCommand.safeParse(JSON.parse(raw.toString()));
      if (!parsed || !parsed.success) {
        stop('试音请求无效。');
        return;
      }
      const command = parsed.data;
      if (state === 'auth' && command.type === 'authorize') {
        if (!authorized(command.token)) {
          stop('访问口令不正确，请在设置中保存并连接。');
          return;
        }
        release = reserve();
        if (!release) {
          stop('有通话或试听正在进行，请结束后重试。');
          return;
        }
        state = 'mic';
        deadline(60000, '麦克风授权等待超时，请允许权限后重试。');
        emit({ type: 'authorized' });
        return;
      }
      if (state === 'mic' && command.type === 'listen') {
        state = 'connecting';
        deadline(15000, '实时语音连接超时，请检查模型配置和网关网络。');
        const upstream = await makeProvider({
          ready() {
            if (closed) return;
            state = 'audio';
            emit({ type: 'ready' });
            deadline(12000, '未收到完整试音，请检查音色和模型后重试。');
          },
          fail(message) {
            stop(guidance(message));
          },
          event(e) {
            if (closed || state !== 'audio') return;
            if (e.type === 'audio.chunk') {
              bytes += Buffer.byteLength(e.chunk, 'base64');
              if (bytes > 48000 * 8) {
                stop('试音超过时限，请重试。');
                return;
              }
              emit({ type: 'chunk', chunk: e.chunk });
            } else if (e.type === 'audio.done') {
              if (!bytes) {
                stop('语音服务返回空音频，请检查音色和模型。');
                return;
              }
              state = 'playout';
              provider?.disconnect();
              emit({ type: 'done' });
              deadline(12000, '设备播放超时，请检查输出设备后重试。');
            }
          },
        });
        if (closed) {
          upstream.disconnect();
          return;
        }
        provider = upstream;
        provider.connect();
        return;
      }
      if (command.type === 'played' && state === 'playout') {
        stop();
        return;
      }
      stop('试音状态已变化，请重新开始。');
    } catch (error) {
      stop(guidance(String(error)));
    }
  });
}
