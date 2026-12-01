import React, { useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { router } from 'expo-router';
import type { Persona, Scope } from '@voicemate/shared';
import { api, validateOrigin } from '../src/connection';
import { useVoice } from '../src/state';
import { Page, Title, Txt, Act, Field, s } from '../src/ui';
const services: Record<Scope, string> = {
  native: '实时语音',
  asr: '语音识别',
  chat: '对话模型',
  tts: '语音合成',
  review: '学习复盘',
};
type Profiles = Record<Scope, { baseUrl: string; model: string; hasKey: boolean }>;
function ServiceEditor({
  profiles,
  scope,
  onSaved,
}: {
  profiles: Profiles;
  scope: Scope;
  onSaved: (p: Profiles) => void;
}) {
  const a = useVoice(),
    current = profiles[scope],
    [url, setUrl] = useState(current.baseUrl),
    [model, setModel] = useState(current.model),
    [key, setKey] = useState(''),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState('');
  async function save() {
    setBusy(true);
    setNotice('');
    try {
      const next = await api<Profiles>(a.connection, '/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          [scope]: { baseUrl: url.trim(), model: model.trim(), ...(key ? { apiKey: key.trim() } : {}) },
        }),
      });
      setKey('');
      onSaved(next);
      await a.refresh();
      setNotice('服务配置已保存。');
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: 9 }}>
      <Txt small>
        {current.hasKey
          ? '已配置密钥。留空可保留当前密钥。'
          : current.baseUrl.startsWith('https://api.openai.com/') || scope === 'native'
            ? '缺少服务密钥。'
            : '当前服务使用无密钥连接。'}
        {scope === 'review' ? ' 复盘单独配置，通话可独立使用。' : ''}
      </Txt>
      <Field label="接口地址" inputMode="url" value={url} onChange={setUrl} />
      <Field label="模型名称" value={model} onChange={setModel} />
      <Field label="服务密钥" value={key} onChange={setKey} secret />
      {url.trim().replace(/\/+$/, '') !== current.baseUrl && (
        <Txt small>更换接口地址后需为新地址填写密钥。</Txt>
      )}
      <Act label="保存服务配置" disabled={busy} onPress={() => void save()} />
      {!!notice && <Txt small>{notice}</Txt>}
    </View>
  );
}
function PersonaEditor({ persona }: { persona: Persona }) {
  const a = useVoice(),
    [p, set] = useState(persona),
    [msg, setMsg] = useState(''),
    [busy, setBusy] = useState(false);
  const field = (k: 'name' | 'relationship' | 'instructions' | 'voice' | 'edgeVoice', label: string) => (
    <Field
      label={label}
      value={p[k]}
      multi={k === 'instructions'}
      onChange={(v) => set({ ...p, [k]: v })}
    />
  );
  async function save() {
    setBusy(true);
    setMsg('');
    try {
      const { id, name, relationship, instructions, mode, tts, voice, edgeVoice } = p;
      const body = { name, relationship, instructions, mode, tts, voice, edgeVoice };
      await api(a.connection, '/personas/' + encodeURIComponent(id), {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      await a.refresh();
      setMsg('伙伴已保存，下次拨号时生效。');
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={{ gap: 9 }}>
      {field('name', '伙伴名称')}
      {field('relationship', '关系')}
      {field('instructions', '伙伴提示词')}
      <Act
        label={p.mode === 'native' ? '默认通话 · OpenAI Realtime' : '默认通话 · 级联语音'}
        onPress={() => set({ ...p, mode: p.mode === 'native' ? 'cascade' : 'native' })}
      />
      {field('voice', 'OpenAI 音色')}
      <Act
        label={'级联朗读 · ' + (p.tts === 'edge' ? 'Edge' : 'OpenAI 兼容')}
        onPress={() => set({ ...p, tts: p.tts === 'edge' ? 'openai' : 'edge' })}
      />
      {p.tts === 'edge' && field('edgeVoice', 'Edge 音色')}
      <Act label="保存伙伴" onPress={() => void save()} disabled={busy} />
      {!!msg && <Txt small>{msg}</Txt>}
    </View>
  );
}
export default function Settings() {
  const a = useVoice(),
    [origin, setOrigin] = useState(a.connection.origin),
    [token, setToken] = useState(a.connection.token),
    [msg, setMsg] = useState(''),
    [busy, setBusy] = useState(false),
    [profiles, setProfiles] = useState<Profiles>(),
    [scope, setScope] = useState<Scope>('native'),
    [persona, setPersona] = useState('milo'),
    [epoch, setEpoch] = useState(0);
  useEffect(() => {
    setOrigin(a.connection.origin);
    setToken(a.connection.token);
  }, [a.connection]);
  useEffect(() => {
    let alive = true;
    setProfiles(undefined);
    if (a.loaded && a.connection.origin)
      api<Profiles>(a.connection, '/settings')
        .then((v) => {
          if (alive) setProfiles(v);
        })
        .catch((e) => {
          if (alive) setMsg(e.message);
        });
    return () => {
      alive = false;
    };
  }, [a.connection, a.loaded, epoch]);
  async function connect() {
    setBusy(true);
    try {
      await a.connect({ origin: validateOrigin(origin), token: token.trim() });
      setMsg('已连接，可以返回伙伴列表。');
      setEpoch((x) => x + 1);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const p = a.personas.find((p) => p.id === persona) ?? a.personas[0];
  return (
    <Page>
      <Act label="返回伙伴" onPress={() => router.replace('/')} />
      <Title>设置</Title>
      {!!a.error && <Text style={s.notice}>{a.error}</Text>}
      <View style={s.card}>
        <Text style={s.headline}>自托管服务</Text>
        {Platform.OS === 'web' ? (
          <Txt small>{origin}</Txt>
        ) : (
          <Field
            label="服务器地址"
            inputMode="url"
            value={origin}
            placeholder="https://voice.example.com"
            onChange={(v) => {
              setOrigin(v);
              setToken('');
            }}
          />
        )}
        <Field label="访问口令" secret value={token} onChange={setToken} />
        <Act
          label="保存并连接"
          kind="primary"
          disabled={busy || !a.loaded}
          onPress={() => void connect()}
        />
        {!!msg && <Txt small>{msg}</Txt>}
      </View>
      {profiles && (
        <View style={s.card}>
          <Text style={s.headline}>模型服务</Text>
          <View style={s.row}>
            {(Object.keys(services) as Scope[]).map((k) => (
              <Act
                key={k}
                label={services[k]}
                kind={k === scope ? 'primary' : 'soft'}
                onPress={() => setScope(k)}
              />
            ))}
          </View>
          <ServiceEditor key={scope} profiles={profiles} scope={scope} onSaved={setProfiles} />
        </View>
      )}
      {p && (
        <View style={s.card}>
          <Text style={s.headline}>编辑伙伴</Text>
          <View style={s.row}>
            {a.personas.map((v) => (
              <Act
                key={v.id}
                label={v.name}
                kind={v.id === p.id ? 'primary' : 'soft'}
                onPress={() => setPersona(v.id)}
              />
            ))}
          </View>
          <PersonaEditor key={p.id} persona={p} />
        </View>
      )}
      <Txt small>
        通话音频会发送至所选实时或语音识别服务。自托管服务器保存双方原话、简报和表达卡，复盘模型会收到相关文本。麦克风原始录音仅在通话时处理。
      </Txt>
    </Page>
  );
}
