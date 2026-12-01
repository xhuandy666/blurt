import { type Connection } from './connection';
export interface ClipProps {
  connection: Connection;
  path: string;
}
export async function fetchClip({ connection, path }: ClipProps) {
  const res = await fetch(connection.origin + '/api' + path, {
    method: 'POST',
    headers: connection.token ? { Authorization: 'Bearer ' + connection.token } : {},
  });
  if (!res.ok) throw Error('朗读失败，请检查本次通话音色对应的语音合成服务。');
  return res;
}
