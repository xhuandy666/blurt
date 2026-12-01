import React, { useEffect, useState } from 'react';
import { View, Text, Button, StyleSheet } from 'react-native';
import { requireOptionalNativeModule } from 'expo';
type Probe = { start(): Promise<void>; play(): void; interrupt(): void; stop(): void; rms(): number };
const probe = requireOptionalNativeModule<Probe>('VoiceProbe');
export default function NativeProbe() {
  const [running, setRunning] = useState(false),
    [level, setLevel] = useState(0),
    [error, setError] = useState('');
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => setLevel(probe?.rms() ?? 0), 100);
    return () => {
      clearInterval(timer);
      probe?.stop();
    };
  }, [running]);
  return (
    <View style={styles.body}>
      <Text style={styles.title}>原生音频测试</Text>
      <Text>
        {probe
          ? '佩戴耳机，开始采集后播放测试音，再点打断。说话时观察电平。'
          : '请使用含 VoiceProbe 的 iOS 开发构建。'}
      </Text>
      <Text>麦克风电平 {level.toFixed(3)}</Text>
      <Button
        disabled={!probe || running}
        title="开始采集"
        onPress={async () => {
          try {
            await probe!.start();
            setRunning(true);
            setError('');
          } catch (e) {
            setError(String(e));
          }
        }}
      />
      <Button disabled={!running} title="播放 2 秒测试音" onPress={() => probe?.play()} />
      <Button disabled={!running} title="打断播放" onPress={() => probe?.interrupt()} />
      <Button disabled={!running} title="结束采集" onPress={() => setRunning(false)} />
      <Text accessibilityRole="alert">{error}</Text>
    </View>
  );
}
const styles = StyleSheet.create({
  body: { flex: 1, padding: 30, justifyContent: 'center', gap: 15 },
  title: { fontSize: 26, fontWeight: '600' },
});
