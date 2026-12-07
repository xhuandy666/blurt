import React, { useState } from 'react';
import { View, Text, Pressable, TextInput, Image, StyleSheet, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { Persona } from '@voicemate/shared';
import { Corner, TopicSheet } from '../src/corner';
import { Review } from '../src/review';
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
      <Text style={d.wordmark}>Blurt</Text>
    </View>
  );
}
function ContactCard({ p, onCall }: { p: Persona; onCall: () => void }) {
  const portrait = pictures[p.portraitId ?? p.id];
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
        {portrait ? (
          <Image accessible={false} source={portrait} resizeMode="cover" style={d.portrait} />
        ) : (
          <View style={[d.portrait, { alignItems: 'center', justifyContent: 'center' }]}>
            <Avatar name={p.name} id={p.portraitId ?? p.id} size={95} />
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
          <Txt small>{p.identity || p.relationship}</Txt>
          <Txt small>{p.microStatus}</Txt>
        </View>
        <Icon name="chevron-right" tint={color.muted} size={18} />
      </Pressable>
    </View>
  );
}
export default function Home() {
  const a = useVoice(),
    wide = useWindowDimensions().width >= 768;
  const [tab, setTab] = useState<'contacts' | 'recent' | 'corner'>('contacts'),
    [query, setQuery] = useState(''),
    [selected, setSelected] = useState(''),
    [topic, setTopic] = useState<Persona>(),
    [recent, setRecent] = useState(''),
    [group, setGroup] = useState('全部');
  useFocusEffect(
    React.useCallback(() => {
      if (a.loaded) void a.refresh();
    }, [a.loaded, a.refresh]),
  );
  const needle = query.trim().toLocaleLowerCase();
  const contacts = a.personas.filter((p) => p.status !== 'directory');
  const visible = contacts.filter((p) =>
    (p.name + ' ' + p.relationship).toLocaleLowerCase().includes(needle),
  );
  const pool =
    tab === 'corner'
      ? a.personas.filter((p) => group === '全部' || (p.group ?? '日常闲聊') === group)
      : visible;
  const active = pool.find((p) => p.id === selected) ?? pool[0];
  const recentId = a.history.find((h) => h.id === recent)?.id ?? a.history[0]?.id;
  const tabs = [
    ['contacts', '通讯录', 'users'],
    ['recent', '最近通话', 'clock'],
    ['corner', '街角', 'compass'],
  ] as const;
  return (
    <Page
      wide
      footer={
        <View style={[d.tabs, { alignSelf: 'center', marginBottom: 4 }]}>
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
      }
    >
      <View style={d.top}>
        <Brand />
        <View style={s.row}>
          {a.bookStats?.unlocked && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={'表达本，' + a.bookStats.count + ' 条'}
              onPress={() => router.push('/expressions')}
              style={[s.row, { minHeight: 44, paddingHorizontal: 10 }]}
            >
              <Icon name="book-open" size={19} />
              <Txt small>{a.bookStats.count}</Txt>
            </Pressable>
          )}
          <IconAction label="设置" icon="settings" onPress={() => router.push('/settings')} />
        </View>
      </View>
      <View style={[d.heading, { marginTop: wide ? 30 : 12 }]}>
        <Text accessibilityRole="header" style={[d.title, { fontSize: wide ? 46 : 36 }]}>
          {tabs.find(([id]) => id === tab)?.[1]}
        </Text>
      </View>
      {!!a.error && <Text style={s.notice}>{a.error}</Text>}
      {tab === 'contacts' ? (
        <View style={[d.columns, wide && { flexDirection: 'row', gap: 30 }]}>
          <View style={[d.list, wide && { width: 360 }]}>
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
              if (!wide && !needle && visible.length === 1 && pictures[p.portraitId ?? p.id])
                return (
                  <View key={p.id} style={d.feature}>
                    <Image
                      accessible={false}
                      source={pictures[p.portraitId ?? p.id]}
                      style={d.featurePortrait}
                      resizeMode="cover"
                    />
                    <View style={d.featureBody}>
                      <Pressable
                        accessibilityRole="button"
                        accessibilityLabel={p.name + ' 的个人信息'}
                        style={({ pressed }) => [d.featureIdentity, { opacity: pressed ? 0.75 : 1 }]}
                        onPress={() => profile(p.id)}
                      >
                        <Text style={d.featureRole}>{p.relationship}</Text>
                        <Text numberOfLines={2} style={d.featureName}>
                          {p.name}
                        </Text>
                        {!!p.microStatus && (
                          <Text numberOfLines={2} style={d.featureStatus}>
                            {p.microStatus}
                          </Text>
                        )}
                      </Pressable>
                      <View style={d.featureActions}>
                        <Pressable
                          accessibilityRole="button"
                          accessibilityLabel={'拨给 ' + p.name}
                          style={({ pressed }) => [d.callPill, { opacity: pressed ? 0.8 : 1 }]}
                          onPress={() => a.dial(p, p.mode, { entryPoint: 'contacts' })}
                        >
                          <Icon name="phone" size={16} tint={color.green} />
                          <Text style={d.callLabel}>语音通话</Text>
                        </Pressable>
                        <IconAction
                          label={'递个话头给 ' + p.name}
                          icon="edit-3"
                          onPress={() => setTopic(p)}
                        />
                      </View>
                    </View>
                  </View>
                );
              return (
                <View key={p.id} style={[d.contact, picked && d.chosen]}>
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={p.name + ' 的个人信息'}
                    accessibilityState={wide ? { selected: picked } : undefined}
                    onPress={() => (wide ? setSelected(p.id) : profile(p.id))}
                    style={({ pressed }) => [d.contactMain, { opacity: pressed ? 0.75 : 1 }]}
                  >
                    <Avatar id={p.portraitId ?? p.id} name={p.name} size={54} />
                    <View style={{ flex: 1, gap: 2 }}>
                      <Text numberOfLines={1} style={d.contactName}>
                        {p.name}
                      </Text>
                      <Txt small>
                        {p.relationship} · {p.microStatus}
                      </Txt>
                    </View>
                  </Pressable>
                  <IconAction label={'递个话头给 ' + p.name} icon="edit-3" onPress={() => setTopic(p)} />
                  <IconAction
                    primary
                    label={'拨给 ' + p.name}
                    icon="phone"
                    onPress={() => a.dial(p, p.mode, { entryPoint: 'contacts' })}
                  />
                </View>
              );
            })}
            {!needle && contacts.length === 1 && contacts[0].id === 'milo' && !contacts[0].met && (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel="去街角逛逛"
                onPress={() => setTab('corner')}
                style={({ pressed }) => [d.cornerLink, pressed && { backgroundColor: color.soft }]}
              >
                <Icon name="compass" size={19} tint={color.green} />
                <Text style={d.cornerLabel}>去街角逛逛</Text>
                <Icon name="chevron-right" size={16} tint={color.muted} />
              </Pressable>
            )}
            {!visible.length && (
              <View style={d.empty}>
                <Txt small>
                  {needle
                    ? '没有匹配的联系人。'
                    : a.loaded
                      ? a.health
                        ? '通讯录里还没有伙伴。'
                        : '连接服务后即可查看联系人。'
                      : '正在读取联系人…'}
                </Txt>
                {!needle && a.loaded && (
                  <Act
                    label={a.health ? '去街角逛逛' : '连接服务'}
                    onPress={() => (a.health ? setTab('corner') : router.push('/settings'))}
                  />
                )}
              </View>
            )}
          </View>
          {wide && active && (
            <ContactCard p={active} onCall={() => a.dial(active, active.mode, { entryPoint: 'contacts' })} />
          )}
        </View>
      ) : tab === 'corner' ? (
        <View style={[d.columns, wide && { flexDirection: 'row', gap: 24 }]}>
          <View style={wide ? { width: 360 } : undefined}>
            <Corner
              group={group}
              onGroup={setGroup}
              wide={wide}
              selected={active?.id}
              onPick={(p) => (wide ? setSelected(p.id) : profile(p.id))}
              onTopic={setTopic}
            />
          </View>
          {wide && active && (
            <ContactCard p={active} onCall={() => a.dial(active, active.mode, { entryPoint: 'corner' })} />
          )}
        </View>
      ) : (
        <View style={[d.columns, wide && { flexDirection: 'row', gap: 24 }]}>
          <View style={[d.history, wide && { width: 360 }]}>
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
                      wide
                        ? setRecent(h.id)
                        : router.push({ pathname: '/review/[sessionId]', params: { sessionId: h.id } })
                    }
                    style={({ pressed }) => [d.historyRow, pressed && { backgroundColor: color.soft }]}
                  >
                    <Avatar
                      id={h.portraitId ?? a.personas.find((p) => p.id === h.persona)?.portraitId ?? h.persona}
                      name={name}
                      size={46}
                    />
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
          {wide && !!recentId && (
            <View style={{ flex: 1, minWidth: 0 }}>
              <Review key={recentId} id={recentId} embedded />
            </View>
          )}
        </View>
      )}
      {topic && (
        <TopicSheet
          p={topic}
          entry={tab === 'corner' ? 'corner' : 'contacts'}
          onClose={() => setTopic(undefined)}
        />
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
  title: { color: color.ink, fontWeight: '600', letterSpacing: -1.4, fontFamily: serif },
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
    minHeight: 48,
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
  feature: {
    backgroundColor: '#254837',
    borderRadius: 22,
    flexDirection: 'row',
    overflow: 'hidden',
    minHeight: 186,
  },
  featurePortrait: { width: '35%', alignSelf: 'stretch', height: '100%' },
  featureBody: {
    flex: 1,
    minWidth: 0,
    paddingVertical: 14,
    paddingHorizontal: 13,
    justifyContent: 'space-between',
    gap: 7,
  },
  featureIdentity: { gap: 3, paddingVertical: 2 },
  featureRole: { fontSize: 12, lineHeight: 17, color: '#C7DDCA' },
  featureName: { color: '#FFFFF7', fontFamily: serif, fontSize: 33, lineHeight: 39 },
  featureStatus: { fontSize: 13, lineHeight: 19, color: '#E3EBDC' },
  featureActions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 5 },
  callPill: {
    minHeight: 44,
    paddingHorizontal: 10,
    backgroundColor: '#F2F6E8',
    borderRadius: 22,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
  },
  callLabel: { fontSize: 13, fontWeight: '600', color: color.green },
  cornerLink: {
    flexDirection: 'row',
    gap: 14,
    alignItems: 'center',
    minHeight: 56,
    paddingHorizontal: 12,
    marginTop: 8,
    borderBottomWidth: 1,
    borderColor: color.line,
  },
  cornerLabel: { flex: 1, color: color.ink, fontSize: 15 },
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
