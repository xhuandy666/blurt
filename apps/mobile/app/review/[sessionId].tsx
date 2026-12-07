import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import type { ReviewData } from '@voicemate/shared';
import { useVoice } from '../../src/state';
import { api, type Connection } from '../../src/connection';
import Clip from '../../src/clip';
import { Page, Title, Txt, s, Act, color } from '../../src/ui';
function Row({
  msg,
  card,
  base,
  name,
  connection,
  settled,
}: {
  msg: ReviewData['messages'][number];
  card?: ReviewData['cards'][number];
  base: string;
  name: string;
  connection: Connection;
  settled: boolean;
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
  const focus = card?.focusPhrase;
  const offset = focus && card ? card.nativeExpression.toLowerCase().indexOf(focus.toLowerCase()) : -1;
  return (
    <View style={s.card} testID="review-line">
      <Txt small>{msg.role === 'user' ? '我' : name}</Txt>
      {!!msg.content && <Txt>{msg.content}</Txt>}
      {msg.status !== 'final' && <Txt small>{msg.role === 'user' ? '未收齐' : '已打断'}</Txt>}
      {settled && !!msg.content && msg.status === 'final' && (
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
          <Act
            label={cardOpen ? '收起表达卡' : card.category === 'gap_fill' ? '补上刚才那个词' : '更顺嘴的说法'}
            onPress={() => setCardOpen(!cardOpen)}
          />
          {cardOpen && (
            <>
              <Text style={s.text}>
                {offset < 0 || !focus ? (
                  card.nativeExpression
                ) : (
                  <>
                    {card.nativeExpression.slice(0, offset)}
                    <Text style={{ fontWeight: '700', color: color.green }}>
                      {card.nativeExpression.slice(offset, offset + focus.length)}
                    </Text>
                    {card.nativeExpression.slice(offset + focus.length)}
                  </>
                )}
              </Text>
              <Txt small>{card.explanation}</Txt>
              <Clip connection={connection} path={base + '/cards/' + encodeURIComponent(msg.id) + '/audio'} />
            </>
          )}
        </>
      )}
    </View>
  );
}
function Review({ id }: { id: string }) {
  const a = useVoice(),
    [data, setData] = useState<ReviewData & { persona: string; ended: number | null }>(),
    [error, setError] = useState(''),
    [epoch, setEpoch] = useState(0),
    base = '/sessions/' + encodeURIComponent(id);
  useEffect(() => {
    if (!a.loaded) return;
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    async function load() {
      try {
        const r = await api<ReviewData & { persona: string; ended: number | null }>(
          a.connection,
          base + '/review',
        );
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
  const p =
      a.personas.find((p) => p.id === (data?.snapshot?.persona.id ?? data?.persona)) ??
      (a.lastSession === id ? a.partner : undefined),
    name = data?.snapshot?.persona.name ?? p?.name ?? '伙伴';
  const local =
    a.lastSession === id && !a.callError && !data?.ended
      ? a.lines
          .filter((l) => l.text || l.interrupted)
          .map((l) => ({
            id: l.messageId,
            role: l.role,
            content: l.text,
            status: l.final && !l.interrupted ? 'final' : 'incomplete',
          }))
      : [];
  const messages = local.length ? local : (data?.messages ?? []);
  const summary = data?.jobs.find((j) => j.kind === 'summary');
  const review = data?.jobs.find((j) => j.kind === 'review');
  const hasUser = messages.some((m) => m.role === 'user' && m.status === 'final' && m.content.trim());
  return (
    <Page>
      <View style={s.between}>
        <Act label="返回通讯录" onPress={() => router.replace('/')} />
        {p && (
          <Act
            label="再拨一次"
            disabled={a.phase !== 'ended' && a.phase !== 'idle'}
            onPress={() => a.dial(p, data?.snapshot?.mode)}
          />
        )}
      </View>
      <Title>通话复盘</Title>
      {(!summary || summary.state !== 'completed' || !!data?.understoodEchoZh) && (
        <View style={[s.card, { borderLeftWidth: 3, borderLeftColor: color.green }]}>
          <Text style={s.headline}>{name} 听懂了</Text>
          {summary?.state === 'failed' ? (
            <>
              <Txt small>这通电话的回响暂时没生成出来。</Txt>
              <Act label="重试回响" onPress={() => void retry('summary')} />
            </>
          ) : (
            <Txt>{data?.understoodEchoZh || '正在整理这通电话的回响…'}</Txt>
          )}
        </View>
      )}
      {!!a.callError && a.lastSession === id && <Txt small>{a.callError}</Txt>}
      {!!error && (
        <>
          <Txt>{error}</Txt>
          <Act label="刷新" onPress={() => setEpoch((n) => n + 1)} />
        </>
      )}
      {!data && !local.length && !error && <Txt>正在读取原话…</Txt>}
      {!!data?.points.length && (
        <View style={s.card}>
          <Text style={s.headline}>通话简报</Text>
          {data.points.map((v, i) => (
            <Txt key={i}>{v}</Txt>
          ))}
        </View>
      )}
      {data?.ended && !messages.length ? <Txt>这次通话没有留下发言。</Txt> : null}
      {messages.map((msg) => (
        <Row
          key={msg.id}
          msg={msg}
          card={data?.cards.find((c) => c.messageId === msg.id)}
          settled={!!data?.ended}
          base={base}
          name={name}
          connection={a.connection}
        />
      ))}
      {review?.state === 'failed' ? (
        <View style={s.row}>
          <Txt small>表达卡暂时没生成出来。</Txt>
          <Act label="重试表达卡" onPress={() => void retry('review')} />
        </View>
      ) : review?.state === 'completed' ? (
        hasUser && !data?.cards.length && <Txt small>这通聊得很自然，没有需要特意调整的地方。</Txt>
      ) : (
        hasUser && <Txt small>正在整理表达卡…</Txt>
      )}
    </Page>
  );
}
export default function ReviewPage() {
  const { sessionId } = useLocalSearchParams<{ sessionId: string }>();
  return <Review key={sessionId} id={sessionId} />;
}
