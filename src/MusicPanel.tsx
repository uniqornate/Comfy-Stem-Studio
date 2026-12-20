import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { BrushState, Engine, MusicModel, Profile } from './types';

type DeFormer = Exclude<MusicModel, 'music6'>;
const variants = [
  { id: 'deformer_m', name: 'DeFormer-M', size: '610 MB', note: 'Recommended' },
  { id: 'deformer_s', name: 'DeFormer-S', size: '184 MB', note: 'Smaller model' },
] as const;

export function MusicPanel({ engine, profile, refreshEngine, model, select }: {
  engine: Engine | null; profile: Profile; refreshEngine: () => Promise<void>;
  model: MusicModel; select: (model: DeFormer) => void;
}) {
  const [starting, setStarting] = useState(false);
  const [state, setState] = useState<BrushState | null>(null), [consent, setConsent] = useState(false), [error, setError] = useState('');
  const variant = variants.find(item => item.id === model);
  const active = state?.phase === 'preparing' || state?.phase === 'downloading';
  const supported = variant ? !!engine?.deformerModels : !!engine?.music;
  const ready = variant ? engine?.deformerModels?.includes(model) : engine?.musicModel;

  useEffect(() => {
    if (!supported || !window.desktop || starting) return;
    let cancelled = false;
    const check = async () => {
      try {
        const next = await window.desktop!.musicStatus(profile, model);
        if (cancelled) return;
        setState(next);
        if (next.ready && !ready) await refreshEngine();
      } catch (cause) { if (!cancelled) setError(String(cause)); }
    };
    const timer = active ? setInterval(check, 1000) : undefined;
    if (!active) void check();
    return () => { cancelled = true; clearInterval(timer); };
  }, [active, starting, model, supported, profile.comfyUrl, profile.installation]);

  async function download() {
    try {
      setError(''); setStarting(true);
      setState(await window.desktop!.prepareMusic(profile, model));
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)); }
    finally { setStarting(false); }
  }
  return <>
    {variant ? <>
      <div className="deformer-options" role="group" aria-label="DeFormer checkpoint">
        {variants.map(item => <button key={item.id} type="button" aria-pressed={model === item.id} disabled={starting || active}
          onClick={() => select(item.id)}><strong>{item.name}</strong>
          <small>{engine?.deformerModels?.includes(item.id) ? 'Installed' : item.size} · {item.note}</small>
        </button>)}
      </div>
      <p className="helper">12 stereo tracks for drums, bass, vocals, piano, acoustic guitar, electric guitar, wind, pitched percussion, keys, sitar, SFX and strings.</p>
      <p className="helper">Meta · <a href="https://huggingface.co/facebook/DeFormer" target="_blank" rel="noreferrer">CC BY-NC 4.0</a> · Non-commercial use only</p>
    </> : <p className="helper">Six stereo tracks for vocals, drums, bass, guitar, piano and other. Best for music mixes.</p>}
    {!supported && <p className="helper">Update the Stem Studio integration or installed Node Pack and restart ComfyUI first.</p>}
    {supported && !ready && <details className="sam-preparation" open><summary>Download {variant?.name ?? 'HTDemucs'}</summary>
      <p>{variant ? variant.size + ' from Hugging Face' : 'HTDemucs 6-source (52 MiB) from Meta, MIT license'}. Saved in ComfyUI/models/audio_separation/{variant ? 'deformer' : 'htdemucs-6s'} and verified with SHA-256.</p>
      <label className="sam-consent"><input type="checkbox" checked={consent} disabled={starting || active} onChange={event => setConsent(event.target.checked)}/> {variant ? 'I accept the non-commercial license and approve this download.' : 'I approve the download from dl.fbaipublicfiles.com.'}</label>
      <button className="secondary-button" disabled={!consent || starting || active} onClick={() => void download()}>Download</button>
      {active && <button className="quiet-button" onClick={() => void window.desktop?.cancelMusic(model)}>Cancel</button>}
      {state?.ready && <button className="secondary-button" onClick={() => void refreshEngine()}>Check again</button>}
    </details>}
    {ready && !variant && <p className="helper">Model installed.</p>}
    {state?.message && !ready && state.phase !== 'idle' && <div className="sam-progress" role="status">{active && <LoaderCircle className="spin" size={13}/>} {state.message}{active && state.percent >= 0 && <progress max="100" value={state.percent}/>}{state.detail && <small>{state.detail}</small>}</div>}
    {error && <p className="error-banner" role="alert">{error}</p>}
  </>;
}
