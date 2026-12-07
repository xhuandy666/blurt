import React, { useEffect, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { router } from 'expo-router';
import type { Scope } from '@voicemate/shared';
import { api, validateOrigin } from '../src/connection';
import { LineCheck } from '../src/line-check';
import { useVoice } from '../src/state';
import { Page, Title, Txt, Act, Back, Field, s } from '../src/ui';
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
export default function Settings() {
  const a = useVoice(),
    [origin, setOrigin] = useState(a.connection.origin),
    [token, setToken] = useState(a.connection.token),
    [msg, setMsg] = useState(''),
    [busy, setBusy] = useState(false),
    [profiles, setProfiles] = useState<Profiles>(),
    [scope, setScope] = useState<Scope>('native'),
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
      setMsg('已连接，可以返回通讯录。');
      setEpoch((x) => x + 1);
    } catch (e) {
      setMsg((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page>
      <Back onPress={() => router.replace('/')} />
      <Title>设置</Title>
      <LineCheck />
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
        <Act label="保存并连接" kind="primary" disabled={busy || !a.loaded} onPress={() => void connect()} />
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
      <View style={s.card}>
        <Text style={s.headline}>我的数据</Text>
        <Txt small>
          通话音频经自托管网关送往所选语音服务。Blurt
          不保存麦克风录音。求助、翻译和复盘会将相关文字发送给配置的模型。
        </Txt>
        <Txt small>
          原话、伙伴记忆、表达本和朗读缓存在网关的 SQLite
          数据库里。可以在伙伴资料中管理记忆，在通话复盘里删除记录。
        </Txt>
        <Act label="导出个人表达本" onPress={() => router.push('/expressions')} />
        <Txt small>整库备份由部署者停机保存数据卷，包含数据库和旁边的密钥文件。</Txt>
      </View>
    </Page>
  );
}
