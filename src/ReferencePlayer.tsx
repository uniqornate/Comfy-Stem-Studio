import { useEffect, useRef, useState } from 'react';
import { Pause, Play, Square } from 'lucide-react';
import type { ReferenceAudio } from './types';

function clock(seconds: number) {
  if (!Number.isFinite(seconds)) return '0:00';
  const whole = Math.floor(seconds);
  return `${Math.floor(whole / 60)}:${String(whole % 60).padStart(2, '0')}`;
}

export function ReferencePlayer({ reference }: { reference: ReferenceAudio }) {
  const audio = useRef<HTMLAudioElement>(null);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => () => { audio.current?.pause(); }, []);

  async function toggle() {
    const player = audio.current;
    if (!player) return;
    if (!player.paused) { player.pause(); return; }
    try { await player.play(); setError(''); }
    catch { setError('This reference cannot be previewed in the app.'); }
  }

  function stop() {
    const player = audio.current;
    if (!player) return;
    player.pause();
    player.currentTime = 0;
    setTime(0);
    setPlaying(false);
  }

  return <div className="reference-player" aria-label={`Preview ${reference.name}`}>
    <audio ref={audio} src={reference.url} preload="metadata" onLoadedMetadata={event => setDuration(Number.isFinite(event.currentTarget.duration) ? event.currentTarget.duration : 0)} onTimeUpdate={event => setTime(event.currentTarget.currentTime)} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={stop} onError={() => setError('This reference cannot be previewed in the app.')}/>
    <button type="button" className="icon-button" onClick={() => void toggle()} aria-label={playing ? 'Pause reference' : 'Play reference'} data-tip={playing ? 'Pause reference' : 'Play reference'}>{playing ? <Pause size={13}/> : <Play size={13}/>}</button>
    <button type="button" className="icon-button" onClick={stop} aria-label="Stop reference" data-tip="Stop reference"><Square size={11}/></button>
    <input type="range" min={0} max={duration || 1} step="0.01" value={Math.min(time, duration || 1)} disabled={!duration} aria-label="Reference playhead" onChange={event => { if (audio.current) audio.current.currentTime = Number(event.target.value); setTime(Number(event.target.value)); }}/>
    <output>{clock(time)} / {clock(duration)}</output>
    {error && <small role="status">{error}</small>}
  </div>;
}
