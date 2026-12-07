import React, { useCallback, useContext, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { phraseSpan, validPhrase, type UsageHit, type ReviewData } from '@voicemate/shared';
import { useVoice } from './state';
import { Sheet } from './corner';
import { ApiError, api, type Connection } from './connection';
import Clip from './clip';
import { Page, Title, Txt, s, Act, color, Field, ScrollToRow } from './ui';
function ReuseBanner({ hit, onLocate }: { hit: UsageHit; onLocate: (reveal: (row: View) => void) => void }) {
  const reveal = useContext(ScrollToRow);
  return (
    <View style={[s.card, { backgroundColor: hit.mode === 'spontaneous' ? '#FBF2E4' : color.soft }]}>
      <Txt>
        {hit.mode === 'spontaneous' ? '你在这通电话里自然用出了' : '你借着救生圈用出了'} {hit.phrase}
      </Txt>
      <Act label="看我说的那句" onPress={() => onLocate(reveal)} />
    </View>
  );
}
function Row({
  msg,
  card,
  base,
  name,
  connection,
  settled,
  sessionId,
  register,
  highlighted,
  onSaved,
}: {
  msg: ReviewData['messages'][number];
  card?: ReviewData['cards'][number];
  base: string;
  name: string;
  connection: Connection;
  settled: boolean;
  sessionId: string;
  register: (row: View | null) => void;
  highlighted: boolean;
  onSaved: (id: string) => void;
}) {
  const [translation, setTranslation] = useState(''),
    [expanded, setExpanded] = useState(false),
    [cardOpen, setCardOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  const [selection, setSelection] = useState(''),
    [saving, setSaving] = useState(false),
    [justSaved, setJustSaved] = useState(false);
  async function save() {
    if (saving) return;
    setSaving(true);
    setError('');
    try {
      const result = await api<{ id: string }>(connection, '/expressions', {
        method: 'POST',
        body: JSON.stringify({
          sessionId,
          messageId: msg.id,
          selection: span ? undefined : selection.trim(),
        }),
      });
      setJustSaved(true);
      onSaved(result.id);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setSaving(false);
    }
  }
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
  const span = focus && card ? phraseSpan(card.nativeExpression, focus) : undefined;
  return (
    <View
      ref={register}
      collapsable={false}
      style={[
        s.card,
        {
          alignSelf: msg.role === 'user' ? 'flex-end' : 'flex-start',
          maxWidth: '94%',
          minWidth: '52%',
          backgroundColor: msg.role === 'user' ? color.soft : color.card,
        },
        highlighted && { borderColor: '#B87324' },
      ]}
      testID="review-line"
    >
      <Txt small>{msg.role === 'user' ? '我' : name}</Txt>
      {!!msg.content && <Txt>{msg.content}</Txt>}
      {msg.status !== 'final' && (
        <Txt small>{msg.role === 'assistant' && !msg.content ? '已打断或未收齐' : '未收齐'}</Txt>
      )}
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
                {!span ? (
                  card.nativeExpression
                ) : (
                  <>
                    {card.nativeExpression.slice(0, span.start)}
                    <Text style={{ fontWeight: '700', color: color.green }}>
                      {card.nativeExpression.slice(span.start, span.end)}
                    </Text>
                    {card.nativeExpression.slice(span.end)}
                  </>
                )}
              </Text>
              <Txt small>{card.explanation}</Txt>
              <Clip
                label={'听 ' + name + ' 读'}
                connection={connection}
                path={base + '/cards/' + encodeURIComponent(msg.id) + '/audio'}
              />
              {card.savedId ? (
                <>
                  <Act label="✓ 已收藏 · 打开表达本" onPress={() => router.push('/expressions')} />
                  {justSaved && <Txt small>趁热小声顺嘴跟念一遍，下次更容易脱口而出。</Txt>}
                </>
              ) : (
                <>
                  {!span && <Field label="从整句中选一至四个词" value={selection} onChange={setSelection} />}
                  <Act
                    label="收入表达本"
                    disabled={
                      saving ||
                      (!span &&
                        (!validPhrase(selection.trim()) ||
                          !phraseSpan(card.nativeExpression, selection.trim())))
                    }
                    onPress={() => void save()}
                  />
                </>
              )}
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
    [confirmDelete, setConfirmDelete] = useState(false),
    [deleting, setDeleting] = useState(false),
    [unavailable, setUnavailable] = useState(false),
    [notice, setNotice] = useState(''),
    [epoch, setEpoch] = useState(0),
    base = '/sessions/' + encodeURIComponent(id);
  const removed = useRef(false);
  const rows = useRef(new Map<string, View>()),
    [highlight, setHighlight] = useState('');
  useFocusEffect(
    useCallback(() => {
      if (!a.loaded || removed.current) return;
      let alive = true,
        waitMs = 1200,
        timer: ReturnType<typeof setTimeout>;
      async function load() {
        try {
          const r = await api<ReviewData & { persona: string; ended: number | null }>(
            a.connection,
            base + '/review',
          );
          if (!alive || removed.current) return;
          setUnavailable(false);
          waitMs = 1200;
          setData(r);
          setError('');
          if (!r.jobs.length || r.jobs.some((j) => j.state === 'pending' || j.state === 'running'))
            timer = setTimeout(load, 800);
        } catch (e) {
          if (!alive || removed.current) return;
          setError((e as Error).message);
          if (e instanceof ApiError && [401, 403, 404].includes(e.status)) {
            setData(undefined);
            setUnavailable(true);
            if (e.status === 404) {
              removed.current = true;
              a.forgetSession(id);
            }
            return;
          }
          timer = setTimeout(load, waitMs);
          waitMs = Math.min(10000, waitMs * 2);
        }
      }
      void load();
      return () => {
        alive = false;
        clearTimeout(timer);
      };
    }, [base, a.connection, epoch, a.loaded, a.forgetSession, id]),
  );
  async function erase() {
    if (deleting) return;
    setDeleting(true);
    try {
      await api(a.connection, base, { method: 'DELETE' });
      removed.current = true;
      setData(undefined);
      setUnavailable(true);
      setError('这通记录已删除。');
      a.forgetSession(id);
      void a.refresh();
      if (!embedded) router.replace('/');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setDeleting(false);
      setConfirmDelete(false);
    }
  }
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
      (a.localReview?.id === id ? a.localReview.partner : undefined),
    name = data?.snapshot?.persona.name ?? p?.name ?? '伙伴';
  const local =
    a.localReview?.id === id && !unavailable
      ? a.localReview.lines
          .filter((l) => l.text || l.interrupted || a.phase === 'ended')
          .map((l) => ({
            id: l.messageId,
            ordinal: l.ordinal,
            role: l.role,
            content: l.text,
            status: l.final && !l.interrupted ? 'final' : 'incomplete',
          }))
      : [];
  const messages = [...(data?.messages ?? [])];
  for (const line of local) {
    const index = messages.findIndex((m) => m.id === line.id);
    // Once the gateway settles the call, local-only words remain unconfirmed.
    if (index < 0) messages.push(data?.ended ? { ...line, status: 'incomplete' } : line);
    else if (
      messages[index].status !== 'final' &&
      (!data?.ended || line.role === 'user') &&
      (line.status === 'final' || line.content.length > messages[index].content.length)
    )
      messages[index] = data?.ended ? { ...line, status: 'incomplete' } : line;
  }
  if (messages.every((m) => m.ordinal !== undefined)) messages.sort((a, b) => a.ordinal! - b.ordinal!);
  const summary = data?.jobs.find((j) => j.kind === 'summary');
  const review = data?.jobs.find((j) => j.kind === 'review');
  const hasUser = messages.some((m) => m.role === 'user' && m.status === 'final' && m.content.trim());
  const celebrations = data?.hits?.filter(
    (h, i, hits) =>
      hits.findIndex((other) => other.expressionId === h.expressionId && other.mode === h.mode) === i,
  );
  const Container = embedded ? View : Page;
  if (unavailable)
    return (
      <Container>
        <Title>通话复盘</Title>
        <Txt>{error}</Txt>
        {!removed.current && <Act label="重新读取" onPress={() => setEpoch((n) => n + 1)} />}
        {!embedded && <Act label="返回通讯录" onPress={() => router.replace('/')} />}
      </Container>
    );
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
          {summary?.missing === 'microStatus' ? (
            <>
              {!!data?.understoodEchoZh && <Txt>{data.understoodEchoZh}</Txt>}
              {summary.state === 'failed' ? (
                <Act label="重试伙伴近况" onPress={() => void retry('summary')} />
              ) : (
                <Txt small>正在更新伙伴近况…</Txt>
              )}
            </>
          ) : summary?.state === 'failed' ? (
            <>
              <Txt small>这通电话的回响暂时没生成出来。</Txt>
              <Act label="重试回响" onPress={() => void retry('summary')} />
            </>
          ) : (
            <Txt>{data?.understoodEchoZh || '正在整理这通电话的回响…'}</Txt>
          )}
        </View>
      )}
      {celebrations?.map((h) => (
        <ReuseBanner
          key={h.messageId + '/' + h.expressionId}
          hit={h}
          onLocate={(reveal) => {
            const row = rows.current.get(h.messageId);
            if (row) {
              setHighlight(h.messageId);
              reveal(row);
            }
          }}
        />
      ))}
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
          sessionId={id}
          register={(node) => {
            if (node) rows.current.set(msg.id, node);
            else rows.current.delete(msg.id);
          }}
          highlighted={highlight === msg.id}
          onSaved={(savedId) => {
            setData((old) =>
              old
                ? { ...old, cards: old.cards.map((c) => (c.messageId === msg.id ? { ...c, savedId } : c)) }
                : old,
            );
            setEpoch((n) => n + 1);
            void a.refresh();
          }}
          card={data?.cards.find((c) => c.messageId === msg.id)}
          settled={!!data?.ended}
          base={base}
          name={name}
          connection={a.connection}
        />
      ))}
      {review?.state === 'failed' ? (
        <View style={s.row}>
          <Txt small>{review.error || '表达卡暂时没生成出来。'}</Txt>
          <Act label="重试表达卡" onPress={() => void retry('review')} />
        </View>
      ) : review?.state === 'completed' ? (
        hasUser && !data?.cards.length && <Txt small>这通聊得很自然，没有需要特意调整的地方。</Txt>
      ) : (
        hasUser && <Txt small>正在整理表达卡…</Txt>
      )}
      {!!data?.ended && <Act kind="end" label="删除这通记录" onPress={() => setConfirmDelete(true)} />}
      {confirmDelete && (
        <Sheet
          onClose={() => {
            if (!deleting) setConfirmDelete(false);
          }}
        >
          <Title>删除与 {name} 的这通电话？</Title>
          <Txt>
            双方原话、译文、复盘和朗读缓存会一起删除。只来自这通电话的自动记忆会移除。手动编辑的记忆和已收藏的短语会保留，删除的原句将无法找回。
          </Txt>
          <View style={s.row}>
            <Act label="取消" disabled={deleting} onPress={() => setConfirmDelete(false)} />
            <Act label="确认删除记录" kind="end" disabled={deleting} onPress={() => void erase()} />
          </View>
        </Sheet>
      )}
    </Container>
  );
}
