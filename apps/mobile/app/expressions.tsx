import React, { useCallback, useState } from 'react';
import { Text, View } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import type { ExpressionBook, ExpressionStatus, SavedExpression } from '@voicemate/shared';
import { api } from '../src/connection';
import { useVoice } from '../src/state';
import { Sheet } from '../src/corner';
import { Page, Back, Act, Title, Txt, color, s } from '../src/ui';
import Clip from '../src/clip';
import { saveMarkdown } from '../src/export-book';

export default function Expressions() {
  const a = useVoice(),
    connection = a.connection;
  const [book, setBook] = useState<ExpressionBook>(),
    [filter, setFilter] = useState<ExpressionStatus>('active'),
    [open, setOpen] = useState(''),
    [remove, setRemove] = useState<SavedExpression>(),
    [exporting, setExporting] = useState(false),
    [originals, setOriginals] = useState(false),
    [busy, setBusy] = useState(false),
    [notice, setNotice] = useState(''),
    [error, setError] = useState(''),
    [epoch, setEpoch] = useState(0);
  useFocusEffect(
    useCallback(() => {
      if (!a.loaded) return;
      let alive = true;
      setBook(undefined);
      setError('');
      api<ExpressionBook>(connection, '/expressions')
        .then((data) => {
          if (alive) setBook(data);
        })
        .catch((e) => {
          if (alive) setError(e.message);
        });
      return () => {
        alive = false;
      };
    }, [connection, a.loaded, epoch]),
  );
  async function change(path: string, method: string, body?: object) {
    if (busy) return;
    setBusy(true);
    setError('');
    setNotice('');
    try {
      await api(connection, '/expressions/' + path, {
        method,
        body: body ? JSON.stringify(body) : undefined,
      });
      setRemove(undefined);
      setBook(await api<ExpressionBook>(connection, '/expressions'));
      void a.refresh();
    } catch (e) {
      setError((e as Error).message);
      setRemove(undefined);
    } finally {
      setBusy(false);
    }
  }
  async function download() {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      const res = await fetch(
        connection.origin + '/api/expressions/export?originals=' + (originals ? '1' : '0'),
        {
          headers: connection.token ? { Authorization: 'Bearer ' + connection.token } : {},
        },
      );
      if (!res.ok) throw Error('导出失败，请检查连接后重试。');
      await saveMarkdown(await res.text());
      setNotice('表达本已导出。');
      setExporting(false);
    } catch (e) {
      setExporting(false);
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const items = book?.items.filter((x) => x.status === filter) ?? [];
  return (
    <Page>
      <View style={s.between}>
        <Back label="上一页" onPress={() => (router.canGoBack() ? router.back() : router.replace('/'))} />
        <Act
          label="导出 Markdown"
          disabled={!book?.count || busy}
          onPress={() => {
            setOriginals(false);
            setExporting(true);
          }}
        />
      </View>
      <Title>我的表达本</Title>
      <View style={s.row}>
        {(['active', 'paused'] as const).map((status) => (
          <Act
            key={status}
            label={status === 'active' ? '想再用' : '暂时放下'}
            kind={filter === status ? 'primary' : 'soft'}
            onPress={() => setFilter(status)}
          />
        ))}
      </View>
      {!!error && (
        <View style={s.row}>
          <Txt>{error}</Txt>
          <Act label="刷新" onPress={() => setEpoch((v) => v + 1)} />
        </View>
      )}
      {!!notice && <Txt small>{notice}</Txt>}
      {!book && !error && <Txt small>正在读取表达本…</Txt>}
      {!!book && !items.length && (
        <Txt small>
          {filter === 'active'
            ? '下次在通话复盘点「收入表达本」，喜欢的说法就会出现在这里。'
            : '这里还没有暂时放下的表达。'}
        </Txt>
      )}
      {items.map((item) => (
        <View key={item.id} style={s.card}>
          <Text style={[s.headline, { color: color.green }]}>{item.phrase}</Text>
          <Txt>{item.contextZh}</Txt>
          {item.sources.length > 0 && (
            <>
              <Act
                label={open === item.id ? '收起原句' : '我当时怎么说'}
                onPress={() => setOpen(open === item.id ? '' : item.id)}
              />
              {open === item.id && (
                <View style={{ gap: 8 }}>
                  <Txt small>原句仅自己可见</Txt>
                  {item.sources.map((source) => (
                    <View key={source.sessionId + '/' + source.messageId} style={{ gap: 3 }}>
                      <Txt>{source.original}</Txt>
                      <Txt small>{source.sentence}</Txt>
                    </View>
                  ))}
                </View>
              )}
              <Clip
                connection={connection}
                path={
                  '/sessions/' +
                  encodeURIComponent(item.sources[0].sessionId) +
                  '/cards/' +
                  encodeURIComponent(item.sources[0].messageId) +
                  '/audio'
                }
                label={'听 ' + item.sources[0].partner + ' 读'}
              />
            </>
          )}
          <View style={s.row}>
            <Act
              disabled={busy}
              label={filter === 'active' ? '暂时放下' : '恢复到想再用'}
              onPress={() =>
                void change(item.id, 'PATCH', { status: filter === 'active' ? 'paused' : 'active' })
              }
            />
            <Act disabled={busy} label="移除" onPress={() => setRemove(item)} />
          </View>
        </View>
      ))}
      {book?.trialAvailable && (
        <View style={s.card}>
          <Text style={s.headline}>试用跨伙伴引导</Text>
          <Txt small>话题刚好合适时，伙伴可以顺着聊，为你留个用上收藏表达的机会。</Txt>
          <Act
            disabled={busy}
            label={book.optedIn ? '退出试用' : '参加试用'}
            onPress={() => void change('trial', 'PATCH', { optedIn: !book.optedIn })}
          />
        </View>
      )}
      {remove && (
        <Sheet onClose={() => setRemove(undefined)}>
          <Title>从表达本移除 {remove.phrase}？</Title>
          <Txt small>原通话和复盘仍可回看。</Txt>
          <View style={s.row}>
            <Act label="取消" onPress={() => setRemove(undefined)} />
            <Act
              label="确认移除"
              disabled={busy}
              kind="end"
              onPress={() => void change(remove.id, 'DELETE')}
            />
          </View>
        </Sheet>
      )}
      {exporting && (
        <Sheet onClose={() => setExporting(false)}>
          <Title>导出表达本</Title>
          <Txt>文件包含全部 {book?.count} 条表达、中英语境和当前状态。</Txt>
          <Act label={(originals ? '☑' : '□') + ' 附上我的原句'} onPress={() => setOriginals(!originals)} />
          <View style={s.row}>
            <Act label="取消" onPress={() => setExporting(false)} />
            <Act kind="primary" disabled={busy} label="保存 Markdown" onPress={() => void download()} />
          </View>
        </Sheet>
      )}
    </Page>
  );
}
