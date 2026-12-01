import React, { useState } from 'react';
import { View, Text, Pressable, TextInput, Image, StyleSheet, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { Persona } from '@voicemate/shared';
import { useVoice } from '../src/state';
import {
  Page,
  Avatar,
  Icon,
  IconAction,
  Act,
  Txt,
  color,
  serif,
  s,
  pictures,
  type IconName,
} from '../src/ui';

function profile(id: string) {
  router.push({ pathname: '/contacts/[personaId]', params: { personaId: id } });
}
function Brand() {
  return (
    <View style={d.brand}>
      <View style={d.mark}>
        {[9, 19, 13, 23, 10].map((h, i) => (
          <View key={i} style={{ height: h, width: 2.5, borderRadius: 2, backgroundColor: '#f0f3d7' }} />
        ))}
      </View>
      <Text style={d.wordmark}>VoiceMate</Text>
    </View>
  );
}
function ContactCard({ p, onCall }: { p: Persona; onCall: () => void }) {
  const accent = p.id === 'iris' ? '#513d35' : p.id === 'leo' ? '#484735' : '#214a3d';
  return (
    <View style={d.detail}>
      <View style={[d.hero, { backgroundColor: accent }]}>
        <View style={d.heroText}>
          <Text style={d.heroRole}>{p.relationship}</Text>
          <Text adjustsFontSizeToFit numberOfLines={2} style={d.heroName}>
            {p.name}
          </Text>
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={'与 ' + p.name + ' 语音通话'}
            onPress={onCall}
            style={({ pressed }) => [d.heroButton, { opacity: pressed ? 0.8 : 1 }]}
          >
            <Icon name="phone" size={16} />
            <Text style={{ color: color.ink, fontWeight: '600' }}>语音通话</Text>
          </Pressable>
        </View>
        {pictures[p.id] ? (
          <Image accessible={false} source={pictures[p.id]} resizeMode="cover" style={d.portrait} />
        ) : (
          <View style={[d.portrait, { alignItems: 'center', justifyContent: 'center' }]}>
            <Avatar name={p.name} id={p.id} size={95} />
          </View>
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={'查看 ' + p.name + ' 的个人信息'}
        onPress={() => profile(p.id)}
        style={({ pressed }) => [d.info, { backgroundColor: pressed ? color.soft : color.card }]}
      >
        <View style={d.docIcon}>
          <Icon name="user" size={21} />
        </View>
        <View style={{ flex: 1, gap: 3 }}>
          <Text style={d.infoTitle}>个人信息</Text>
          <Txt small>人设与记忆</Txt>
        </View>
        <Icon name="chevron-right" tint={color.muted} size={18} />
      </Pressable>
    </View>
  );
}
export default function Home() {
  const a = useVoice(),
    wide = useWindowDimensions().width >= 800;
  const [tab, setTab] = useState<'contacts' | 'recent'>('contacts'),
    [query, setQuery] = useState(''),
    [selected, setSelected] = useState('');
  useFocusEffect(
    React.useCallback(() => {
      if (a.loaded) void a.refresh();
    }, [a.loaded, a.refresh]),
  );
  const needle = query.trim().toLocaleLowerCase();
  const visible = a.personas.filter((p) =>
    (p.name + ' ' + p.relationship).toLocaleLowerCase().includes(needle),
  );
  const active = visible.find((p) => p.id === selected) ?? visible[0];
  const tabs = [
    ['contacts', '联系人', 'users'],
    ['recent', '最近通话', 'clock'],
  ] as const;
  return (
    <Page wide>
      <View style={d.top}>
        <Brand />
        <IconAction label="设置" icon="settings" onPress={() => router.push('/settings')} />
      </View>
      <View style={[d.heading, { marginTop: wide ? 30 : 12 }]}>
        <Text accessibilityRole="header" style={[d.title, { fontSize: wide ? 46 : 36 }]}>
          通讯录
        </Text>
      </View>
      <View style={d.tabs}>
        {tabs.map(([id, label, icon]) => (
          <Pressable
            key={id}
            accessibilityRole="button"
            accessibilityLabel={label}
            accessibilityState={{ selected: tab === id }}
            onPress={() => setTab(id)}
            style={[d.tab, tab === id && d.tabActive]}
          >
            <Icon name={icon as IconName} size={16} tint={tab === id ? '#fff' : color.muted} />
            <Text style={[d.tabText, tab === id && { color: '#fff' }]}>{label}</Text>
          </Pressable>
        ))}
      </View>
      {!!a.error && <Text style={s.notice}>{a.error}</Text>}
      {tab === 'contacts' ? (
        <View style={[d.columns, wide && { flexDirection: 'row', gap: 30 }]}>
          <View style={[d.list, wide && { width: '39%' }]}>
            <View style={d.search}>
              <Icon name="search" size={17} tint={color.muted} />
              <TextInput
                accessibilityLabel="搜索联系人"
                placeholder="搜索姓名或关系"
                placeholderTextColor={color.muted}
                value={query}
                onChangeText={setQuery}
                autoCapitalize="none"
                autoCorrect={false}
                style={d.searchInput}
              />
              {!!query && (
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel="清空搜索"
                  hitSlop={8}
                  onPress={() => setQuery('')}
                >
                  <Icon name="x" size={16} />
                </Pressable>
              )}
            </View>
            <View style={d.listHeading}>
              <Text style={d.listTitle}>{needle ? '搜索结果' : '全部联系人'}</Text>
              <Text style={d.count}>{visible.length}</Text>
            </View>
            {visible.map((p) => {
              const picked = wide && active?.id === p.id;
              return (
                <View key={p.id} style={[d.contact, picked && d.chosen]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={p.name + ' 的个人信息'}
                    accessibilityState={wide ? { selected: picked } : undefined}
                    onPress={() => (wide ? setSelected(p.id) : profile(p.id))}
                    style={({ pressed }) => [d.contactMain, { opacity: pressed ? 0.75 : 1 }]}
                  >
                    <Avatar id={p.id} name={p.name} size={54} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text numberOfLines={1} style={d.contactName}>
                        {p.name}
                      </Text>
                      <Txt small>
                        {p.relationship}
                        {p.lastCall ? ' · ' + new Date(p.lastCall.started).toLocaleDateString() : ''}
                      </Txt>
                    </View>
                  </Pressable>
                  <IconAction label={'拨给 ' + p.name} icon="phone" onPress={() => a.dial(p)} />
                </View>
              );
            })}
            {!visible.length && (
              <View style={d.empty}>
                <Txt small>
                  {needle
                    ? '没有匹配的联系人。'
                    : a.loaded
                      ? '连接服务后即可查看联系人。'
                      : '正在读取联系人…'}
                </Txt>
                {!needle && a.loaded && <Act label="连接服务" onPress={() => router.push('/settings')} />}
              </View>
            )}
          </View>
          {wide && active && <ContactCard p={active} onCall={() => a.dial(active)} />}
        </View>
      ) : (
        <View style={d.history}>
          {!a.history.length ? (
            <View style={d.empty}>
              <Icon name="clock" tint={color.muted} />
              <Txt small>通话记录会出现在这里。</Txt>
            </View>
          ) : (
            a.history.map((h) => {
              const name = h.name ?? a.personas.find((p) => p.id === h.persona)?.name ?? h.persona;
              const date = new Date(h.started).toLocaleString();
              return (
                <Pressable
                  key={h.id}
                  accessibilityRole="button"
                  accessibilityLabel={name + ' · ' + date}
                  onPress={() =>
                    router.push({ pathname: '/review/[sessionId]', params: { sessionId: h.id } })
                  }
                  style={({ pressed }) => [d.historyRow, pressed && { backgroundColor: color.soft }]}
                >
                  <Avatar id={h.persona} name={name} size={46} />
                  <View style={{ flex: 1, gap: 2 }}>
                    <Text style={d.infoTitle}>{name}</Text>
                    <Txt small>{date}</Txt>
                    {!!h.preview && (
                      <Text numberOfLines={1} style={s.small}>
                        {h.preview}
                      </Text>
                    )}
                  </View>
                  <Icon name="chevron-right" size={17} />
                </Pressable>
              );
            })
          )}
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
const d = StyleSheet.create({
  top: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingBottom: 18,
    borderBottomWidth: 1,
    borderColor: color.line,
  },
  brand: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  mark: {
    width: 37,
    height: 37,
    borderRadius: 12,
    backgroundColor: color.green,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 2.5,
  },
  wordmark: { fontFamily: serif, color: color.ink, fontSize: 26, letterSpacing: -0.9 },
  heading: { marginBottom: 2 },
  title: { color: color.ink, fontWeight: '600', letterSpacing: -1.4 },
  tabs: {
    flexDirection: 'row',
    padding: 4,
    gap: 3,
    alignSelf: 'flex-start',
    borderRadius: 24,
    backgroundColor: '#e9ede7',
    marginBottom: 12,
  },
  tab: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    borderRadius: 21,
    paddingHorizontal: 18,
    minHeight: 38,
  },
  tabActive: { backgroundColor: color.green },
  tabText: { color: color.muted, fontWeight: '600', fontSize: 14 },
  columns: { gap: 22, alignItems: 'stretch' },
  list: { gap: 4 },
  search: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    borderWidth: 1,
    borderColor: color.line,
    borderRadius: 12,
    paddingHorizontal: 14,
    backgroundColor: color.card,
    minHeight: 46,
  },
  searchInput: { flex: 1, minWidth: 0, color: color.ink, paddingVertical: 10, fontSize: 14 },
  listHeading: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    marginTop: 17,
    marginBottom: 7,
  },
  listTitle: { fontWeight: '600', fontSize: 13, color: color.muted },
  count: { color: color.muted, fontSize: 13, fontVariant: ['tabular-nums'] },
  contact: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 10,
    borderRadius: 13,
    minHeight: 82,
    gap: 8,
  },
  chosen: { backgroundColor: '#e5ede2' },
  contactMain: { flexDirection: 'row', alignItems: 'center', gap: 15, flex: 1, paddingVertical: 10 },
  contactName: { fontSize: 23, color: color.ink, fontFamily: serif },
  detail: {
    flex: 1,
    minWidth: 0,
    borderRadius: 20,
    alignSelf: 'flex-start',
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: color.line,
  },
  hero: { flexDirection: 'row', height: 288 },
  heroText: {
    flex: 1,
    paddingVertical: 29,
    paddingHorizontal: 25,
    justifyContent: 'center',
    alignItems: 'flex-start',
  },
  heroRole: { fontSize: 14, color: '#e3ebdf' },
  heroName: {
    fontFamily: serif,
    fontSize: 54,
    letterSpacing: -1.8,
    color: '#fffdf4',
    marginTop: 5,
    marginBottom: 20,
  },
  heroButton: {
    flexDirection: 'row',
    gap: 8,
    alignItems: 'center',
    paddingHorizontal: 17,
    minHeight: 42,
    borderRadius: 22,
    backgroundColor: '#f6f7ee',
  },
  portrait: { width: '44%', height: '100%' },
  info: { padding: 19, flexDirection: 'row', alignItems: 'center', gap: 13 },
  docIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    backgroundColor: color.soft,
    alignItems: 'center',
    justifyContent: 'center',
  },
  infoTitle: { color: color.ink, fontSize: 16, fontWeight: '600' },
  empty: { padding: 24, gap: 12, alignItems: 'center' },
  history: { gap: 2, maxWidth: 730 },
  historyRow: {
    minHeight: 76,
    paddingVertical: 12,
    paddingHorizontal: 8,
    borderBottomWidth: 1,
    borderColor: color.line,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 14,
  },
});
