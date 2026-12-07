import React, { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { router } from 'expo-router';
import type { ReviewData } from '@voicemate/shared';
import { useVoice } from './state';
import { api, type Connection } from './connection';
import Clip from './clip';
import { Page, Title, Txt, s, Act, color } from './ui';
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
export function Review({ id, embedded = false }: { id: string; embedded?: boolean }) {
  const a = useVoice(),
    [data, setData] = useState<ReviewData & { persona: string; ended: number | null }>(),
    [error, setError] = useState(''),
    [undoing, setUndoing] = useState(false),
    [notice, setNotice] = useState(''),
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
  async function undo() {
    if (!data?.promotion || undoing) return;
    setUndoing(true);
    try {
      await api(a.connection, '/personas/' + encodeURIComponent(data.persona) + '/relationship', {
        method: 'POST',
        body: JSON.stringify({ revision: data.promotion.revision, promotionSession: id }),
      });
      setData({ ...data, promotion: null });
      setNotice('已移回街角');
      await a.refresh();
    } catch (e) {
      setNotice((e as Error).message);
    } finally {
      setUndoing(false);
      setEpoch((n) => n + 1);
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
  const Container = embedded ? View : Page;
  return (
    <Container style={embedded ? { gap: 15 } : undefined}>
      <View style={s.between}>
        {!embedded && <Act label="返回通讯录" onPress={() => router.replace('/')} />}
        {p && (
          <Act
            label="再拨一次"
            disabled={a.phase !== 'ended' && a.phase !== 'idle'}
            onPress={() => a.dial(p, data?.snapshot?.mode, { entryPoint: 'redial' })}
          />
        )}
      </View>
      <Title>通话复盘</Title>
      {data?.promotion && (
        <View style={[s.card, { backgroundColor: '#FBF2E4' }]}>
          <Txt>你们认识了 · {name} 已加入通讯录</Txt>
          <Act label="暂不保存" disabled={undoing} onPress={() => void undo()} />
        </View>
      )}
      {!!notice && <Txt small>{notice}</Txt>}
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
    </Container>
  );
}
