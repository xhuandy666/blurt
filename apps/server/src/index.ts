import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import { resolve } from 'node:path';
import { startGateway } from './gateway.ts';
import { defaultServices } from './settings.ts';
import { scope } from '@voicemate/shared';
import { roommate } from '@voicemate/persona';

function settings() {
  const local = existsSync('.env') ? parseEnv(readFileSync('.env', 'utf8')) : {};
  return { ...local, ...process.env };
}
const settingsAtBoot = settings();
const host = settingsAtBoot.HOST || '127.0.0.1';
const port = Number(settingsAtBoot.PORT || 8787);
const { TLS_CERT_FILE, TLS_KEY_FILE } = settingsAtBoot;
if (Boolean(TLS_CERT_FILE) !== Boolean(TLS_KEY_FILE))
  throw Error('请同时设置 TLS_CERT_FILE 和 TLS_KEY_FILE。');
const tls =
  TLS_CERT_FILE && TLS_KEY_FILE
    ? { cert: readFileSync(TLS_CERT_FILE), key: readFileSync(TLS_KEY_FILE) }
    : undefined;
await startGateway({
  host,
  port,
  tls,
  expressionTrial: settingsAtBoot.BLURT_EXPRESSION_TRIAL === '1',
  dbPath: resolve('data/voicemate.db'),
  webRoot: 'apps/mobile/dist',
  accessToken: settingsAtBoot.VOICEMATE_ACCESS_TOKEN || '',
  config: realtimeConfig,
  services: () => {
    const env = settings(),
      services = defaultServices(realtimeConfig());
    for (const name of scope.options) {
      const prefix = 'VOICEMATE_' + name.toUpperCase() + '_';
      const baseUrl = (env[prefix + 'BASE_URL'] || services[name].baseUrl).replace(/\/+$/, '');
      services[name] = {
        baseUrl,
        model: env[prefix + 'MODEL'] || services[name].model,
        apiKey: env[prefix + 'API_KEY'] ?? (baseUrl === services[name].baseUrl ? services[name].apiKey : ''),
      };
    }
    return services;
  },
});
console.info('VoiceMate listening on ' + (tls ? 'https://' : 'http://') + host + ':' + port);

function realtimeConfig() {
  const env = settings();
  return {
    apiKey: env.OPENAI_API_KEY || '',
    model: env.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1',
    voice: env.OPENAI_REALTIME_VOICE || 'cedar',
    transcription: env.OPENAI_TRANSCRIPTION_MODEL || 'gpt-transcribe',
    instructions: roommate.instructions,
  };
}
