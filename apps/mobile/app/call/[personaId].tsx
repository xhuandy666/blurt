import React, { useEffect, useState } from 'react';
import { Text, View, Pressable, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useVoice } from '../../src/state';
import { Page, Txt, Act, Avatar, Title, Icon, color, s, type IconName } from '../../src/ui';
const stateNames = {
  idle: '可以拨号',
  ended: '已挂断',
  connecting: '正在接通',
  speaking: '正在说',
  thinking: '正在想',
  listening: '正在听你说',
};
function Control({
  icon,
  label,
  onPress,
  end = false,
  selected = false,
  disabled = false,
}: {
  icon: IconName;
  label: string;
  onPress: () => void;
  end?: boolean;
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [call.control, { opacity: disabled ? 0.5 : pressed ? 0.7 : 1 }]}
    >
      <View
        style={[call.circle, { backgroundColor: end ? '#ac5148' : selected ? color.green : color.card }]}
      >
        <Icon name={icon} tint={end || selected ? 'white' : color.ink} size={22} />
      </View>
      <Txt small>{label}</Txt>
    </Pressable>
  );
}
export default function CallPage() {
  const a = useVoice(),
    { personaId } = useLocalSearchParams<{ personaId: string }>(),
    [sub, setSub] = useState(0),
    [now, setNow] = useState(Date.now);
  const active = !['idle', 'ended'].includes(a.phase),
    p = active ? a.partner : a.personas.find((p) => p.id === personaId);
  useEffect(() => {
    if (!active) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [active]);
  if (!p)
    return (
      <Page>
        <Title>通话</Title>
        <Txt>{a.loaded ? '伙伴暂不可用。' : '正在读取伙伴…'}</Txt>
        <Act label="返回通讯录" onPress={() => router.replace('/')} />
      </Page>
    );
  const sec = a.started ? Math.max(0, Math.floor((now - a.started) / 1000)) : 0;
  const visible = a.lines.filter(
    (l) => (l.text || l.interrupted) && (sub === 0 || (sub === 1 && l.role === 'assistant')),
  );
  return (
    <Page>
      <View style={s.between}>
        <Text style={s.headline}>语音通话</Text>
        <Txt small>
          {String(Math.floor(sec / 60)).padStart(2, '0')}:{String(sec % 60).padStart(2, '0')}
        </Txt>
      </View>
      <View style={call.stage}>
        <View
          style={{
            padding: 12,
            borderWidth: 1,
            borderRadius: 100,
            borderColor: '#b5c7b6',
            transform: [{ scale: 1 + Math.min(a.level, 0.12) }],
          }}
        >
          <Avatar id={p.id} name={p.name} size={116} />
        </View>
        <Title>{p.name}</Title>
        <Txt small>{p.relationship}</Txt>
        <Text accessibilityLiveRegion="polite" style={s.text}>
          {a.phase === 'speaking' ? p.name + ' 正在说' : stateNames[a.phase]}
        </Text>
        {active ? (
          <View style={call.controls}>
            <Control
              icon={a.muted ? 'mic-off' : 'mic'}
              selected={a.muted}
              label={a.muted ? '取消静音' : '静音'}
              onPress={a.toggleMute}
            />
            <Control label="挂断" icon="phone-off" end onPress={a.hangup} />
            <Control
              icon="life-buoy"
              label={a.helpBusy ? '准备中…' : '救生圈'}
              disabled={!a.started || a.helpBusy}
              onPress={a.help}
            />
          </View>
        ) : (
          <View style={s.row}>
            <Act label="重新拨号" kind="primary" onPress={() => a.dial(p)} />
            <Act label="返回通讯录" onPress={() => router.replace('/')} />
          </View>
        )}
        {!!a.callError && <Text style={s.notice}>{a.callError}</Text>}
      </View>
      {!!a.hints.length && active && (
        <View style={s.card}>
          {a.hints.map((h) => (
            <View key={h.targetText}>
              <Txt>{h.targetText}</Txt>
              <Txt small>{h.nativeHint}</Txt>
            </View>
          ))}
        </View>
      )}
      {!!a.helpError && <Text style={s.notice}>{a.helpError}</Text>}
      <View style={s.card}>
        <View style={s.between}>
          <Text style={s.headline}>通话字幕</Text>
          <Act label={['全部字幕', '只看对方', '盲听'][sub]} onPress={() => setSub((sub + 1) % 3)} />
        </View>
        {visible.length ? (
          visible.slice(-12).map((l) => (
            <View key={l.messageId}>
              <Txt small>{l.role === 'user' ? '我' : p.name}</Txt>
              <Txt>{l.text || '（已打断）'}</Txt>
            </View>
          ))
        ) : (
          <Txt small>{sub === 2 ? '盲听模式已开启' : '等待语音…'}</Txt>
        )}
      </View>
    </Page>
  );
}

const call = StyleSheet.create({
  stage: {
    backgroundColor: '#eaf0e7',
    borderRadius: 22,
    alignItems: 'center',
    paddingHorizontal: 16,
    paddingVertical: 36,
    gap: 10,
  },
  controls: { flexDirection: 'row', justifyContent: 'center', gap: 22, marginTop: 16 },
  control: { alignItems: 'center', gap: 6, minWidth: 55 },
  circle: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center' },
});
