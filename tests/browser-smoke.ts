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
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, permissions: ['microphone'] });
  const errors: string[] = [];
  page.on('pageerror', (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  await page.goto(f.url);
  await page.getByRole('button', { name: /拨给 Milo/ }).click();
  await f.inbox.take('response.create');
  const frame = await f.inbox.take('input_audio_buffer.append');
  assert.equal(Buffer.from(frame.audio, 'base64').length, 960);
  f.greeting(3);
  await page.getByText('Hey! How was your day?').waitFor();
  f.send({ type: 'input_audio_buffer.speech_started', item_id: 'user-1' });
  await f.inbox.take('response.cancel');
  const cut = await f.inbox.take('conversation.item.truncate');
  assert.ok(cut.audio_end_ms < 3000);
  f.send({
    type: 'conversation.item.input_audio_transcription.completed',
    item_id: 'user-1',
    transcript: 'I have a 面试 tomorrow.',
  });
  await page.getByText('I have a 面试 tomorrow.').waitFor();
  await page.getByRole('button', { name: '静音', exact: true }).click();
  await page.getByRole('button', { name: '取消静音' }).waitFor();
  await page.getByRole('button', { name: '救生圈' }).click();
  await page.getByText('我准备好了。').waitFor();
  await page.getByText('有什么建议吗？').waitFor();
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
  await page.getByText('正在听你说').waitFor();
  await page.getByRole('button', { name: /挂断/ }).click();
  await page.getByRole('button', { name: /再拨一次/ }).waitFor();
  await page.getByRole('heading', { name: '通话复盘' }).waitFor();
  const userRow = page.locator('.review-line').filter({ hasText: 'I have a 面试 tomorrow.' });
  await userRow.getByRole('button', { name: '查看译文' }).click();
  await userRow.getByText('我明天有一场面试。').waitFor();
  await userRow.getByText('有更地道的说法').click();
  await userRow.getByRole('button', { name: '听伙伴朗读' }).click();
  await userRow.locator('audio[src^="blob:"]').waitFor();
  assert.deepEqual(errors, []);
  console.log(
    'Browser smoke passed: Expo web, 20 ms microphone PCM, playback, barge-in, final transcripts, mute, hangup, two hints, review translation and voice replay.',
  );
} finally {
  await browser.close();
  await f.close();
}
