import React, { useState } from 'react';
import {
  Modal,
  View,
  Text,
  ScrollView,
  TextInput,
  Pressable,
  KeyboardAvoidingView,
  Platform,
} from 'react-native';
import { router } from 'expo-router';
import { type DialOptions, type Persona, directoryGroup } from '@voicemate/shared';
import { useVoice } from './state';
import { api } from './connection';
import { Act, Avatar, Field, IconAction, Title, Txt, color, s } from './ui';

export function Sheet({ children, onClose }: { children: React.ReactNode; onClose(): void }) {
  return (
    <Modal transparent animationType="slide" onRequestClose={onClose}>
      <KeyboardAvoidingView
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(30,35,31,.32)' }}
      >
        <Pressable accessibilityLabel="关闭弹层" onPress={onClose} style={{ flex: 1 }} />
        <ScrollView
          keyboardShouldPersistTaps="handled"
          style={{
            maxHeight: '80%',
            flexGrow: 0,
            backgroundColor: color.paper,
            borderTopLeftRadius: 24,
            borderTopRightRadius: 24,
          }}
          contentContainerStyle={{
            width: '100%',
            maxWidth: 640,
            alignSelf: 'center',
            padding: 22,
            paddingBottom: 36,
            gap: 14,
          }}
        >
          {children}
        </ScrollView>
      </KeyboardAvoidingView>
    </Modal>
  );
}
export function TopicSheet({
  p,
  entry,
  onClose,
}: {
  p: Persona;
  entry: DialOptions['entryPoint'];
  onClose(): void;
}) {
  const a = useVoice(),
    [text, setText] = useState('');
  return (
    <Sheet onClose={onClose}>
      <View style={s.between}>
        <Title>带句话拨给 {p.name}</Title>
        <IconAction label="关闭" icon="x" onPress={onClose} />
      </View>
      <Txt small>只作用于这通开场，用中文写就行。</Txt>
      <View style={s.row}>
        {['随便聊聊你找话题', '吐槽今天一件事', '帮我顺一段话'].map((t) => (
          <Act key={t} label={t} onPress={() => setText(t)} />
        ))}
      </View>
      <TextInput
        accessibilityLabel="这次的话头"
        placeholder="比如：想顺下周五面试的自我介绍…"
        value={text}
        onChangeText={setText}
        maxLength={40}
        style={s.input}
      />
      <Act
        label="带这句话拨号"
        disabled={!text.trim()}
        kind="primary"
        onPress={() => {
          onClose();
          a.dial(p, p.mode, { entryPoint: entry, topicHint: text.trim() });
        }}
      />
    </Sheet>
  );
}
function CreatePartner({ onClose }: { onClose(): void }) {
  const a = useVoice(),
    [name, setName] = useState(''),
    [domain, setDomain] = useState(''),
    [character, setCharacter] = useState(''),
    [voice, setVoice] = useState('marin'),
    [group, setGroup] = useState<Persona['group']>('兴趣同好'),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function create() {
    if (busy) return;
    setBusy(true);
    try {
      const p = await api<Persona>(a.connection, '/personas?entry=corner', {
        method: 'POST',
        body: JSON.stringify({
          name: name.trim(),
          relationship: domain.trim() + '伙伴',
          domains: [domain.trim()],
          identity: domain.trim() + '领域的聊天伙伴',
          group,
          instructions: character.trim(),
          voice: voice.trim(),
          pace: 'relaxed',
          tts: 'openai',
          mode: 'native',
          edgeVoice: 'en-US-JennyNeural',
        }),
      });
      await a.refresh();
      onClose();
      router.push({ pathname: '/contacts/[personaId]', params: { personaId: p.id } });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Sheet onClose={onClose}>
      <View style={s.between}>
        <Title>创建专属伙伴</Title>
        <IconAction label="关闭" icon="x" onPress={onClose} />
      </View>
      <Field label="姓名" value={name} onChange={setName} />
      <Field label="专长领域" value={domain} onChange={setDomain} placeholder="例如：平面设计" />
      <View style={s.row}>
        {directoryGroup.options.map((g) => (
          <Act key={g} label={g} kind={group === g ? 'primary' : 'soft'} onPress={() => setGroup(g)} />
        ))}
      </View>
      <Field label="性格与说话方式" value={character} onChange={setCharacter} multi />
      <Field label="音色" value={voice} onChange={setVoice} />
      {!!error && <Text style={s.notice}>{error}</Text>}
      <Act
        kind="primary"
        label={busy ? '正在创建…' : '创建伙伴'}
        disabled={busy || ![name, domain, character, voice].every((s) => s.trim())}
        onPress={() => void create()}
      />
    </Sheet>
  );
}
export function Corner({
  onTopic,
  onPick,
  wide,
  selected,
  group,
  onGroup,
}: {
  group: string;
  onGroup(v: string): void;
  onTopic(p: Persona): void;
  onPick(p: Persona): void;
  wide: boolean;
  selected?: string;
}) {
  const a = useVoice(),
    [creating, setCreating] = useState(false);
  const partners = a.personas.filter((p) => group === '全部' || (p.group ?? '日常闲聊') === group);
  return (
    <View style={{ gap: 12 }}>
      <Txt small>挑个对胃口的人聊两句，聊过就存进通讯录。</Txt>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }}>
        {['全部', ...directoryGroup.options].map((g) => (
          <Act key={g} label={g} kind={g === group ? 'primary' : 'soft'} onPress={() => onGroup(g)} />
        ))}
      </ScrollView>
      {partners.map((p) => (
        <View key={p.id} style={[s.card, wide && selected === p.id && { borderColor: color.green }]}>
          <View style={s.row}>
            <Avatar id={p.portraitId ?? p.id} name={p.name} size={52} />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={s.headline}>{p.name}</Text>
              <Txt small>{p.relationship}</Txt>
            </View>
            {p.status === 'contact' && <Txt small>已在通讯录</Txt>}
          </View>
          {!!p.identity && <Txt>{p.identity}</Txt>}
          <Txt small>{[...(p.domains ?? []), p.voiceStyle].filter(Boolean).join(' · ')}</Txt>
          <View
            style={{
              alignSelf: 'flex-start',
              backgroundColor: color.paper,
              borderRadius: 12,
              paddingHorizontal: 12,
              paddingVertical: 6,
            }}
          >
            <Text numberOfLines={1} style={[s.small, { color: color.green }]}>
              “{p.microStatus}”
            </Text>
          </View>
          <View style={s.row}>
            <Act label="看简介" accessibilityLabel={'看 ' + p.name + ' 简介'} onPress={() => onPick(p)} />
            <IconAction icon="edit-3" label={'递个话头给 ' + p.name} onPress={() => onTopic(p)} />
            <Act
              kind="primary"
              label={p.status === 'contact' ? '直接拨号' : '打个招呼'}
              onPress={() => a.dial(p, p.mode, { entryPoint: 'corner' })}
            />
          </View>
        </View>
      ))}
      {!partners.length && <Txt small>这个分类里还没有伙伴。</Txt>}
      <Pressable
        accessibilityRole="button"
        onPress={() => setCreating(true)}
        style={({ pressed }) => [
          s.card,
          { alignItems: 'center', borderStyle: 'dashed', backgroundColor: pressed ? color.soft : color.card },
        ]}
      >
        <Text style={s.buttonText}>＋ 创建专属伙伴</Text>
      </Pressable>
      {creating && <CreatePartner onClose={() => setCreating(false)} />}
    </View>
  );
}
