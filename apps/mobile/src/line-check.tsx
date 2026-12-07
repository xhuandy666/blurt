import React, { useCallback, useRef, useState } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import { useFocusEffect } from 'expo-router';
import type { DiagnosticEvent } from '@voicemate/shared';
import { CallAudio } from './audio';
import { useVoice } from './state';
import { Act, Txt, s, color } from './ui';

const stages = ['网关与访问口令', '麦克风授权', '实时语音会话', '设备播放首音'];
export function LineCheck() {
  const a = useVoice();
  const [completed, setCompleted] = useState(0),
    [busy, setBusy] = useState(false),
    [message, setMessage] = useState(''),
    [time, setTime] = useState(''),
    [heard, setHeard] = useState<boolean>();
  const cancel = useRef<((message?: string) => void) | undefined>(undefined);
  useFocusEffect(useCallback(() => () => cancel.current?.(), [a.connection]));
  function start() {
    if (cancel.current) return;
    const release = a.claimDiagnostic();
    if (!release) {
      setMessage('请先结束正在进行的通话或试听。');
      return;
    }
    const began = performance.now();
    let closed = false,
      received = false,
      micOpened = false,
      permissionPending = false,
      firstSound: number | undefined;
    let audio: CallAudio | undefined,
      ws: WebSocket | undefined,
      timer: ReturnType<typeof setTimeout> | undefined;
    let unsubscribe = () => {};
    setBusy(true);
    setCompleted(0);
    setMessage('');
    setTime('');
    setHeard(undefined);
    function finish(reason?: string) {
      if (closed) return;
      closed = true;
      clearTimeout(timer);
      unsubscribe();
      if (ws) {
        ws.onmessage = null;
        ws.onerror = null;
        ws.onclose = null;
        ws.onopen = null;
        ws.close();
      }
      try {
        audio?.close();
      } finally {
        release!();
        cancel.current = undefined;
        setBusy(false);
      }
      if (reason) setMessage(reason);
    }
    function deadline(ms: number, reason: string) {
      clearTimeout(timer);
      timer = setTimeout(() => finish(reason), ms);
    }
    cancel.current = finish;
    try {
      if (!a.connection.origin) throw Error('请先保存自托管服务地址和访问口令。');
      audio = new CallAudio(
        () => {},
        () => {},
        () => {
          if (closed || !received) return;
          if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'played' }));
          setCompleted(4);
          setTime(
            firstSound === undefined
              ? '设备已播完试音。'
              : '首音约 ' + (Math.max(0, firstSound - began) / 1000).toFixed(1) + ' 秒',
          );
          finish();
        },
        () => {},
        finish,
        (_id, at) => {
          firstSound ??= at;
        },
      );
      void audio.prepareOutput().catch(() => finish('请允许当前页面播放声音，再点一次试音。'));
      const socket = (ws = new WebSocket(a.connection.origin.replace(/^http/, 'ws') + '/api/diagnostics'));
      const background = () => {
        if (!permissionPending || micOpened) finish('试音已停止，返回后可重试。');
      };
      const sub = AppState.addEventListener('change', (state) => {
        if (state === 'background') background();
      });
      const hide = () => {
        if (document.hidden) background();
      };
      if (Platform.OS === 'web') document.addEventListener('visibilitychange', hide);
      unsubscribe = () => {
        sub.remove();
        if (Platform.OS === 'web') document.removeEventListener('visibilitychange', hide);
      };
      const network = '无法连接网关。请检查地址和网络；使用 HTTPS 时，请确认设备已信任证书。';
      deadline(10000, network);
      socket.onopen = () => {
        if (!closed) socket.send(JSON.stringify({ type: 'authorize', token: a.connection.token }));
      };
      socket.onerror = () => finish(network);
      socket.onclose = () => finish('试音连接已断开，请检查网络后重试。');
      socket.onmessage = async ({ data }) => {
        if (closed) return;
        try {
          const e = JSON.parse(String(data)) as DiagnosticEvent;
          if (e.type === 'error') {
            finish(e.message);
            return;
          }
          if (e.type === 'authorized') {
            setCompleted(1);
            permissionPending = true;
            deadline(60000, '请允许麦克风权限后重试。');
            await audio!.open();
            if (closed) return;
            permissionPending = false;
            micOpened = true;
            audio!.mute(true);
            setCompleted(2);
            socket.send(JSON.stringify({ type: 'listen' }));
            deadline(18000, '实时语音未就绪，请检查模型和网关网络。');
          } else if (e.type === 'ready') {
            setCompleted(3);
            deadline(20000, '未能完成播放，请检查音量、耳机和输出设备。');
          } else if (e.type === 'chunk' && e.chunk) {
            received = true;
            audio!.play('line-check', e.chunk);
          } else if (e.type === 'done') {
            if (!received) {
              finish('未收到音频，请检查实时服务配置。');
              return;
            }
            audio!.done('line-check');
          }
        } catch (e) {
          const error = e as Error;
          finish(
            error.name === 'NotAllowedError'
              ? '麦克风权限未开启，请在网站或系统设置中允许后重试。'
              : error.name === 'NotFoundError'
                ? '未找到麦克风，请接入设备后重试。'
                : error.message || '音频设备初始化失败，请检查麦克风和输出。',
          );
        }
      };
    } catch (e) {
      finish((e as Error).message);
    }
  }
  return (
    <View style={s.card}>
      <Text style={s.headline}>线路试音</Text>
      <Txt small>检查麦克风，听一句问候。这次试音不会进入通话记录。</Txt>
      {stages.map((label, i) => (
        <Text
          key={label}
          accessibilityLiveRegion="polite"
          style={[s.small, i < completed && { color: color.green }]}
        >
          {i < completed
            ? '✓ 已通过'
            : busy && i === completed
              ? '正在检查'
              : message && i === completed
                ? '待重试'
                : '待检查'}{' '}
          · {label}
        </Text>
      ))}
      {!!time && <Txt small>{time}</Txt>}
      {!!message && <Txt>{message}</Txt>}
      {completed === 4 &&
        (heard === undefined ? (
          <View style={s.row}>
            <Act label="听到了" onPress={() => setHeard(true)} />
            <Act label="没听到" onPress={() => setHeard(false)} />
          </View>
        ) : (
          <Txt small>{heard ? '已确认听到问候。' : '请检查媒体音量、蓝牙和当前输出设备后重试。'}</Txt>
        ))}
      <Act
        kind="primary"
        label={busy ? '取消试音' : '一键线路试音'}
        disabled={!a.loaded}
        onPress={() => (busy ? cancel.current?.('试音已取消。') : start())}
      />
    </View>
  );
}
