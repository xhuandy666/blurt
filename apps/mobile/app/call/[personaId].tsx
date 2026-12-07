import React, { useEffect, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  Linking,
  Platform,
  ScrollView,
  Text,
  View,
  Pressable,
  StyleSheet,
  useWindowDimensions,
} from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { api, type Connection } from '../../src/connection';
import { useVoice } from '../../src/state';
import { Page, Txt, Act, Avatar, Title, Icon, color, s, serif, type IconName } from '../../src/ui';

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

type Caption = { messageId: string; role: string; text: string; final: boolean; interrupted?: boolean };

const Bubble = React.memo(function Bubble({
  line,
  name,
  animate,
  ended,
}: {
  line: Caption;
  name: string;
  animate: boolean;
  ended: boolean;
}) {
  const progress = useRef(new Animated.Value(1)).current;
  useEffect(() => {
    if (!animate) {
      progress.setValue(1);
      return;
    }
    progress.setValue(0);
    const entry = Animated.timing(progress, {
      toValue: 1,
      duration: 160,
      easing: Easing.out(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web',
    });
    entry.start();
    return () => entry.stop();
  }, [progress, animate]);
  const own = line.role === 'user';
  return (
    <Animated.View
      testID="call-caption"
      style={[
        styles.message,
        own ? styles.outgoing : styles.incoming,
        {
          opacity: progress,
          transform: [{ translateY: progress.interpolate({ inputRange: [0, 1], outputRange: [5, 0] }) }],
        },
      ]}
    >
      <Text style={[styles.speaker, own && styles.ownSpeaker]}>{own ? '我' : name}</Text>
      <Text style={[styles.words, own && styles.ownWords]}>{line.text.trim() || '（未收齐）'}</Text>
      {ended && !!line.text.trim() && (!line.final || line.interrupted) && <Txt small>未收齐</Txt>}
    </Animated.View>
  );
});

function Captions({ lines, name, ended }: { lines: Caption[]; name: string; ended: boolean }) {
  const scroll = useRef<ScrollView>(null),
    follow = useRef(true);
  const [motion, setMotion] = useState(false);
  const { height } = useWindowDimensions();
  useEffect(() => {
    let alive = true;
    void AccessibilityInfo.isReduceMotionEnabled().then((v) => {
      if (alive) setMotion(!v);
    });
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', (v) => setMotion(!v));
    return () => {
      alive = false;
      sub.remove();
    };
  }, []);
  return (
    <ScrollView
      ref={scroll}
      testID="call-captions"
      nestedScrollEnabled
      style={{ height: Math.max(140, Math.min(315, height * 0.31)), flexGrow: 0 }}
      contentContainerStyle={styles.captions}
      onContentSizeChange={() => {
        if (follow.current) scroll.current?.scrollToEnd({ animated: false });
      }}
      onScroll={({ nativeEvent: e }) => {
        follow.current = e.contentOffset.y + e.layoutMeasurement.height >= e.contentSize.height - 36;
      }}
      scrollEventThrottle={32}
    >
      {lines.map((line) => (
        <Bubble key={line.messageId} line={line} name={name} animate={motion} ended={ended} />
      ))}
    </ScrollView>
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
  const visible = (active ? a.lines : (recovered?.lines ?? [])).filter(
    (l) => (l.text.trim() || l.interrupted) && (sub === 0 || l.role === 'assistant'),
  );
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
          : '正在听你说话';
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
    <Page
      fill
      footer={
        active ? (
          <View style={styles.dock}>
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
                selected={a.helpBusy || !!a.hints.length}
                disabled={!a.started || a.helpBusy}
                onPress={a.help}
              />
              <Control
                label={routeLabel}
                icon={route === 'headset' ? 'headphones' : 'volume-2'}
                disabled={!a.started || route === 'system' || route === 'headset'}
                onPress={() => void changeRoute()}
              />
              <Control label="挂断" icon="phone-off" end onPress={a.hangup} />
            </View>
            {!!routeError && <Txt small>{routeError}</Txt>}
          </View>
        ) : undefined
      }
    >
      <View style={s.between}>
        <Text style={styles.clock}>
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
            <Avatar id={p.portraitId ?? p.id} name={p.name} size={96} />
          </View>
        </Pressable>
        <Text accessibilityRole="header" style={styles.name}>
          {p.name}
        </Text>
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
      {sub !== 2 && (active || !!a.callError) && (
        <Captions key={a.lastSession + '/' + sub} lines={visible} name={p.name} ended={!active} />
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
      {!active && (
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
  clock: { color: color.muted, fontSize: 14, fontVariant: ['tabular-nums'], letterSpacing: 1 },
  name: { fontFamily: serif, color: color.ink, fontSize: 38, lineHeight: 44, letterSpacing: -1.3 },
  stage: { alignItems: 'center', gap: 5, paddingVertical: 12 },
  ring: { backgroundColor: '#EEF1E7', padding: 8, borderRadius: 90, borderWidth: 1, borderColor: color.line },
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
  captions: { gap: 10, justifyContent: 'flex-end', flexGrow: 1, paddingHorizontal: 2, paddingVertical: 5 },
  message: {
    flexShrink: 0,
    maxWidth: '88%',
    minWidth: 54,
    paddingVertical: 9,
    paddingHorizontal: 15,
    borderRadius: 19,
    gap: 2,
  },
  incoming: {
    alignSelf: 'flex-start',
    backgroundColor: color.card,
    borderWidth: 1,
    borderColor: color.line,
    borderBottomLeftRadius: 5,
  },
  outgoing: { alignSelf: 'flex-end', backgroundColor: color.green, borderBottomRightRadius: 5 },
  speaker: { color: color.muted, fontSize: 11, lineHeight: 16, fontWeight: '600' },
  ownSpeaker: { color: '#CDDED1', textAlign: 'right' },
  words: {
    color: color.ink,
    fontSize: 17,
    lineHeight: 25,
    ...Platform.select({ web: { overflowWrap: 'anywhere' as const } }),
  },
  ownWords: { color: '#FAFAF4' },
  dock: {
    alignSelf: 'center',
    width: '100%',
    maxWidth: 640,
    backgroundColor: color.paper,
    borderTopWidth: 1,
    borderColor: color.line,
    paddingVertical: 12,
    paddingHorizontal: 10,
  },
  controls: { flexDirection: 'row', justifyContent: 'space-evenly', alignItems: 'flex-start' },
  control: { alignItems: 'center', gap: 5, minWidth: 52, maxWidth: 110 },
  circle: {
    width: 50,
    height: 50,
    borderRadius: 25,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: color.card,
  },
  hangup: { width: 50, height: 50, borderRadius: 25, backgroundColor: color.red },
  skeleton: { width: '78%', height: 14, borderRadius: 7, backgroundColor: color.line },
  english: { color: color.ink, fontSize: 17, lineHeight: 25, fontWeight: '500' },
  slot: { backgroundColor: color.soft, color: color.green, fontWeight: '700' },
});
