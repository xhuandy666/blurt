import React, { useEffect, useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ContactProfile, ContactEdit, Persona } from '@voicemate/shared';
import { api, type Connection } from '../../src/connection';
import { useVoice } from '../../src/state';
import { Act, Avatar, Back, Field, Page, Title, Txt, color, s, serif } from '../../src/ui';

function Contact({ id, connection }: { id: string; connection: Connection }) {
  const a = useVoice(),
    [data, setData] = useState<ContactProfile>(),
    [draft, setDraft] = useState<Persona>(),
    [notes, setNotes] = useState(''),
    [editing, setEditing] = useState(false),
    [prefs, setPrefs] = useState(false),
    [saving, setSaving] = useState(false),
    [err, setErr] = useState(''),
    [notice, setNotice] = useState(''),
    [reload, setReload] = useState(0);
  const base = '/personas/' + encodeURIComponent(id) + '/profile';
  useEffect(() => {
    let active = true;
    api<ContactProfile>(connection, base)
      .then((p) => {
        if (active) {
          setData(p);
          setEditing(false);
          setErr('');
        }
      })
      .catch((e) => {
        if (active) setErr(e.message);
      });
    return () => {
      active = false;
    };
  }, [connection, base, reload]);
  function edit() {
    if (!data) return;
    setDraft({ ...data.persona });
    setNotes(data.memory.notes.join('\n'));
    setEditing(true);
    setPrefs(false);
    setNotice('');
    setErr('');
  }
  async function save() {
    if (!data || !draft || saving) return;
    const change: ContactEdit = { persona: {} };
    for (const key of ['name', 'relationship', 'instructions', 'voice', 'edgeVoice'] as const)
      if (draft[key].trim() !== data.persona[key]) change.persona[key] = draft[key].trim();
    if (draft.mode !== data.persona.mode) change.persona.mode = draft.mode;
    if (draft.pace !== data.persona.pace) change.persona.pace = draft.pace;
    if (draft.tts !== data.persona.tts) change.persona.tts = draft.tts;
    if (notes !== data.memory.notes.join('\n'))
      change.memory = { notes, revision: data.memory.revision, through: data.memory.through };
    if (!Object.keys(change.persona).length && !change.memory) {
      setEditing(false);
      return;
    }
    setSaving(true);
    setErr('');
    try {
      const updated = await api<ContactProfile>(connection, base, {
        method: 'PATCH',
        body: JSON.stringify(change),
      });
      setData(updated);
      setEditing(false);
      setNotice('已保存，下次通话生效。');
      await a.refresh();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
  const field = (key: 'name' | 'relationship' | 'instructions' | 'voice' | 'edgeVoice', label: string) =>
    draft && (
      <Field
        label={label}
        value={draft[key]}
        multi={key === 'instructions'}
        onChange={(v) => setDraft({ ...draft, [key]: v })}
      />
    );
  return (
    <Page>
      <View style={s.between}>
        <Back onPress={() => router.replace('/')} />
        {data && !editing && <Act label="编辑" onPress={edit} />}
      </View>
      <Title>个人信息</Title>
      {!!err && (
        <View style={s.row}>
          <Text style={s.notice}>{err}</Text>
          <Act
            label="重新载入资料"
            onPress={() => {
              setNotice('');
              setReload((v) => v + 1);
            }}
          />
        </View>
      )}
      {!data && !err && <Txt small>正在读取资料…</Txt>}
      {data && (
        <>
          <View style={c.identity}>
            <Avatar id={id} name={data.persona.name} size={78} />
            <View style={{ flex: 1, gap: 4 }}>
              <Text style={c.name}>{data.persona.name}</Text>
              <Txt small>{data.persona.relationship}</Txt>
            </View>
          </View>
          {editing && draft ? (
            <>
              <View style={s.card}>
                {field('name', '姓名')}
                {field('relationship', '关系')}
                {field('instructions', '人设')}
                {draft.mode === 'native' && (
                  <>
                    <Txt small>通话节奏 · 下次拨号生效</Txt>
                    <View style={s.row}>
                      {(['relaxed', 'natural'] as const).map((pace) => (
                        <Act
                          key={pace}
                          label={pace === 'relaxed' ? '慢聊' : '自然'}
                          kind={(draft.pace ?? 'relaxed') === pace ? 'primary' : 'soft'}
                          onPress={() => setDraft({ ...draft, pace })}
                        />
                      ))}
                    </View>
                    <Txt small>
                      {draft.pace === 'natural' ? '接话更紧凑，适合随口聊。' : '想词时多留一点空白。'}
                    </Txt>
                  </>
                )}
              </View>
              <View style={s.card}>
                <Field
                  label="记忆"
                  value={notes}
                  onChange={setNotes}
                  multi
                  placeholder="每行写一条想让对方记住的事"
                />
                <Txt small>每行一条。清空后保存即可移除已有记忆。</Txt>
              </View>
              <Act label={prefs ? '收起通话偏好' : '通话偏好'} onPress={() => setPrefs(!prefs)} />
              {prefs && (
                <View style={s.card}>
                  <Act
                    label={draft.mode === 'native' ? '通话模式 · 实时语音' : '通话模式 · 级联语音'}
                    onPress={() =>
                      setDraft({ ...draft, mode: draft.mode === 'native' ? 'cascade' : 'native' })
                    }
                  />
                  {field('voice', 'OpenAI 音色')}
                  <Act
                    label={'级联朗读 · ' + (draft.tts === 'edge' ? 'Edge' : 'OpenAI 兼容')}
                    onPress={() => setDraft({ ...draft, tts: draft.tts === 'edge' ? 'openai' : 'edge' })}
                  />
                  {draft.tts === 'edge' && field('edgeVoice', 'Edge 音色')}
                </View>
              )}
              <View style={s.row}>
                <Act
                  label={saving ? '正在保存…' : '保存个人信息'}
                  kind="primary"
                  disabled={
                    saving || !draft.name.trim() || !draft.relationship.trim() || !draft.instructions.trim()
                  }
                  onPress={() => void save()}
                />
                <Act
                  label="取消"
                  disabled={saving}
                  onPress={() => {
                    setEditing(false);
                    setErr('');
                  }}
                />
              </View>
            </>
          ) : (
            <>
              {data.persona.mode === 'native' && (
                <View style={s.between}>
                  <Txt>通话节奏 · {data.persona.pace === 'natural' ? '自然' : '慢聊'}</Txt>
                  <Act label="语音通话" onPress={() => a.dial(data.persona)} />
                </View>
              )}
              <View style={c.section}>
                <Text style={c.label}>人设</Text>
                <Txt>{data.persona.instructions}</Txt>
              </View>
              <View style={c.section}>
                <Text style={c.label}>记忆</Text>
                {data.memory.notes.length ? (
                  data.memory.notes.map((n) => (
                    <View key={n} style={c.note}>
                      <View style={c.dot} />
                      <View style={{ flex: 1 }}>
                        <Txt>{n}</Txt>
                      </View>
                    </View>
                  ))
                ) : (
                  <Act label="添加记忆" onPress={edit} />
                )}
              </View>
            </>
          )}
        </>
      )}
      {!!notice && <Txt small>{notice}</Txt>}
    </Page>
  );
}
export default function ContactPage() {
  const { personaId } = useLocalSearchParams<{ personaId: string }>(),
    a = useVoice();
  if (!a.loaded)
    return (
      <Page>
        <Txt small>正在读取资料…</Txt>
      </Page>
    );
  return <Contact key={personaId + '@' + a.connection.origin} id={personaId} connection={a.connection} />;
}
const c = StyleSheet.create({
  identity: { flexDirection: 'row', alignItems: 'center', gap: 20, paddingVertical: 18 },
  name: { color: color.ink, fontFamily: serif, fontSize: 35 },
  section: { borderTopWidth: 1, borderColor: color.line, paddingVertical: 17, gap: 12 },
  label: { fontSize: 17, fontWeight: '600', color: color.ink },
  note: { flexDirection: 'row', alignItems: 'flex-start', gap: 10 },
  dot: { width: 5, height: 5, borderRadius: 3, backgroundColor: '#7b927c', marginTop: 9 },
});
