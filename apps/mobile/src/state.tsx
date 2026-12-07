import React, { useContext, useEffect, useCallback, useRef, useState } from 'react';
import { AppState, Platform } from 'react-native';
import { router, usePathname } from 'expo-router';
import type { BookStats, Persona, DialOptions, ServerEvent, Suggestion } from '@voicemate/shared';
import { Call, type Phase } from './call';
import { api, initialConnection, readConnection, saveConnection, type Connection } from './connection';
export type Line = Extract<ServerEvent, { type: 'transcript' }>;
export type HistoryEntry = {
  id: string;
  persona: string;
  started: number;
  ended: number;
  name?: string;
  portraitId?: string;
  preview?: string;
};
type Partner = Persona & { lastCall?: { started: number; preview: string | null } | null };
type Health = {
  requiresToken: boolean;
  available: { native: boolean; cascadeEdge: boolean; cascadeOpenAI: boolean };
};
function useAppModel() {
  const pathname = usePathname();
  const previousPath = useRef(pathname);
  const [connection, setConnection] = useState<Connection>(initialConnection);
  const [loaded, setLoaded] = useState(false),
    [personas, setPersonas] = useState<Partner[]>([]),
    [health, setHealth] = useState<Health>(),
    [bookStats, setBookStats] = useState<BookStats>();
  const [history, setHistory] = useState<HistoryEntry[]>([]),
    [cursor, setCursor] = useState<number | null>(null),
    [error, setError] = useState('');
  const [callError, setCallError] = useState('');
  const [phase, setPhase] = useState<Phase>('idle'),
    [partner, setPartner] = useState<Persona>(),
    [mode, setMode] = useState<'native' | 'cascade'>('native');
  const [lines, setLines] = useState<Line[]>([]),
    [hints, setHints] = useState<Suggestion[]>([]),
    [helpBusy, setHelpBusy] = useState(false),
    [heardReply, setHeardReply] = useState(''),
    [hintId, setHintId] = useState(''),
    [helpError, setHelpError] = useState('');
  const [muted, setMuted] = useState(false),
    [started, setStarted] = useState(0),
    [level, setLevel] = useState(0);
  const call = useRef<Call | null>(null),
    session = useRef(''),
    seq = useRef(0),
    lastLevel = useRef(0);
  useEffect(() => {
    let alive = true;
    readConnection()
      .then((c) => {
        if (alive) setConnection(c);
      })
      .catch(() => {})
      .finally(() => {
        if (alive) setLoaded(true);
      });
    return () => {
      alive = false;
    };
  }, []);
  const refresh = useCallback(async () => {
    const version = ++seq.current;
    if (!connection.origin) return;
    try {
      const h = await api<Health>(connection, '/health');
      const [ps, hs, book] = await Promise.all([
        api<Partner[]>(connection, '/personas?lastCall=1&view=all'),
        api<{ sessions: HistoryEntry[]; nextCursor: number | null }>(connection, '/sessions'),
        api<BookStats>(connection, '/expressions/stats').catch(() => undefined),
      ]);
      if (version !== seq.current) return;
      setHealth(h);
      setBookStats(book);
      setPersonas(ps);
      setHistory(hs.sessions);
      setCursor(hs.nextCursor);
      setError('');
    } catch (e) {
      if (version === seq.current) {
        setHealth(undefined);
        setBookStats(undefined);
        setPersonas([]);
        setHistory([]);
        setError((e as Error).message);
      }
    }
  }, [connection]);
  useEffect(() => {
    if (loaded) void refresh();
    return () => {
      ++seq.current;
    };
  }, [loaded, refresh]);
  useEffect(() => {
    const leave = () => call.current?.hangup('background');
    if (Platform.OS === 'web') {
      window.addEventListener('pagehide', leave);
      return () => {
        window.removeEventListener('pagehide', leave);
        leave();
      };
    }
    const sub = AppState.addEventListener('change', (s) => {
      if (s === 'background' && call.current?.audioOpened) leave();
    });
    return () => {
      sub.remove();
      leave();
    };
  }, []);
  useEffect(() => {
    if (previousPath.current.startsWith('/call/') && previousPath.current !== pathname) {
      call.current?.hangup('navigation');
    }
    previousPath.current = pathname;
  }, [pathname]);
  const canCall = (p: Persona, m: 'native' | 'cascade') =>
    !!health?.available[m === 'native' ? 'native' : p.tts === 'edge' ? 'cascadeEdge' : 'cascadeOpenAI'];
  function dial(p: Persona, m = p.mode, options: DialOptions = {}) {
    if (call.current) return;
    if (health && !canCall(p, m)) {
      setError(
        m === 'native'
          ? '请在「实时语音」中配置模型和密钥。'
          : p.tts === 'edge'
            ? '请检查「语音识别」和「对话模型」配置。'
            : '请检查「语音识别」「对话模型」和「语音合成」配置。',
      );
      router.push('/settings');
      return;
    }
    setCallError('');
    setPartner(p);
    setMode(m);
    setLines([]);
    setHints([]);
    setHeardReply('');
    setHintId('');
    setHelpError('');
    setHelpBusy(false);
    setMuted(false);
    setLevel(0);
    setStarted(0);
    setError('');
    session.current = '';
    let failed = false,
      reviewOpened = false;
    function openReview() {
      if (!session.current || reviewOpened) return;
      reviewOpened = true;
      router.replace({ pathname: '/review/[sessionId]', params: { sessionId: session.current } });
    }
    const current = new Call(
      {
        phase(v) {
          if (call.current !== current) return;
          setPhase(v);
          if (v === 'ended') {
            call.current = null;
            setLevel(0);
            const id = session.current;
            if (id) {
              if (!failed) openReview();
              void refresh();
            }
          }
        },
        ready(id) {
          session.current = id;
          setStarted(Date.now());
        },
        hangingUp: openReview,
        heardReply: setHeardReply,
        error(message) {
          failed = true;
          setCallError(
            /Realtime|OpenAI|ASR|TTS|级联/i.test(message)
              ? '语音服务暂时无法接通。可以重新拨号，或到连接设置检查服务。'
              : message,
          );
        },
        help: (items, busy, err, id) => {
          setHintId(id ?? '');
          setHints(items);
          setHelpBusy(busy);
          setHelpError(err ?? '');
        },
        level(n) {
          if (Date.now() - lastLevel.current > 80) {
            lastLevel.current = Date.now();
            setLevel(n);
          }
        },
        transcript(e) {
          setLines((old) => {
            const i = old.findIndex((l) => l.messageId === e.messageId);
            if (i < 0) return [...old, e];
            const rows = [...old];
            rows[i] = e;
            return rows;
          });
        },
      },
      connection.origin,
    );
    call.current = current;
    // Unlock Web Audio during the user's press, before Router mounts the call screen.
    void current.dial(connection.token, p.id, m, options);
    if (pathname !== '/call/' + p.id)
      router.navigate({ pathname: '/call/[personaId]', params: { personaId: p.id } });
  }
  async function connect(c: Connection) {
    await api(c, '/personas');
    await saveConnection(c);
    setConnection(c);
    setError('');
  }
  async function moreHistory() {
    if (!cursor) return;
    const version = seq.current;
    const r = await api<{ sessions: HistoryEntry[]; nextCursor: number | null }>(
      connection,
      '/sessions?cursor=' + cursor,
    );
    if (seq.current === version) {
      setHistory((old) => [...new Map([...old, ...r.sessions].map((s) => [s.id, s])).values()]);
      setCursor(r.nextCursor);
    }
  }
  return {
    callError,
    lastSession: session.current,
    connection,
    connect,
    loaded,
    health,
    bookStats,
    personas,
    refresh,
    history,
    cursor,
    moreHistory,
    error,
    setError,
    phase,
    partner,
    mode,
    lines,
    hints,
    heardReply,
    hintId,
    helpBusy,
    helpError,
    started,
    level,
    muted,
    canCall,
    dial,
    hangup: () => call.current?.hangup(),
    help: () => call.current?.lifeline(),
    acknowledgeHints: (id: string) => call.current?.hintsShown(id),
    dismissHints: () => call.current?.dismissHints(),
    outputRoute: () => call.current?.outputRoute() ?? 'system',
    toggleRoute: () => call.current?.toggleRoute(),
    toggleMute: () => {
      call.current?.mute(!muted);
      setMuted(!muted);
    },
  };
}
const Context = React.createContext<ReturnType<typeof useAppModel> | null>(null);
export function AppProvider({ children }: { children: React.ReactNode }) {
  const model = useAppModel();
  return <Context.Provider value={model}>{children}</Context.Provider>;
}
export function useVoice() {
  const app = useContext(Context);
  if (!app) throw Error('VoiceMate provider missing');
  return app;
}
