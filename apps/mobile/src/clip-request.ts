import { type Connection } from './connection';
export interface ClipProps {
  connection: Connection;
  path: string;
  label?: string;
}
export async function fetchClip({ connection, path }: ClipProps) {
  const res = await fetch(connection.origin + '/api' + path, {
    method: 'POST',
    headers: connection.token ? { Authorization: 'Bearer ' + connection.token } : {},
  });
  if (!res.ok) {
    const error = await res.json().catch(() => ({}));
    throw Error(error.error ?? '音频暂时不可用。');
  }
  return res;
}
