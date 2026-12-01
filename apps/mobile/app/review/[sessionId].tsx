import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReviewData } from '@voicemate/shared';
import { useVoice } from '../../src/state';
import { api, type Connection } from '../../src/connection';
import Clip from '../../src/clip';
import { Page, Title, Txt, s, Act } from '../../src/ui';
function Row({
  msg,
  card,
  base,
  name,
  connection,
}: {
  msg: ReviewData['messages'][number];
  card?: ReviewData['cards'][number];
  base: string;
  name: string;
  connection: Connection;
}) {
  const [translation, setTranslation] = useState(''),
    [expanded, setExpanded] = useState(false),
    [cardOpen, setCardOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  async function translate() {
    if (expanded || translation) {
      setExpanded(!expanded);
      return;
    }
    setBusy(true);
    setError('');
    try {
      const r = await api<{ translation: string }>(
        connection,
        base + '/messages/' + encodeURIComponent(msg.id) + '/translation',
        { method: 'POST' },
      );
      setTranslation(r.translation);
      setExpanded(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <View style={s.card} testID="review-line">
      <Txt small>{msg.role === 'user' ? '我' : name}</Txt>
      <Txt>{msg.content || (msg.role === 'user' ? '（转写不完整）' : '（已打断）')}</Txt>
      {!!msg.content && msg.status === 'final' && (
        <Act
          label={busy ? '翻译中…' : expanded ? '收起译文' : '查看译文'}
          disabled={busy}
          onPress={() => void translate()}
        />
      )}
      {expanded && <Txt>{translation}</Txt>}
      {!!error && <Txt small>{error}</Txt>}
      {card && (
        <>
          <Act label={cardOpen ? '收起表达卡' : '有更地道的说法'} onPress={() => setCardOpen(!cardOpen)} />
          {cardOpen && (
            <>
              <Txt>{card.nativeExpression}</Txt>
              <Txt small>{card.explanation}</Txt>
              <Clip
                connection={connection}
                path={base + '/cards/' + encodeURIComponent(msg.id) + '/audio'}
              />
            </>
          )}
        </>
      )}
    </View>
  );
}
function Review({ id }: { id: string }) {
  const a = useVoice(),
    [data, setData] = useState<ReviewData & { persona: string }>(),
    [error, setError] = useState(''),
    [epoch, setEpoch] = useState(0),
    base = '/sessions/' + encodeURIComponent(id);
  useEffect(() => {
    if (!a.loaded) return;
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const r = await api<ReviewData & { persona: string }>(a.connection, base + '/review');
        if (!alive) return;
        setData(r);
        setError('');
        if (!r.jobs.length || r.jobs.some((j) => j.state === 'pending' || j.state === 'running'))
          timer = setTimeout(load, 800);
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    }
    void load();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [base, a.connection, epoch, a.loaded]);
  async function retry(kind: string) {
    try {
      await api(a.connection, base + '/jobs/' + kind + '/retry', { method: 'POST' });
      setEpoch((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const p = a.personas.find((p) => p.id === (data?.snapshot?.persona.id ?? data?.persona)),
    name = data?.snapshot?.persona.name ?? p?.name ?? '伙伴';
  return (
    <Page>
      <View style={s.between}>
        <Act label="返回通讯录" onPress={() => router.replace('/')} />
        {p && <Act label="再拨一次" onPress={() => a.dial(p, data?.snapshot?.mode)} />}
      </View>
      <Title>通话复盘</Title>
      {!!a.callError && a.lastSession === id && <Txt small>{a.callError}</Txt>}
      {!!error && (
        <>
          <Txt>{error}</Txt>
          <Act label="刷新" onPress={() => setEpoch((n) => n + 1)} />
        </>
      )}
      {!data && !error && <Txt>正在读取原话…</Txt>}
      {!!data?.points.length && (
        <View style={s.card}>
          <Text style={s.headline}>通话简报</Text>
          {data.points.map((v, i) => (
            <Txt key={i}>{v}</Txt>
          ))}
        </View>
      )}
      {data?.jobs.map((j) =>
        j.state === 'completed' ? null : (
          <View key={j.kind} style={s.row}>
            <Txt small>
              {j.kind === 'summary' ? '简报' : '表达卡'}
              {j.state === 'failed' ? '生成失败' : '整理中…'}
            </Txt>
            {j.state === 'failed' && <Act label="重试" onPress={() => void retry(j.kind)} />}
          </View>
        ),
      )}
      {data?.jobs.some((j) => j.kind === 'review' && j.state === 'completed') && !data.cards.length && (
        <Txt small>本次没有需要点拨的表达。</Txt>
      )}
      {data && !data.messages.length && <Txt>这次通话没有留下发言。</Txt>}
      {data?.messages.map((msg) => (
        <Row
          key={msg.id}
          msg={msg}
          card={data.cards.find((c) => c.messageId === msg.id)}
          base={base}
          name={name}
          connection={a.connection}
        />
      ))}
    </Page>
  );
}
export default function ReviewPage() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  return <Review key={sessionId} id={sessionId} />;
}
