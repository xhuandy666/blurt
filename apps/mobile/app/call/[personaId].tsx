import React, { useEffect, useRef, useState } from 'react';
import { Linking, Platform, Text, View, Pressable, StyleSheet } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { api, type Connection } from '../../src/connection';
import { useVoice } from '../../src/state';
import { Page, Txt, Act, Avatar, Title, Icon, color, s, type IconName } from '../../src/ui';

function Control({
  icon,
  label,
  onPress,
  end,
  selected,
  disabled,
}: {
  icon: IconName;
  label: string;
  onPress(): void;
  end?: boolean;
  selected?: boolean;
  disabled?: boolean;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      onPress={onPress}
      disabled={disabled}
      style={({ pressed }) => [styles.control, { opacity: pressed || disabled ? 0.65 : 1 }]}
    >
      <View style={[styles.circle, selected && { backgroundColor: color.soft }, end && styles.hangup]}>
        <Icon name={icon} tint={end ? 'white' : color.green} size={end ? 25 : 21} />
      </View>
      <Txt small>{label}</Txt>
    </Pressable>
  );
}

function Peek({
  text,
  session,
  message,
  connection,
}: {
  text: string;
  session: string;
  message: string;
  connection: Connection;
}) {
  const [translation, setTranslation] = useState(''),
    [error, setError] = useState(''),
    [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | undefined>(undefined);
  useEffect(() => () => pending.current?.abort(), []);
  async function translate() {
    if (pending.current) return;
    const controller = (pending.current = new AbortController());
    setBusy(true);
    setError('');
    try {
      const res = await api<{ translation: string }>(
        connection,
        '/sessions/' +
          encodeURIComponent(session) +
          '/messages/' +
          encodeURIComponent(message) +
          '/peek-translation',
        { method: 'POST', signal: controller.signal },
      );
      if (!controller.signal.aborted) setTranslation(res.translation);
    } catch (e) {
      if (!controller.signal.aborted) setError((e as Error).message);
    } finally {
      if (!controller.signal.aborted) setBusy(false);
      pending.current = undefined;
    }
  }
  return (
    <View style={s.card}>
      <Txt>{text}</Txt>
      {translation ? (
        <Txt small>{translation}</Txt>
      ) : (
        <Act
          label={busy ? '翻译中…' : error ? '重试翻译' : '译'}
          disabled={busy}
          onPress={() => void translate()}
        />
      )}
      {!!error && <Txt small>{error}</Txt>}
    </View>
  );
}

export default function CallPage() {
  const a = useVoice(),
    { personaId } = useLocalSearchParams<{ personaId: string }>();
  const [sub, setSub] = useState(0),
    [now, setNow] = useState(Date.now);
  const [peekTurn, setPeekTurn] = useState(''),
    [skeleton, setSkeleton] = useState(false);
  const [route, setRoute] = useState('system'),
    [routeError, setRouteError] = useState('');
  const active = !['idle', 'ended'].includes(a.phase);
  const p = active
    ? a.partner
    : (a.personas.find((p) => p.id === personaId) ?? (a.partner?.id === personaId ? a.partner : undefined));
  const latest = a.lines.find(
    (l) =>
      l.messageId === a.heardReply && l.role === 'assistant' && l.final && !l.interrupted && l.text.trim(),
  );
  const turn = JSON.stringify([a.lastSession, a.lines.at(-1)?.messageId, latest?.messageId]);
  useEffect(() => {
    if (!active) return;
    setRouteError('');
    const tick = () => {
      setNow(Date.now());
      setRoute(a.outputRoute());
    };
    tick();
    const timer = setInterval(tick, 750);
    return () => clearInterval(timer);
  }, [active, a.started]);
  useEffect(() => {
    setSkeleton(false);
    if (!a.helpBusy) return;
    const timer = setTimeout(() => setSkeleton(true), 250);
    return () => clearTimeout(timer);
  }, [a.helpBusy]);
  if (!p)
    return (
      <Page>
        <Title>通话</Title>
        <Txt>{a.loaded ? '伙伴暂不可用。' : '正在读取伙伴…'}</Txt>
        <Act label="返回通讯录" onPress={() => router.replace('/')} />
      </Page>
    );
  const duration = a.started ? Math.max(0, Math.floor((now - a.started) / 1000)) : 0;
  const recovered = a.localReview?.partner?.id === p.id ? a.localReview : undefined;
  const visible = (active ? a.lines : (recovered?.lines ?? []))
    .filter((l) => (l.text || l.interrupted) && (sub === 0 || l.role === 'assistant'))
    .slice(-3);
  const peekable = active && sub === 2 && !!latest;
  const status = !active
    ? a.callError
      ? '通话已断开'
      : '已挂断'
    : a.phase === 'connecting'
      ? '正在接通…'
      : a.muted
        ? '已静音 · 仍可听见对方'
        : a.phase === 'speaking'
          ? p.name + ' 正在说…'
          : '正在听你慢慢说…';
  const strength =
    !active || a.muted
      ? 0
      : a.phase === 'speaking'
        ? 0.025 + 0.012 * Math.sin(now / 420)
        : Math.min(a.level, 0.1);
  const routeLabel =
    (
      { system: '系统控制输出', speaker: '外放', receiver: '听筒', headset: '耳机' } as Record<string, string>
    )[route] ?? route;
  async function changeRoute() {
    setRouteError('');
    try {
      await a.toggleRoute();
      setRoute(a.outputRoute());
    } catch (e) {
      if ((e as Error).name !== 'NotAllowedError') setRouteError('暂时无法切换，当前输出仍可使用。');
    }
  }
  return (
    <Page fill>
      <View style={s.between}>
        <Text style={s.small}>
          {String(Math.floor(duration / 60)).padStart(2, '0')}:{String(duration % 60).padStart(2, '0')}
        </Text>
        <View style={styles.captionGroup}>
          {['全部字幕', '只看对方', '盲听'].map((label, i) => (
            <Pressable
              key={label}
              accessibilityRole="button"
              accessibilityLabel={label}
              accessibilityState={{ selected: i === sub }}
              onPress={() => {
                setSub(i);
                setPeekTurn('');
              }}
              style={[styles.captionButton, i === sub && { backgroundColor: color.soft }]}
            >
              <Txt small>{label}</Txt>
            </Pressable>
          ))}
        </View>
      </View>
      <View style={styles.stage}>
        <Pressable
          accessibilityRole={peekable ? 'button' : undefined}
          accessibilityLabel={peekable ? '偷看上一句' : p.name}
          disabled={!peekable}
          onPress={() => setPeekTurn(peekTurn === turn ? '' : turn)}
          style={[styles.ring, { transform: [{ scale: 1 + strength }] }]}
        >
          <View style={styles.innerRing}>
            <Avatar id={p.portraitId ?? p.id} name={p.name} size={108} />
          </View>
        </Pressable>
        <Title>{p.name}</Title>
        <Text accessibilityLiveRegion="polite" style={s.small}>
          {status}
        </Text>
        {sub === 2 && active && <Txt small>没听清？轻点头像偷看上一句</Txt>}
      </View>
      {peekable && peekTurn === turn && latest && (
        <Peek
          key={turn + latest.messageId}
          text={latest.text}
          session={a.lastSession}
          message={latest.messageId}
          connection={a.connection}
        />
      )}
      {sub !== 2 && (active || !!a.callError) && visible.length > 0 && (
        <View style={styles.captions}>
          {visible.map((line) => (
            <View
              key={line.messageId}
              style={{ alignSelf: line.role === 'user' ? 'flex-end' : 'flex-start', maxWidth: '92%' }}
            >
              <Txt small>{line.role === 'user' ? '我' : p.name}</Txt>
              <Txt>{line.text || '（未收齐）'}</Txt>
              {!active && (!line.final || line.interrupted) && <Txt small>未收齐</Txt>}
            </View>
          ))}
        </View>
      )}
      {active && (skeleton || a.hints.length > 0 || !!a.helpError) && (
        <View style={s.card}>
          <View style={s.between}>
            <View style={{ flex: 1 }}>
              <Txt>卡壳了？挑一句自己亲口念出来</Txt>
            </View>
            <Act label="收起" onPress={a.dismissHints} />
          </View>
          {skeleton && a.helpBusy && (
            <View accessibilityLabel="正在准备参考句" style={{ gap: 10 }}>
              <View style={styles.skeleton} />
              <View style={[styles.skeleton, { width: '54%' }]} />
            </View>
          )}
          {!!a.hints.length && (
            <View key={a.hintId} style={{ gap: 14 }} onLayout={() => a.acknowledgeHints(a.hintId)}>
              {a.hints.map((h, i) => (
                <View key={h.targetText} style={{ gap: 4 }}>
                  <Txt small>
                    {i === 0 ? '顺着往下说' : '把球抛回去'}
                    {h.matchedSavedExpressionId ? ' · 表达本里的词' : ''}
                  </Txt>
                  <Text style={styles.english}>
                    {h.targetText.split(/(___)/).map((part, j) => (
                      <Text key={j} style={part === '___' ? styles.slot : undefined}>
                        {part}
                      </Text>
                    ))}
                  </Text>
                  <Txt small>{[h.nativeHint, h.slotHintZh].filter(Boolean).join(' · ')}</Txt>
                </View>
              ))}
            </View>
          )}
          {!!a.helpError && (
            <>
              <Txt small>{a.helpError}</Txt>
              <Act label="再想两句" onPress={a.help} />
            </>
          )}
        </View>
      )}
      {active ? (
        <View style={{ marginTop: 'auto', gap: 12 }}>
          <View style={styles.controls}>
            <Control
              label={a.muted ? '取消静音' : '静音'}
              icon={a.muted ? 'mic-off' : 'mic'}
              onPress={a.toggleMute}
              selected={a.muted}
            />
            <Control
              label="救生圈"
              icon="life-buoy"
              selected
              disabled={!a.started || a.helpBusy}
              onPress={a.help}
            />
            <Control
              label={routeLabel}
              icon={route === 'headset' ? 'headphones' : 'volume-2'}
              disabled={!a.started || route === 'system' || route === 'headset'}
              onPress={() => void changeRoute()}
            />
          </View>
          {!!routeError && <Txt small>{routeError}</Txt>}
          <View style={{ alignItems: 'center' }}>
            <Control label="挂断" icon="phone-off" end onPress={a.hangup} />
          </View>
        </View>
      ) : (
        <>
          {!!a.callError && <Text style={s.notice}>{a.callError}</Text>}
          {!!a.callError && !!recovered?.lines.length && <Txt small>已收到的原话可以在复盘里查看。</Txt>}
          <View style={s.row}>
            <Act
              label="重新接通"
              kind="primary"
              onPress={() => a.dial(p, a.mode, { entryPoint: 'redial' })}
            />
            {!!recovered && (
              <Act
                label="先看复盘"
                onPress={() =>
                  router.replace({ pathname: '/review/[sessionId]', params: { sessionId: recovered.id } })
                }
              />
            )}
            {!!a.callError && <Act label="连接设置" onPress={() => router.push('/settings')} />}
            {Platform.OS !== 'web' && a.callError.includes('权限') && (
              <Act label="麦克风权限" onPress={() => void Linking.openSettings().catch(() => {})} />
            )}
            <Act label="返回通讯录" onPress={() => router.replace('/')} />
          </View>
        </>
      )}
    </Page>
  );
}
const styles = StyleSheet.create({
  stage: { alignItems: 'center', gap: 8, paddingVertical: 16 },
  ring: { padding: 8, borderRadius: 90, borderWidth: 1, borderColor: color.line },
  innerRing: { padding: 6, borderRadius: 78, borderWidth: 1, borderColor: '#B5CABE' },
  captionGroup: { flexDirection: 'row', alignItems: 'center', borderRadius: 24, backgroundColor: color.card },
  captionButton: {
    justifyContent: 'center',
    alignItems: 'center',
    minWidth: 48,
    minHeight: 48,
    paddingHorizontal: 9,
    borderRadius: 24,
  },
  captions: { gap: 10, minHeight: 46 },
  controls: { flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'flex-start', marginTop: 12 },
  control: { alignItems: 'center', gap: 5, minWidth: 52, maxWidth: 110 },
  circle: {
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.card,
  },
  hangup: { width: 64, height: 64, borderRadius: 32, backgroundColor: color.red },
  skeleton: { width: '78%', height: 14, borderRadius: 7, backgroundColor: color.line },
  english: { color: color.ink, fontSize: 17, lineHeight: 25, fontWeight: '500' },
  slot: { backgroundColor: color.soft, color: color.green, fontWeight: '700' },
});
