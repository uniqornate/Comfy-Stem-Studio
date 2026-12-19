import { useEffect, useRef, useState } from 'react';
import { AudioLines, Download, X } from 'lucide-react';
import type { Profile, RepairOptions, RepairState, Stem } from './types';
import './dialogue-repair.css';

const modes = {
  restore: ['Restore', 'Resemble Enhance', 'Rebuild muffled speech from the recording. No transcript needed.'],
  preserve: ['Preserve', 'NVIDIA RE-USE', 'Blend cleaned speech with the original voice. Runs on CPU and can be slow.'],
  regenerate: ['Regenerate', 'MiniMax H3 · experimental', 'Revoice one line against the picture. Check words, voice and sync by ear.'],
} as const;
export type RepairRegion = { stem?: Stem; start: number; end: number; selected: boolean };
type Props = { profile: Profile; region: RepairRegion; hasVideo: boolean; duration: number; busy: boolean;
  close: () => void; run: (options: RepairOptions) => void };

export function DialogueRepair({ profile, region, duration, hasVideo, busy, close, run }: Props) {
  const [mode, setMode] = useState<RepairOptions['mode']>('restore');
  const [isolate, setIsolate] = useState(!region.stem || !/dialogue|speech|vocals?|voice/i.test(region.stem.label));
  const [start, setStart] = useState(+region.start.toFixed(3)), [end, setEnd] = useState(+region.end.toFixed(3));
  const [autoRegions, setAuto] = useState(!region.selected);
  const [strength, setStrength] = useState(100);
  const [keepVoice, setVoice] = useState(true), [keepTiming, setTiming] = useState(true);
  const [words, setWords] = useState('');
  const [state, setState] = useState<RepairState | null>(null);
  const [error, setError] = useState('');
  const request = useRef(0);
  const active = !!state?.active;
  const h3 = mode === 'regenerate';
  const problem = !Number.isFinite(start + end) || start < 0 || end > duration + .001 || end - start < .25
    ? 'Select at least 0.25 s within the track.'
    : region.stem?.start != null && (start < region.stem.start - .001 || end > region.stem.end! + .001)
    ? 'Stay inside this audio section.' : h3 && !hasVideo ? 'H3 requires a video.'
    : h3 && end - start > 15 ? 'Choose one line up to 15 s.' : h3 && !words.trim() ? 'Enter the spoken words.' : '';
  async function check(action: 'status' | 'download' | 'cancel') {
    const id = ++request.current;
    try {
      setError('');
      if (action === 'download') setState(current => current && { ...current, active: true, message: 'Starting download…' });
      const next = await window.desktop!.repairModels(profile, { action, mode, isolate });
      if (id !== request.current) return;
      if (next.error) throw Error(next.error);
      setState(next);
    } catch (cause) {
      if (id === request.current) { setState(null); setError(cause instanceof Error ? cause.message : String(cause)); }
    }
  }
  useEffect(() => {
    setState(null); void check('status');
    return () => { request.current++; };
  }, [mode, isolate, profile.comfyUrl]);
  useEffect(() => {
    if (!state?.active) return;
    const timer = setTimeout(() => void check('status'), 900);
    return () => clearTimeout(timer);
  }, [state]);
  useEffect(() => {
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') close(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [close]);
  const size = state && state.bytes >= 1e9 ? `${(state.bytes / 1e9).toFixed(1)} GB` : `${Math.ceil((state?.bytes || 0) / 1e6)} MB`;
  return <div className="modal-backdrop" onClick={event => { if (event.target === event.currentTarget) close(); }}>
    <section className="connection-modal mini-modal repair-modal" role="dialog" aria-modal="true" aria-label="Dialogue Repair">
      <header><span className="mini-title"><AudioLines size={15}/><strong>Dialogue Repair</strong></span>
        <button className="icon-button" onClick={close} aria-label="Close"><X size={15}/></button></header>
      <div className="mini-body">
        <div className="brush-models" role="group" aria-label="Repair method">
          {(Object.keys(modes) as RepairOptions['mode'][]).map(key => <button key={key} aria-pressed={mode === key}
            disabled={active || (key === 'regenerate' && !hasVideo)} title={key === 'regenerate' && !hasVideo ? 'Requires video' : modes[key][2]}
            onClick={() => { if (mode !== key) { setState(null); setMode(key); } }}><strong>{modes[key][0]}</strong><small>{modes[key][1]}</small></button>)}
        </div>
        <p>{modes[mode][2]} {h3 && 'Best with 5 to 15 seconds of one speaker.'}</p>
        <div className="repair-range"><strong title={region.stem?.label}>{region.stem?.label || 'Original soundtrack'}</strong>
          <label>In (s)<input type="number" step="0.01" min={0} max={duration} value={Number.isFinite(start) ? start : ''} onChange={e => setStart(e.currentTarget.valueAsNumber)}/></label>
          <label>Out (s)<input type="number" step="0.01" min={0} max={duration} value={Number.isFinite(end) ? end : ''} onChange={e => setEnd(e.currentTarget.valueAsNumber)}/></label>
        </div>
        <label className="repair-strength">Repair strength<input type="range" min={1} max={100} value={strength} onChange={e => setStrength(+e.target.value)}/><output>{strength}%</output></label>
        <label><input type="checkbox" disabled={active} checked={isolate} onChange={e => { setState(null); setIsolate(e.target.checked); }}/>Isolate dialogue first · BandIt v2</label>
        {!h3 && <label><input type="checkbox" checked={autoRegions} onChange={e => setAuto(e.target.checked)}/>Detect voice activity (includes laughter)</label>}
        {h3 && <><textarea aria-label="Transcript" maxLength={1000} placeholder="Exact words spoken in this range" value={words} onChange={e => setWords(e.target.value)}/>
          <div className="repair-flags"><label><input type="checkbox" checked={keepVoice} onChange={e => setVoice(e.target.checked)}/>Preserve voice</label>
            <label><input type="checkbox" checked={keepTiming} onChange={e => setTiming(e.target.checked)}/>Preserve timing</label></div></>}
        <div className="repair-status" role="status">
          {error ? <><span>{error}</span><button className="secondary-button" onClick={() => void check('status')}>Retry</button></> :
            active ? <><span>{state?.message}<progress max={1} value={state?.progress}/></span><button className="secondary-button" onClick={() => void check('cancel')}>Pause</button></> :
            !state ? 'Checking local files…' : state.ready ? 'Ready · Use A/B on the new channel to compare.' :
            <><span>{state.message && state.message !== 'Ready' ? state.message : 'Download missing files only. No changes to your Python installation.'}</span>
              <button className="secondary-button" disabled={h3 && !hasVideo} onClick={() => void check('download')}><Download size={13}/> Download {size}</button></>}
        </div>
      </div>
      <footer><span className="subtle">{problem || 'New channel · muted until selected'}</span>
        <button className="primary-button" disabled={!state?.ready || active || busy || !!problem} onClick={() => run({ mode, start, end, strength: strength / 100, isolate, autoRegions: !h3 && autoRegions, words, keepVoice, keepTiming })}>Repair dialogue</button></footer>
    </section>
  </div>;
}
