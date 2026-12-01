import React, { useState } from 'react';
import { View, Text } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { useVoice } from '../src/state';
import { Page, Avatar, Act, Title, Txt, s, color, serif } from '../src/ui';
const introductions: Record<string, string> = {
  milo: '聊聊今天发生的小事。',
  iris: '说说最近让你挂心的事情。',
  leo: '从最近喜欢的一部电影聊起。',
};
export default function Home() {
  const a = useVoice(),
    [history, setHistory] = useState(false),
    [modes, setModes] = useState<Record<string, 'native' | 'cascade'>>({});
  useFocusEffect(
    React.useCallback(() => {
      if (a.loaded) void a.refresh();
    }, [a.loaded, a.refresh]),
  );
  return (
    <Page>
      <View style={s.between}>
        <View style={s.row}>
          <View style={{ backgroundColor: color.green, borderRadius: 10, padding: 7 }}>
            <Text style={{ color: '#e8efce', fontWeight: 'bold' }}>◖ıı◗</Text>
          </View>
          <Text style={{ fontFamily: serif, fontSize: 26, color: color.ink }}>VoiceMate</Text>
        </View>
        <Act label="设置" onPress={() => router.push('/settings')} />
      </View>
      <View style={{ marginTop: 12, gap: 5 }}>
        <Title>我的口语伙伴</Title>
        <Txt small>
          {a.personas.length
            ? '选一位伙伴，打个电话。'
            : a.loaded
              ? '连接你的服务后即可拨号。'
              : '正在读取伙伴…'}
        </Txt>
      </View>
      {!!a.error && <Text style={s.notice}>{a.error}</Text>}
      {!a.personas.length && a.loaded && (
        <Act label="连接服务" kind="primary" onPress={() => router.push('/settings')} />
      )}
      {a.personas.map((p) => {
        const last = p.lastCall,
          mode = modes[p.id] ?? p.mode;
        return (
          <View key={p.id} style={[s.card, p.id === 'milo' && { backgroundColor: '#e6eddf' }]}>
            <View style={s.row}>
              <Avatar id={p.id} name={p.name} size={76} />
              <View style={{ flex: 1, gap: 3 }}>
                <Text style={{ fontFamily: serif, fontSize: 28, color: color.ink }}>{p.name}</Text>
                <Txt small>{p.relationship}</Txt>
              </View>
              <Act label={'拨给 ' + p.name} kind="primary" onPress={() => a.dial(p, mode)} />
            </View>
            <Txt>{last ? last.preview || '这通电话暂无简报。' : introductions[p.id] || p.relationship}</Txt>
            <View style={s.between}>
              <Txt small>
                {last ? '上次通话 · ' + new Date(last.started).toLocaleDateString() : '尚未通话'}
              </Txt>
              <Act
                label={mode === 'native' ? 'OpenAI Realtime' : '级联语音'}
                onPress={() =>
                  setModes((old) => ({ ...old, [p.id]: mode === 'native' ? 'cascade' : 'native' }))
                }
              />
            </View>
          </View>
        );
      })}
      <View style={s.between}>
        <Text style={s.headline}>通话历史</Text>
        <Act label={history ? '收起记录' : '查看记录'} onPress={() => setHistory(!history)} />
      </View>
      {history && (
        <View style={s.card}>
          {!a.history.length && <Txt small>还没有通话记录。</Txt>}
          {a.history.map((h) => (
            <Act
              key={h.id}
              label={
                (h.name ?? a.personas.find((p) => p.id === h.persona)?.name ?? h.persona) +
                ' · ' +
                new Date(h.started).toLocaleString()
              }
              onPress={() => router.push({ pathname: '/review/[sessionId]', params: { sessionId: h.id } })}
            />
          ))}
          {!!a.cursor && (
            <Act
              label="更早的记录"
              onPress={() => void a.moreHistory().catch((e) => a.setError(e.message))}
            />
          )}
        </View>
      )}
    </Page>
  );
}
