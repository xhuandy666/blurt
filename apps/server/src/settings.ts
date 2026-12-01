import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import type { Store } from '@voicemate/db';
import { scope, type Scope, type Service, type Services } from '@voicemate/shared';
import type { RealtimeConfig } from '@voicemate/voice-engine';

const official = 'https://api.openai.com/v1';
export function defaultServices(config: RealtimeConfig): Services {
  const profile = (model: string) => ({ model, apiKey: config.apiKey, baseUrl: official });
  return {
    native: profile(config.model),
    asr: profile(config.transcription),
    chat: profile('gpt-4.1-mini'),
    review: profile('gpt-4.1-mini'),
    tts: profile('gpt-4o-mini-tts'),
  };
}
export function serviceAvailable(s: Service) {
  return Boolean(s.apiKey) || new URL(s.baseUrl).hostname !== 'api.openai.com';
}
function deploymentKey(path: string) {
  try {
    return readFileSync(path);
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const key = randomBytes(32);
  try {
    writeFileSync(path, key, { flag: 'wx', mode: 0o600 });
    return key;
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'EEXIST') return readFileSync(path);
    throw e;
  }
}
type SavedProfile = { baseUrl?: string; model?: string; secret?: string };
export function settingsStore(db: Store, keyPath: string, defaults: () => Services) {
  let writing = Promise.resolve();
  const encrypt = (s: string) => {
    const iv = randomBytes(12),
      cipher = createCipheriv('aes-256-gcm', deploymentKey(keyPath), iv);
    const text = Buffer.concat([cipher.update(s, 'utf8'), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), text]).toString('base64');
  };
  const decrypt = (s: string) => {
    const b = Buffer.from(s, 'base64'),
      cipher = createDecipheriv('aes-256-gcm', readFileSync(keyPath), b.subarray(0, 12));
    cipher.setAuthTag(b.subarray(12, 28));
    return Buffer.concat([cipher.update(b.subarray(28)), cipher.final()]).toString('utf8');
  };
  async function get() {
    const services = defaults(),
      saved = (await db.settings()) as Partial<Record<Scope, SavedProfile>>;
    for (const name of scope.options) {
      const v = saved[name];
      if (!v) continue;
      const d = services[name],
        baseUrl = v.baseUrl ?? d.baseUrl;
      services[name] = {
        baseUrl,
        model: v.model ?? d.model,
        apiKey:
          v.secret !== undefined
            ? v.secret
              ? decrypt(v.secret)
              : ''
            : baseUrl === d.baseUrl
              ? d.apiKey
              : '',
      };
    }
    return services;
  }
  return {
    get,
    async masked() {
      const s = await get();
      return Object.fromEntries(
        scope.options.map((k) => [
          k,
          { baseUrl: s[k].baseUrl, model: s[k].model, hasKey: Boolean(s[k].apiKey) },
        ]),
      );
    },
    patch(patches: Partial<Record<Scope, Partial<Service>>>) {
      const task = writing.then(async () => {
        const saved = (await db.settings()) as Partial<Record<Scope, SavedProfile>>,
          current = await get();
        const changes: Record<string, SavedProfile> = {};
        for (const name of scope.options) {
          const p = patches[name];
          if (!p) continue;
          const baseUrl = (p.baseUrl ?? current[name].baseUrl).replace(/\/+$/, '');
          const v = { ...saved[name], baseUrl, model: p.model ?? current[name].model };
          if (baseUrl !== current[name].baseUrl) v.secret = '';
          if (p.apiKey !== undefined) v.secret = p.apiKey ? encrypt(p.apiKey) : '';
          changes[name] = v;
        }
        if (Object.keys(changes).length) await db.setSettings(changes);
      });
      writing = task.catch(() => {});
      return task;
    },
  };
}
export type SettingsStore = ReturnType<typeof settingsStore>;
