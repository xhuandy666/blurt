import React, { useEffect, useRef, useState } from 'react';
import type { ReviewData } from '@voicemate/shared';

export async function api<T>(path: string, token: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch('/api' + path, {
    ...init,
    headers: { ...(token ? { Authorization: 'Bearer ' + token } : {}), ...init.headers },
  });
  const result = await res.json();
  if (!res.ok) throw Error(result.error || '请求失败。');
  return result;
}
function Row({
  msg,
  card,
  base,
  token,
  name,
}: {
  msg: ReviewData['messages'][number];
  card?: ReviewData['cards'][number];
  base: string;
  token: string;
  name: string;
}) {
  const [expanded, setExpanded] = useState(false),
    [text, setText] = useState(''),
    [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState(''),
    [audio, setAudio] = useState(''),
    [loadingAudio, setLoadingAudio] = useState(false);
  const ref = useRef(''),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (ref.current) URL.revokeObjectURL(ref.current);
    };
  }, []);
  async function translate() {
    if (expanded) {
      setExpanded(false);
      return;
    }
    if (text) {
      setExpanded(true);
      return;
    }
    setBusy(true);
    setNotice('');
    try {
      const r = await api<{ translation: string }>(
        base + '/messages/' + encodeURIComponent(msg.id) + '/translation',
        token,
        { method: 'POST' },
      );
      if (alive.current) {
        setText(r.translation);
        setExpanded(true);
      }
    } catch (e) {
      if (alive.current) setNotice((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  async function listen() {
    setLoadingAudio(true);
    setNotice('');
    try {
      const res = await fetch('/api' + base + '/cards/' + encodeURIComponent(msg.id) + '/audio', {
        method: 'POST',
        headers: token ? { Authorization: 'Bearer ' + token } : {},
      });
      if (!res.ok) throw Error('朗读失败，可再试一次。');
      const blob = await res.blob();
      if (alive.current) {
        ref.current = URL.createObjectURL(blob);
        setAudio(ref.current);
      }
    } catch (e) {
      if (alive.current) setNotice((e as Error).message);
    } finally {
      if (alive.current) setLoadingAudio(false);
    }
  }
  return (
    <article className="review-line">
      <b>{msg.role === 'user' ? '我' : name}</b>
      <p>{msg.content || (msg.role === 'user' ? '（转写不完整）' : '（已打断）')}</p>
      {msg.content && msg.status === 'final' && (
        <button className="sub" disabled={busy} aria-expanded={expanded} onClick={translate}>
          {busy ? '翻译中…' : expanded ? '收起译文' : '查看译文'}
        </button>
      )}
      {expanded && <p className="gloss">{text}</p>}
      {card && (
        <details>
          <summary>有更地道的说法</summary>
          <p>{card.nativeExpression}</p>
          <small>{card.explanation}</small>
          {audio ? (
            <audio controls autoPlay src={audio} />
          ) : (
            <button className="sub" disabled={loadingAudio} onClick={listen}>
              {loadingAudio ? '准备音频…' : '听伙伴朗读'}
            </button>
          )}
        </details>
      )}
      {notice && <small role="alert">{notice}</small>}
    </article>
  );
}
export function Review({ session, token }: { session: string; token: string }) {
  const [data, setData] = useState<ReviewData>(),
    [error, setError] = useState(''),
    [epoch, setEpoch] = useState(0);
  const base = '/sessions/' + encodeURIComponent(session);
  useEffect(() => {
    let alive = true,
      timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const r = await api<ReviewData>(base + '/review', token);
        if (!alive) return;
        setData(r);
        setError('');
        if (!r.jobs.length || r.jobs.some((j) => j.state === 'pending' || j.state === 'running'))
          timer = setTimeout(refresh, 650);
      } catch (e) {
        if (alive) setError((e as Error).message);
      }
    }
    void refresh();
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [base, token, epoch]);
  async function retry(kind: string) {
    try {
      await api(base + '/jobs/' + kind + '/retry', token, { method: 'POST' });
      setEpoch((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  return (
    <section className="captions">
      <h2>通话复盘</h2>
      {error && (
        <p role="alert">
          {error}{' '}
          <button className="sub" onClick={() => setEpoch((n) => n + 1)}>
            刷新
          </button>
        </p>
      )}
      {!data && !error && <p>正在读取原话…</p>}
      {!!data?.points.length && (
        <ul>
          {data.points.map((p, i) => (
            <li key={i}>{p}</li>
          ))}
        </ul>
      )}
      {data?.jobs.map((j) =>
        j.state === 'failed' ? (
          <p key={j.kind}>
            {j.kind === 'summary' ? '简报' : '表达卡'}生成失败{' '}
            <button className="sub" onClick={() => void retry(j.kind)}>
              重试
            </button>
          </p>
        ) : j.state === 'pending' || j.state === 'running' ? (
          <p key={j.kind}>{j.kind === 'summary' ? '简报' : '表达卡'}整理中…</p>
        ) : null,
      )}
      {data?.jobs.some((j) => j.kind === 'review' && j.state === 'completed') && !data.cards.length && (
        <p>本次没有需要点拨的表达。</p>
      )}
      {data?.messages.map((msg) => (
        <Row
          key={msg.id}
          msg={msg}
          base={base}
          token={token}
          name={data.snapshot?.persona.name ?? 'Milo'}
          card={data.cards.find((c) => c.messageId === msg.id)}
        />
      ))}
    </section>
  );
}
