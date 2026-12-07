import React, { useEffect, useState } from 'react';
import { Text, View, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ContactProfile, ContactEdit, Persona } from '@voicemate/shared';
import { api, type Connection } from '../../src/connection';
import { MemoryPanel } from '../../src/memory-panel';
import { Sheet } from '../../src/corner';
import Clip from '../../src/clip';
import { useVoice } from '../../src/state';
import { Act, Avatar, Back, Field, Page, Title, Txt, color, s, serif } from '../../src/ui';

function Contact({ id, connection }: { id: string; connection: Connection }) {
  const a = useVoice(),
    [data, setData] = useState<ContactProfile>(),
    [draft, setDraft] = useState<Persona>(),
    [domains, setDomains] = useState(''),
    [moving, setMoving] = useState(false),
    [clear, setClear] = useState(false),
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
    setDomains(data.persona.domains?.join('、') ?? '');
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
    const tags = domains
      .split(/[,，、]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (tags.length > 2) {
      setErr('最多填写两个专长。');
      return;
    }
    if (tags.join('、') !== (data.persona.domains ?? []).join('、')) change.persona.domains = tags;
    for (const key of ['identity', 'voiceStyle'] as const)
      if ((draft[key] ?? '').trim() !== (data.persona[key] ?? ''))
        change.persona[key] = (draft[key] ?? '').trim();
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
            <Avatar id={data.persona.portraitId ?? id} name={data.persona.name} size={78} />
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
                <Field
                  label="一句话简介"
                  value={draft.identity ?? ''}
                  onChange={(identity) => setDraft({ ...draft, identity })}
                />
                <Field label="专长（最多两个）" value={domains} onChange={setDomains} />
                <Field
                  label="说话风格"
                  value={draft.voiceStyle ?? ''}
                  onChange={(voiceStyle) => setDraft({ ...draft, voiceStyle })}
                />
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
              <Act label={prefs ? '收起通话偏好' : '通话偏好'} onPress={() => setPrefs(!prefs)} />
              {prefs && (
                <View style={s.card}>
                  <Act
                    label={draft.mode === 'native' ? '通话模式 · 实时语音' : '通话模式 · 级联语音'}
                    onPress={() =>
                      setDraft({ ...draft, mode: draft.mode === 'native' ? 'cascade' : 'native' })
                    }
                  />
                  {field('voice', '音色')}
                  {draft.mode === 'native' && (
                    <Clip
                      key={draft.voice}
                      connection={connection}
                      label="试听这个音色"
                      path={
                        '/personas/' +
                        encodeURIComponent(id) +
                        '/voice-sample?mode=native&voice=' +
                        encodeURIComponent(draft.voice)
                      }
                    />
                  )}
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
              <View style={s.between}>
                <Txt>
                  {data.persona.relationship} · {data.persona.pace === 'natural' ? '自然' : '慢聊'}
                </Txt>
                <Act
                  label={data.persona.status === 'directory' ? '去打个招呼' : '语音通话'}
                  kind="primary"
                  onPress={() => a.dial(data.persona, data.persona.mode, { entryPoint: 'profile' })}
                />
              </View>
              <View style={c.section}>
                <Text style={c.label}>人设</Text>
                {!!data.persona.identity && <Txt>{data.persona.identity}</Txt>}
                <Txt>{data.persona.instructions}</Txt>
                {!!data.persona.domains?.length && <Txt small>{data.persona.domains.join(' · ')}</Txt>}
                <Clip
                  key={data.persona.voice + data.persona.edgeVoice}
                  label="试听这个音色"
                  connection={connection}
                  path={
                    '/personas/' +
                    encodeURIComponent(id) +
                    '/voice-sample?voice=' +
                    encodeURIComponent(
                      data.persona.mode === 'cascade' && data.persona.tts === 'edge'
                        ? data.persona.edgeVoice
                        : data.persona.voice,
                    )
                  }
                />
              </View>
              <MemoryPanel
                data={data}
                connection={connection}
                onSaved={(p) => {
                  setData(p);
                  void a.refresh();
                }}
                onError={setErr}
              />
              {data.persona.status === 'contact' && (
                <Act
                  label="移回街角"
                  onPress={() => {
                    setClear(false);
                    setMoving(true);
                  }}
                />
              )}
              {moving && (
                <Sheet onClose={() => setMoving(false)}>
                  <Title>把 {data.persona.name} 移回街角？</Title>
                  <Txt>以后仍能在街角找到对方，最近通话里可以回看原话。</Txt>
                  <Act
                    label={(clear ? '☑' : '□') + ' 同时清空这位伙伴的所有记忆'}
                    onPress={() => setClear(!clear)}
                  />
                  <View style={s.row}>
                    <Act label="取消" onPress={() => setMoving(false)} />
                    <Act
                      kind="end"
                      label={clear ? '移回并清空记忆' : '确认移回'}
                      disabled={saving}
                      onPress={async () => {
                        if (saving) return;
                        setSaving(true);
                        try {
                          setData(
                            await api<ContactProfile>(
                              connection,
                              '/personas/' + encodeURIComponent(id) + '/relationship',
                              {
                                method: 'POST',
                                body: JSON.stringify({
                                  revision: data.persona.relationVersion,
                                  clearMemory: clear,
                                }),
                              },
                            ),
                          );
                          setMoving(false);
                          setNotice('已移回街角');
                          await a.refresh();
                        } catch (e) {
                          setErr((e as Error).message);
                          setMoving(false);
                        } finally {
                          setSaving(false);
                        }
                      }}
                    />
                  </View>
                </Sheet>
              )}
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
