import React, { useEffect, useRef, useState } from 'react';
import { Call, type Phase } from '../src/call.web';
import { Review, api } from '../src/review.web';
import type { Persona, Suggestion, ServerEvent } from '@voicemate/shared';
import './phone.css';

type Line = Extract<ServerEvent, { type: 'transcript' }>;
const states: Record<Phase, string> = {
  idle: '可以拨号',
  connecting: '正在接通',
  listening: '正在听你说',
  thinking: '正在想',
  speaking: 'Milo 正在说',
  ended: '通话已结束',
};
const subtitles = ['全部字幕', '只看对方', '盲听'];
function clock(s: number) {
  return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
}
function Wave({ size = 26 }: { size?: number }) {
  return (
    <span aria-hidden="true" className="wave">
      {Array.from({ length: size }, (_, i) => (
        <i
          key={i}
          style={{
            height: 14 + 65 * Math.abs(Math.sin(i * 1.37)) * Math.sin((Math.PI * (i + 1)) / (size + 1)) + '%',
          }}
        />
      ))}
    </span>
  );
}
export default function Phone() {
  const [phase, setPhase] = useState<Phase>('idle');
  const [lines, setLines] = useState<Line[]>([]);
  const [muted, setMuted] = useState(false),
    [sub, setSub] = useState(0);
  const [notice, setNotice] = useState(''),
    [token, setToken] = useState('');
  const [health, setHealth] = useState<{
    configured: boolean;
    requiresToken: boolean;
    available?: { native: boolean; cascadeOpenAI: boolean; cascadeEdge: boolean };
  }>();
  const [personas, setPersonas] = useState<Persona[]>([]),
    [selected, setSelected] = useState('milo');
  const [mode, setMode] = useState<'native' | 'cascade'>('native');
  const [session, setSession] = useState(''),
    [help, setHelp] = useState<Suggestion[]>([]),
    [helpBusy, setHelpBusy] = useState(false),
    [helpError, setHelpError] = useState('');
  const [history, setHistory] = useState<{ id: string; persona: string; started: number }[] | null>(null);
  const persona = personas.find((p) => p.id === selected),
    name = persona?.name ?? 'Milo';
  const configured =
    mode === 'native'
      ? health?.configured
      : health?.available?.[persona?.tts === 'edge' ? 'cascadeEdge' : 'cascadeOpenAI'];
  useEffect(() => {
    if (!health || (health.requiresToken && !token)) {
      setPersonas([]);
      return;
    }
    let alive = true;
    api<Persona[]>('/personas', token)
      .then((rows) => {
        if (alive) {
          setPersonas(rows);
          const p = rows.find((p) => p.id === selected) ?? rows[0];
          if (p) {
            setSelected(p.id);
            setMode(p.mode);
          }
        }
      })
      .catch(() => {
        if (alive) setPersonas([]);
      });
    return () => {
      alive = false;
    };
  }, [token, health?.requiresToken]);
  async function showHistory() {
    if (history) {
      setHistory(null);
      return;
    }
    try {
      setHistory(
        (await api<{ sessions: { id: string; persona: string; started: number }[] }>('/sessions', token))
          .sessions,
      );
    } catch (e) {
      setNotice((e as Error).message);
    }
  }
  const [seconds, setSeconds] = useState(0),
    [since, setSince] = useState<number>();
  const current = useRef<Call | undefined>(undefined),
    orb = useRef<HTMLDivElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const busy = phase !== 'idle' && phase !== 'ended';
  useEffect(() => {
    document.title = 'VoiceMate · Milo';
    const link = document.createElement('link');
    link.rel = 'manifest';
    link.href = '/manifest.webmanifest';
    document.head.append(link);
    const icon = document.createElement('link');
    icon.rel = 'apple-touch-icon';
    icon.href = '/icon-192.png';
    document.head.append(icon);
    const update = () =>
      fetch('/api/health')
        .then((r) => r.json())
        .then(setHealth)
        .catch(() => setNotice('暂时连不上服务，请刷新重试。'));
    void update();
    window.addEventListener('focus', update);
    const leave = () => current.current?.hangup();
    window.addEventListener('pagehide', leave);
    return () => {
      window.removeEventListener('pagehide', leave);
      window.removeEventListener('focus', update);
      link.remove();
      icon.remove();
      leave();
    };
  }, []);
  useEffect(() => {
    if (!busy || !since) return;
    const tick = setInterval(() => setSeconds(Math.floor((Date.now() - since) / 1000)), 500);
    return () => clearInterval(tick);
  }, [since, busy]);
  useEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [lines, sub]);
  function dial() {
    setNotice('');
    setLines([]);
    setSeconds(0);
    setSince(undefined);
    setMuted(false);
    setSession('');
    setHistory(null);
    setHelp([]);
    setHelpBusy(false);
    setHelpError('');
    const call = new Call({
      phase: setPhase,
      error: setNotice,
      ready: (id) => {
        setSince(Date.now());
        setSession(id);
      },
      help: (items, pending, error) => {
        setHelp(items);
        setHelpBusy(pending);
        setHelpError(error ?? '');
      },
      level: (n) => orb.current?.style.setProperty('--level', String(Math.min(n * 1.6, 0.14))),
      transcript: (e) =>
        setLines((old) => {
          const index = old.findIndex((row) => row.messageId === e.messageId);
          if (index < 0) return [...old, e];
          const rows = old.slice();
          rows[index] = e;
          return rows;
        }),
    });
    current.current = call;
    void call.dial(token, selected, mode);
  }
  const visible = lines.filter(
    (l) => (l.text || l.interrupted) && (sub === 0 || (sub === 1 && l.role === 'assistant')),
  );
  return (
    <main className="shell">
      <header className="brand">
        <span className="brand-mark">
          <Wave size={7} />
        </span>
        VoiceMate
      </header>
      <section className="phone-card">
        <div className="call-meta">
          <span>{busy ? (mode === 'native' ? 'Realtime 通话' : '级联通话') : '英语陪练'}</span>
          <span className="elapsed">{clock(seconds)}</span>
        </div>
        <div ref={orb} className={'orb ' + (busy ? 'active ' : '') + phase}>
          <div className="inner-orb">
            <Wave />
          </div>
        </div>
        <h1>{name}</h1>
        <p className="relation">{persona?.relationship ?? '室友'}</p>
        {!busy && !!personas.length && (
          <div className="pickers">
            <label>
              伙伴{' '}
              <select
                value={selected}
                onChange={(e) => {
                  const p = personas.find((p) => p.id === e.target.value)!;
                  setSelected(p.id);
                  setMode(p.mode);
                }}
              >
                {personas.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              通话模式{' '}
              <select value={mode} onChange={(e) => setMode(e.target.value as 'native' | 'cascade')}>
                <option value="native">OpenAI Realtime</option>
                <option value="cascade">级联语音</option>
              </select>
            </label>
          </div>
        )}
        <div className="presence" role="status">
          <i />
          {phase === 'speaking' ? name + ' 正在说' : states[phase]}
        </div>
        {health?.requiresToken && !busy && (
          <label className="access">
            访问口令
            <input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              autoComplete="current-password"
            />
          </label>
        )}
        <div className="controls">
          {busy && (
            <button
              className="secondary"
              aria-pressed={muted}
              onClick={() => {
                current.current?.mute(!muted);
                setMuted(!muted);
              }}
            >
              {muted ? '取消静音' : '静音'}
            </button>
          )}
          <button
            className={busy ? 'hangup' : 'dial'}
            onClick={() => (busy ? current.current?.hangup() : dial())}
            disabled={!busy && (!configured || !persona || (health?.requiresToken && !token))}
          >
            <span aria-hidden="true">☎</span>{' '}
            {busy ? '挂断' : phase === 'ended' ? '再拨一次' : '拨给 ' + name}
          </button>
          {busy && phase !== 'connecting' && (
            <button className="secondary" disabled={helpBusy} onClick={() => current.current?.lifeline()}>
              {helpBusy ? '准备中…' : '救生圈'}
            </button>
          )}
        </div>
        {busy && !!help.length && (
          <div className="hints">
            {help.map((h) => (
              <p key={h.targetText}>
                {h.targetText}
                <small>{h.nativeHint}</small>
              </p>
            ))}
          </div>
        )}
        {busy && helpError && <small role="alert">{helpError}</small>}
        {(notice || (health && !configured)) && (
          <p role="alert" className="notice">
            {notice || '请先配置所选语音服务，保存后刷新即可拨号。'}
          </p>
        )}
      </section>
      {!busy && (
        <div className="history">
          <button className="sub" onClick={showHistory}>
            通话历史
          </button>
          {history &&
            (history.length ? (
              history.map((h) => (
                <button
                  className="sub"
                  key={h.id}
                  onClick={() => {
                    setSession(h.id);
                    setHistory(null);
                  }}
                >
                  {personas.find((p) => p.id === h.persona)?.name ?? h.persona} ·{' '}
                  {new Date(h.started).toLocaleString()}
                </button>
              ))
            ) : (
              <p>还没有通话记录。</p>
            ))}
        </div>
      )}
      {!busy && session ? (
        <Review key={session} session={session} token={token} />
      ) : (
        <section className="captions">
          <div className="caption-head">
            <h2>通话字幕</h2>
            <button className="sub" onClick={() => setSub((sub + 1) % 3)}>
              {subtitles[sub]} ⌄
            </button>
          </div>
          <div ref={list} className="lines" role="log" aria-live="off">
            {!visible.length && (
              <p className="empty">
                {sub === 2
                  ? '盲听模式已开启'
                  : busy
                    ? '等待语音…'
                    : phase === 'ended'
                      ? '本次通话没有可显示的字幕'
                      : '接通后，双方的原话会显示在这里。'}
              </p>
            )}
            {visible.map((l) => (
              <div className={'line ' + l.role} key={l.messageId}>
                <b>{l.role === 'user' ? '我' : name}</b>
                <p>{l.text || (l.role === 'assistant' ? '（已打断）' : '（转写不完整）')}</p>
              </div>
            ))}
          </div>
        </section>
      )}
    </main>
  );
}
