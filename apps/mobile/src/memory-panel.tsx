import React, { useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import { type ContactProfile, type MemoryChange, type MemoryItem } from '@voicemate/shared';
import { Act, Field, Title, Txt, color, s } from './ui';
import { Sheet } from './corner';
import { api, type Connection } from './connection';

export function MemoryPanel({
  data,
  connection,
  onSaved,
  onError,
}: {
  data: ContactProfile;
  connection: Connection;
  onSaved(p: ContactProfile): void;
  onError(message: string): void;
}) {
  const [closed, setClosed] = useState(false),
    [form, setForm] = useState<'add' | MemoryItem>(),
    [text, setText] = useState(''),
    [kind, setKind] = useState<MemoryItem['kind']>('stable'),
    [sensitive, setSensitive] = useState(true),
    [saving, setSaving] = useState(false),
    [version, setVersion] = useState(0),
    [error, setError] = useState(''),
    [clearing, setClearing] = useState(false);
  const items = data.items ?? [],
    muted = items.filter((m) => m.muted);
  function edit(m?: MemoryItem) {
    setForm(m ?? 'add');
    setText(m?.contentZh ?? '');
    setKind(m?.kind ?? 'stable');
    setSensitive(m?.sensitivity !== 'normal');
    setVersion(data.memory.revision);
    setError('');
  }
  async function send(change: MemoryChange) {
    if (saving) return;
    setSaving(true);
    try {
      const p = await api<ContactProfile>(
        connection,
        '/personas/' + encodeURIComponent(data.persona.id) + '/memories',
        { method: 'POST', body: JSON.stringify(change) },
      );
      onSaved(p);
      setForm(undefined);
      setClearing(false);
      onError('');
    } catch (e) {
      setError((e as Error).message);
      onError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const row = (m: MemoryItem) => (
    <View key={m.id} style={{ gap: 6, paddingVertical: 10, borderTopWidth: 1, borderColor: color.line }}>
      <Txt>{m.contentZh}</Txt>
      <Txt small>
        {[
          new Date(m.date).toLocaleDateString(),
          m.manual ? '手动记录' : m.sourceMessage ? '通话记忆' : '历史简报',
          m.sensitivity === 'respond_only' ? '只在你提起时聊' : null,
          m.expires && m.expires <= Date.now() ? '已到期' : m.cooled && !m.muted ? '已冷却' : null,
        ]
          .filter(Boolean)
          .join(' · ')}
      </Txt>
      <View style={s.row}>
        {m.sourceSession && (
          <Act
            label="原通话"
            onPress={() =>
              router.push({ pathname: '/review/[sessionId]', params: { sessionId: m.sourceSession! } })
            }
          />
        )}
        {!m.muted && <Act label="编辑记忆" onPress={() => edit(m)} />}
        <Act
          label={m.muted ? '恢复' : '翻篇'}
          disabled={saving}
          onPress={() =>
            void send({ action: m.muted ? 'restore' : 'mute', id: m.id, revision: data.memory.revision })
          }
        />
      </View>
    </View>
  );
  return (
    <View style={s.card}>
      <View style={s.between}>
        <Text style={s.headline}>记忆</Text>
        <Act label="手动记一条" onPress={() => edit()} />
      </View>
      {(['ongoing', 'stable'] as const).map((k) => (
        <View key={k} style={{ gap: 4 }}>
          <Text style={s.text}>{k === 'ongoing' ? '近期动态' : '长期默契'}</Text>
          {items.some((m) => !m.muted && m.kind === k) ? (
            items.filter((m) => !m.muted && m.kind === k).map(row)
          ) : (
            <Txt small>{k === 'ongoing' ? '还没有近期动态。' : '还没有长期默契。'}</Txt>
          )}
        </View>
      ))}
      {muted.length > 0 && (
        <>
          <Act
            label={(closed ? '收起' : '查看') + '已翻篇的话题（' + muted.length + '）'}
            onPress={() => setClosed(!closed)}
          />
          {closed && muted.map(row)}
        </>
      )}
      <Act
        label="清空这位伙伴的记忆"
        disabled={saving}
        onPress={() => {
          setVersion(data.memory.revision);
          setError('');
          setClearing(true);
        }}
      />
      {clearing && (
        <Sheet
          onClose={() => {
            if (!saving) setClearing(false);
          }}
        >
          <Title>清空 {data.persona.name} 的记忆？</Title>
          <Txt>近期动态、长期默契和已翻篇的话题都会删除。伙伴关系、历史通话和表达本会保留。</Txt>
          {!!error && <Txt>{error}</Txt>}
          <View style={s.row}>
            <Act disabled={saving} label="取消" onPress={() => setClearing(false)} />
            <Act
              disabled={saving}
              kind="end"
              label="确认清空记忆"
              onPress={() => void send({ action: 'clear', revision: version })}
            />
          </View>
        </Sheet>
      )}
      {form && (
        <Sheet onClose={() => setForm(undefined)}>
          <Title>{form === 'add' ? '手动记一条' : '编辑记忆'}</Title>
          <Field label="内容" value={text} onChange={setText} multi />
          <View style={s.row}>
            <Act
              label="近期动态"
              kind={kind === 'ongoing' ? 'primary' : 'soft'}
              onPress={() => setKind('ongoing')}
            />
            <Act
              label="长期默契"
              kind={kind === 'stable' ? 'primary' : 'soft'}
              onPress={() => setKind('stable')}
            />
          </View>
          <Act
            label={sensitive ? '只在我提起时聊' : '可以自然提起'}
            onPress={() => setSensitive(!sensitive)}
          />
          {!!error && <Text style={s.notice}>{error}</Text>}
          <View style={s.row}>
            <Act
              label="保存记忆"
              kind="primary"
              disabled={saving || !text.trim()}
              onPress={() =>
                void send({
                  ...(form === 'add' ? { action: 'add' as const } : { action: 'edit' as const, id: form.id }),
                  contentZh: text.trim(),
                  kind,
                  sensitivity: sensitive ? 'respond_only' : 'normal',
                  revision: version,
                })
              }
            />
            <Act label="取消" onPress={() => setForm(undefined)} />
          </View>
        </Sheet>
      )}
    </View>
  );
}
