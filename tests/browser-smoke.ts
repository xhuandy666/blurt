import { chromium } from 'playwright-core';
import assert from 'node:assert/strict';
import { fixture } from './fixture.ts';

const f = await fixture();
const browser = await chromium.launch({
  channel: process.env.CHROME_CHANNEL || 'chrome',
  headless: true,
  args: [
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    '--autoplay-policy=no-user-gesture-required',
  ],
});
try {
  const page = await browser.newPage({
    viewport: { width: 390, height: 844 },
    permissions: ['microphone'],
  });
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  await page.goto(f.url);
  await page.getByLabel('搜索联系人').fill('室友');
  await page.getByRole('button', { name: '拨给 Milo' }).waitFor();
  assert.equal(await page.getByRole('button', { name: '拨给 Iris' }).count(), 0);
  assert.equal(await page.getByText(/尚未通话|OpenAI Realtime|级联语音/).count(), 0);
  const socketReady = page.waitForEvent('websocket', (ws) => ws.url().endsWith('/api/call'));
  await page.getByRole('button', { name: /拨给 Milo/ }).click();
  const socket = await socketReady;
  await f.inbox.take('response.create');
  const frame = await f.inbox.take('input_audio_buffer.append');
  assert.equal(Buffer.from(frame.audio, 'base64').length, 960);
  const duration = Number(process.env.VOICEMATE_SMOKE_SECONDS || 0);
  const holdUntil = Date.now() + duration * 1000;
  f.greeting(3);
  await page.getByText('Hey! How was your day?').waitFor();
  assert.equal(await page.getByText(/OpenAI Realtime|级联语音/).count(), 0);
  f.send({ type: 'input_audio_buffer.speech_started', item_id: 'user-1' });
  await f.inbox.take('response.cancel');
  const cut = await f.inbox.take('conversation.item.truncate');
  assert.ok(cut.audio_end_ms < 3000);
  f.send({
    type: 'conversation.item.input_audio_transcription.delta',
    item_id: 'user-1',
    delta: 'I have a',
  });
  const caption = page.getByTestId('call-caption').filter({ hasText: 'I have a' });
  await caption.waitFor();
  const streamingBubble = await caption.elementHandle();
  f.send({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'user-1',
    transcript: 'I have a 面试 tomorrow.',
  });
  await page.getByText('I have a 面试 tomorrow.').waitFor();
  assert.ok(
    await streamingBubble!.evaluate((el) => el.isConnected && el.textContent?.includes('面试 tomorrow.')),
  );
  await page.setViewportSize({ width: 320, height: 568 });
  const hangup = await page.getByRole('button', { name: '挂断' }).boundingBox();
  assert.ok(hangup && hangup.x >= 0 && hangup.x + hangup.width <= 320 && hangup.y + hangup.height <= 568);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: '只看对方' }).click();
  assert.equal(await page.getByText('I have a 面试 tomorrow.').count(), 0);
  await page.getByRole('button', { name: '盲听' }).click();
  await page.getByText('没听清？轻点头像偷看上一句').waitFor();
  await page.getByRole('button', { name: '全部字幕' }).click();
  await page.getByText('I have a 面试 tomorrow.').waitFor();
  await page.getByRole('button', { name: '静音', exact: true }).click();
  await page.getByRole('button', { name: '取消静音' }).waitFor();
  await page.getByRole('button', { name: '救生圈' }).click();
  await page.getByText('For me, it was ___.').waitFor();
  await page.getByText('What about you?').waitFor();
  const playbackFinished = socket.waitForEvent('framesent', ({ payload }) => {
    const event = JSON.parse(String(payload));
    return event.type === 'playback.finished' && event.messageId === 'reply-2';
  });
  f.send({ type: 'response.created', response: { id: 'reply-2' } });
  f.send({
    type: 'response.output_audio.delta',
    response_id: 'reply-2',
    item_id: 'item-2',
    content_index: 0,
    delta: Buffer.alloc(4800).toString('base64'),
  });
  f.send({
    type: 'response.output_audio_transcript.done',
    response_id: 'reply-2',
    transcript: 'Good luck with the interview!',
  });
  f.send({ type: 'response.output_audio.done', response_id: 'reply-2' });
  f.send({ type: 'response.done', response: { id: 'reply-2', status: 'completed' } });
  await page.getByText('Good luck with the interview!').waitFor();
  await page.getByText('已静音 · 仍可听见对方').waitFor();
  await playbackFinished;
  await page.getByRole('button', { name: '取消静音' }).click();
  while (Date.now() < holdUntil) {
    await f.inbox.take('input_audio_buffer.append');
    await page.waitForTimeout(Math.min(5000, holdUntil - Date.now()));
  }
  await page.getByRole('button', { name: /挂断/ }).click();
  await page.getByRole('button', { name: /再拨一次/ }).waitFor();
  await page.getByRole('heading', { name: '通话复盘' }).waitFor();
  await page.getByTestId('review-line').filter({ hasText: '已打断或未收齐' }).first().waitFor();
  const userRow = page.getByTestId('review-line').filter({ hasText: 'I have a 面试 tomorrow.' });
  await userRow.getByRole('button', { name: '查看译文' }).click();
  await userRow.getByText('我明天有一场面试。').waitFor();
  await userRow.getByText('补上刚才那个词').click();
  await userRow.getByRole('button', { name: '听 Milo 读' }).click();
  await userRow.locator('audio[src^="blob:"]').waitFor();
  const reviewUrl = page.url();
  await page.reload();
  await page.getByTestId('review-line').filter({ hasText: 'I have a 面试 tomorrow.' }).waitFor();
  await page.getByRole('button', { name: '返回通讯录' }).click();
  await page.getByRole('button', { name: '最近通话' }).click();
  await page.getByRole('button', { name: /Milo ·/ }).click();
  assert.equal(page.url(), reviewUrl);
  await page.goto(f.url);
  await page.getByRole('button', { name: 'Milo 的个人信息' }).click();
  await page.getByRole('button', { name: '编辑', exact: true }).click();
  await page.getByLabel('姓名', { exact: true }).fill('Milo Lee');
  await page.getByLabel('人设', { exact: true }).fill('Speak gently and ask about books.');
  await page.getByRole('button', { name: '保存个人信息' }).click();
  await page.getByText('已保存，下次通话生效。').waitFor();
  await page.getByRole('button', { name: '手动记一条' }).click();
  await page.getByLabel('内容', { exact: true }).fill('喜欢听爵士乐');
  await page.getByRole('button', { name: '保存记忆' }).click();
  await page.getByText('喜欢听爵士乐', { exact: true }).waitFor();
  await page.reload();
  await page.getByText('喜欢听爵士乐').waitFor();
  await page.getByText('Speak gently and ask about books.').waitFor();
  await page.goto(f.url + '/settings');
  await page.getByRole('button', { name: '学习复盘' }).click();
  await page.getByLabel('模型名称', { exact: true }).fill('updated-review-model');
  await page.getByRole('button', { name: '保存服务配置' }).click();
  await page.getByText('服务配置已保存。').waitFor();
  await page.getByRole('button', { name: '返回通讯录' }).click();
  await page.getByRole('button', { name: '拨给 Milo Lee' }).waitFor();
  await page.setViewportSize({ width: 1150, height: 800 });
  await page.getByRole('button', { name: '街角', exact: true }).click();
  await page.getByRole('button', { name: '看 Iris 简介' }).click();
  await page.getByRole('button', { name: '查看 Iris 的个人信息' }).click();
  await page.getByRole('heading', { name: '个人信息' }).waitFor();
  assert.equal(await page.getByText('喜欢听爵士乐').count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(reviewUrl);
  await page
    .getByTestId('review-line')
    .filter({ hasText: 'Good luck with the interview!' })
    .getByText('Milo', { exact: true })
    .waitFor();
  await page.goto(f.url);
  await page.getByRole('button', { name: '街角', exact: true }).click();
  await page.getByRole('button', { name: '看 Iris 简介' }).click();
  await page.getByRole('button', { name: '去打个招呼' }).click();
  await f.inbox.take('response.create');
  for (const socket of f.handle.wss.clients) socket.terminate();
  await page.getByText('通话连接已断开，可以重新拨号。').waitFor();
  await page.goto(f.url);
  await page.evaluate(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      throw new DOMException('denied', 'NotAllowedError');
    };
  });
  await page.getByRole('button', { name: '街角', exact: true }).click();
  await page.getByRole('button', { name: '看 Leo 简介' }).click();
  await page.getByRole('button', { name: '去打个招呼' }).click();
  await page.getByText(/麦克风权限未开启/).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Browser smoke passed: Expo web, 20 ms microphone PCM, playback, barge-in, final transcripts, mute, hangup, two hints, review translation and voice replay.',
  );
} finally {
  await browser.close();
  await f.close();
}
