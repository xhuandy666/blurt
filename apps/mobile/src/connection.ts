import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
export type Connection = { origin: string; token: string };
const key = 'voicemate.connection.v1';
export const initialConnection = (): Connection => ({
  origin: Platform.OS === 'web' ? location.origin : '',
  token: '',
});
export function validateOrigin(input: string) {
  let u: URL;
  try {
    u = new URL(
      input
        .trim()
        .replaceAll('：', ':')
        .replaceAll('／', '/')
        .replace(/[。．]/g, '.'),
    );
  } catch {
    throw Error('请填写完整服务器地址，例如 https://voice.example.com。');
  }
  if (u.username || u.password || u.search || u.hash || u.pathname !== '/')
    throw Error('请填写服务器根地址，例如 https://voice.example.com。');
  if (
    u.protocol !== 'https:' &&
    !(u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))
  )
    throw Error('手机连接远端服务需要 HTTPS。');
  return u.origin;
}
export async function readConnection(): Promise<Connection> {
  const saved = Platform.OS === 'web' ? sessionStorage.getItem(key) : await SecureStore.getItemAsync(key);
  if (!saved) return initialConnection();
  try {
    const v = JSON.parse(saved);
    return {
      origin: Platform.OS === 'web' ? location.origin : validateOrigin(v.origin),
      token: typeof v.token === 'string' ? v.token : '',
    };
  } catch {
    return initialConnection();
  }
}
export async function saveConnection(c: Connection) {
  const json = JSON.stringify(c);
  if (Platform.OS === 'web') sessionStorage.setItem(key, json);
  else await SecureStore.setItemAsync(key, json);
}
export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}
export async function api<T>(c: Connection, path: string, init: RequestInit = {}): Promise<T> {
  if (!c.origin) throw Error('请先在设置中连接自托管服务。');
  const res = await fetch(c.origin + '/api' + path, {
    ...init,
    headers: {
      ...(c.token ? { Authorization: 'Bearer ' + c.token } : {}),
      ...(init.body ? { 'Content-Type': 'application/json' } : {}),
      ...init.headers,
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, data.error || '服务请求失败（' + res.status + '）。');
  return data;
}
