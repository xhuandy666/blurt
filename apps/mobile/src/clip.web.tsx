import React, { useEffect, useRef, useState } from 'react';
import { Act, Txt } from './ui';
import { fetchClip, type ClipProps } from './clip-request';
export default function Clip(props: ClipProps) {
  const [url, setUrl] = useState(''),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    alive = useRef(true),
    urlRef = useRef('');
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    };
  }, []);
  async function play() {
    setBusy(true);
    setError('');
    try {
      const blob = await (await fetchClip(props)).blob();
      if (alive.current) setUrl((urlRef.current = URL.createObjectURL(blob)));
    } catch (e) {
      if (alive.current) setError((e as Error).message);
    } finally {
      if (alive.current) setBusy(false);
    }
  }
  return (
    <>
      {url ? (
        <audio aria-label="伙伴朗读" controls autoPlay src={url} />
      ) : (
        <Act
          label={busy ? '准备音频…' : (props.label ?? '听伙伴朗读')}
          disabled={busy}
          onPress={() => void play()}
        />
      )}
      {!!error && <Txt small>{error}</Txt>}
    </>
  );
}
