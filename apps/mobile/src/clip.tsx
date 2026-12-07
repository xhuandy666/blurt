import React, { useEffect, useRef, useState } from 'react';
import { File, Paths } from 'expo-file-system';
import { useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { Act, Txt } from './ui';
import { fetchClip, type ClipProps } from './clip-request';
export default function Clip(props: ClipProps) {
  const player = useAudioPlayer(null),
    status = useAudioPlayerStatus(player),
    file = useRef<File | null>(null),
    alive = useRef(true);
  const [busy, setBusy] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (file.current?.exists) file.current.delete();
    };
  }, []);
  async function play() {
    setBusy(true);
    setError('');
    try {
      if (!file.current) {
        const bytes = new Uint8Array(await (await fetchClip(props)).arrayBuffer());
        if (!alive.current) return;
        const f = new File(
          Paths.cache,
          'voice-' + Date.now() + '-' + Math.random().toString(36).slice(2) + '.wav',
        );
        file.current = f;
        f.create();
        f.write(bytes);
        player.replace(f.uri);
      } else if (status.playing) {
        player.pause();
        return;
      } else if (
        status.didJustFinish ||
        (player.duration > 0 && player.currentTime >= player.duration - 0.05)
      )
        await player.seekTo(0);
      if (alive.current) player.play();
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <>
      <Act
        label={busy ? '准备音频…' : status.playing ? '暂停朗读' : (props.label ?? '听伙伴朗读')}
        disabled={busy}
        onPress={() => void play()}
      />
      {!!error && <Txt small>{error}</Txt>}
    </>
  );
}
