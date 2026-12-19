import { memo, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Activity, VolumeX, Ghost, Folder, FolderPlus, ArrowDownToLine, Monitor, Layers, Mic, Paintbrush, Trash2, Undo2, Redo2, ZoomIn, ZoomOut, Maximize2, Minimize2, Repeat2, LockKeyhole, X, ChevronDown, ChevronRight, Crosshair, ScanSearch, Film, Scissors } from 'lucide-react';
import { fitEdit as channelEdit, splitEdit, trimEdit, moveEdit, placedStart, gainEdit, gainAt, placeCopy, clipAt, removeClip, type ChannelEdit } from './clip-edits.mjs';
import { pointerTime } from './timeline-geometry.mjs';
import { compareRepair } from './dialogue-repair.mjs';
import { initialMix } from './detail-groups.mjs';
import { GROUP_COLORS, arrangeRows, createGroup, leaveGroups, pruneGroups, recolorGroup, renameGroup, ungroup } from './channel-groups.mjs';
import { WaveformKnob } from './WaveformKnob';
import { LevelKnob } from './LevelKnob';
import type { ChannelGroup, Stem, TimelineView } from './types';
import { MediaTransport, type TransportState } from './media-transport.mjs';
import { usePosition } from './usePlayback';
import { clampRow, knobFromRow, ROW_DEFAULT, rowFromKnob } from './row-height.mjs';
import { channelFamily } from './channels.mjs';
import { pickChannelSelection } from './channel-selection.mjs';
import { MixExportModal } from './MixExportModal';
import { pageZoom } from './page-zoom.mjs';
import type { MixExportOptions } from './types';
import { toggleMute, toggleSolo, normalizeSolo } from './solo.mjs';
import { clearChannelSolos, clearGroupSolos, resolveMix, toggleGroupSolo } from './group-mix.mjs';
import { MasterFader } from './MasterFader';

type Mix = { mute: boolean; solo: boolean; level: number; pan?: number; restoreMute?: boolean };
type Take = { id: string; label: string };
// `buffer` is null for a channel that is not audible and would not fit in the preview memory budget; it is decoded again when needed.
type Track = { stem: Stem; buffer: AudioBuffer | null; duration: number; channels: number; rate: number; peaks: number[]; path: string; peak: number };
type Props = { backdrop?: { on: boolean; toggle: () => void; opacity: number; preview: (value: number) => void; change: (value: number) => void } | null; pending?: { message: string; progress: number | null; eta: number | null } | null; renameChannel: (id: string, label: string) => void; deleteChannels: (ids: string[]) => void; detachDetails: (id: string) => void; historyState: { undo: boolean; redo: boolean }; recordHistory: (view: TimelineView) => void; travelHistory: (direction: 'undo' | 'redo', view: TimelineView) => { runId: string; view?: TimelineView } | null; brushAvailable: boolean; onBrush: (region: { start: number; end: number }) => void; closeTake: (id: string, others?: boolean) => void; freshIds?: ReadonlySet<string>; externalPreview?: boolean; bringPreviewBack?: () => void; useAsReference: (stem: Stem) => void; exportMixFile: (options: MixExportOptions) => Promise<string | null>; sourceName: string; takes: Take[]; selectedTake: string; selectTake: (id: string) => void; canExportVideo: boolean; initialView?: TimelineView; onViewChange: (view: TimelineView) => void; stems: Stem[]; save: (id?: string) => void; exporting: boolean; independent?: boolean; transport: MediaTransport; playback: TransportState; exportVideo: (mix: Record<string, Mix>) => void; expanded: boolean; toggleExpanded: () => void; resize: (delta: number) => void; resetSize: () => void; workspaceHeight: number; resizeBounds: { min: number; max: number }; onRepair: (stem: Stem, start: number, end: number, selected: boolean) => void; details: (stem: Stem, start: number, end: number, picker: boolean) => void; detailBusy: boolean; detailAvailable: boolean };
const clock = (seconds: number) => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, '0')}`;
function peaks(buffer: AudioBuffer) {
  const count = Math.min(2200, buffer.length), result = new Array(count).fill(0);
  for (let ch = 0; ch < buffer.numberOfChannels; ch++) {
    const pcm = buffer.getChannelData(ch);
    for (let i = 0; i < pcm.length; i++) { const index = Math.min(count - 1, Math.floor(i * count / pcm.length)); result[index] = Math.max(result[index], Math.abs(pcm[i])); }
  }
  return result;
}
const PREVIEW_BUDGET = ((typeof navigator !== 'undefined' && (navigator as Navigator & { deviceMemory?: number }).deviceMemory || 8) >= 8 ? 1536 : 768) * 1024 * 1024;
const audibleIn = (mix: Record<string, Mix>, id: string) => { const value = mix[id]; return !!value && !value.mute && (!Object.values(mix).some(item => item.solo) || value.solo); };
async function decodeStem(ctx: AudioContext, stem: Stem, signal?: AbortSignal) {
  const response = await fetch(stem.url, { signal });
  if (!response.ok) throw Error(`Could not load ${stem.label} waveform.`);
  return ctx.decodeAudioData(await response.arrayBuffer());
}
type Gain = { start: number; end: number; db: number };
const NO_GAINS: Gain[] = [];
const MAX_GHOST_SHADE = .25875;
// While a range is dragged its overlay follows these CSS variables, so the lanes are not re-rendered on every move.
const dragStyle = { left: 'var(--sel-left, 0%)', width: 'var(--sel-width, 0%)' };
// Draws a clip's waveform. Regions with a gain change are drawn at their new size, on top of the global height knob,
// so the picture always shows what the volume line is doing.
const ClipWave = memo(function ClipWave({ label, data, peak, path, duration, clip, gains, shaded }: { label: string; data: number[]; peak: number; path: string; duration: number; clip: { start: number; end: number; offset?: number }; gains: Gain[]; shaded: boolean }) {
  const shadeId = useId().replace(/:/g, '');
  const shift = clip.offset || 0;
  const total = Math.max(duration, .001), first = Math.floor(clip.start / total * data.length), last = Math.min(data.length, Math.ceil(clip.end / total * data.length));
  const active = gains.filter(region => region.db !== 0 && region.end > clip.start + shift && region.start < clip.end + shift);
  const d = useMemo(() => {
    if (!active.length) return path;
    const parts: string[] = [];
    // The whole source is drawn, not only the clip's window, so trimming a clip back out finds the picture already there.
    for (let i = 0; i < data.length; i++) {
      const time = (i + .5) / data.length * total + shift, region = active.find(item => time >= item.start && time < item.end);
      const level = Math.min(16, data[i] / peak * (region ? 10 ** (region.db / 20) : 1));
      parts.push(`M${i},${40 - level * 40}v${level * 80}`);
    }
    return parts.join(' ');
  }, [active.map(region => `${region.start}:${region.end}:${region.db}`).join('|'), path, data, peak, first, last, total, shift]);
  const view = `${clip.start / total * data.length} 0 ${(clip.end - clip.start) / total * data.length} 80`;
  const shade = useMemo(() => {
    if (!shaded || !data.length) return '';
    const count = Math.min(1100, data.length), top: string[] = [], bottom: string[] = [];
    for (let i = 0; i < count; i++) {
      const from = Math.floor(i * data.length / count), to = Math.max(from + 1, Math.ceil((i + 1) * data.length / count));
      let amplitude = 0;
      for (let j = from; j < to; j++) amplitude = Math.max(amplitude, data[j] || 0);
      const time = (from + to) / 2 / data.length * total + shift;
      const region = active.find(item => time >= item.start && time < item.end);
      const gain = region ? 10 ** (region.db / 20) : 1;
      const height = amplitude > 0 ? Math.min(39.5, amplitude / peak * gain * 40 + 2) : 0;
      const x = (i + .5) * data.length / count;
      top.push(`${x.toFixed(2)},${(40 - height).toFixed(2)}`);
      bottom.push(`${x.toFixed(2)},${(40 + height).toFixed(2)}`);
    }
    return `M${top.join(' L')} L${bottom.reverse().join(' L')} Z`;
  }, [shaded, data, peak, total, shift, active.map(region => `${region.start}:${region.end}:${region.db}`).join('|')]);
  const left = clip.start / total * data.length, width = (clip.end - clip.start) / total * data.length;
  return <svg viewBox={view} data-view={view} preserveAspectRatio="none" aria-label={`${label} audio waveform`}>{shaded && <><defs><radialGradient id={shadeId} gradientUnits="userSpaceOnUse" cx={left + width / 2} cy="40" r={Math.max(.001, width / 2)} gradientTransform={`translate(0 40) scale(1 ${80 / Math.max(.001, width)}) translate(0 -40)`}><stop offset="55%" stopColor="#13101a" style={{ stopOpacity: 'var(--ghost-shade, 0)' }}/><stop offset="100%" stopColor="#13101a" stopOpacity="0"/></radialGradient></defs><path className="waveform-shade" d={shade} fill={`url(#${shadeId})`}/></>}<path d={d} fill="none" stroke="currentColor" strokeWidth="1"/></svg>;
});
function TimelineScrub({ transport, duration }: { transport: MediaTransport; duration: number }) {
  const position = usePosition(transport);
  return <input className="timeline-scrub" type="range" min="0" max={duration || 1} step="0.01" value={position} onChange={event => transport.scrub(Number(event.target.value))} aria-label="Timeline playhead"/>;
}
export function StemTimeline({ backdrop, pending, renameChannel, deleteChannels, detachDetails, historyState, recordHistory, travelHistory, brushAvailable, onBrush, closeTake, freshIds, externalPreview, bringPreviewBack, useAsReference, exportMixFile, sourceName, takes, selectedTake, selectTake, canExportVideo, initialView, onViewChange, stems, save, exporting, independent = false, transport, playback, exportVideo, expanded, toggleExpanded, resize, resetSize, workspaceHeight, resizeBounds, onRepair, details, detailBusy, detailAvailable }: Props) {
  const [tracks, setTracks] = useState<Track[]>([]), [mix, setMix] = useState<Record<string, Mix>>(() => normalizeSolo(initialView?.mix || {}));
  const mixRef = useRef(mix); mixRef.current = mix;
  const cache = useRef(new Map<string, Track>()), ctxRef = useRef<AudioContext | null>(null);
  const [edits, setEdits] = useState<Record<string, ChannelEdit>>(initialView?.edits || {});
  const editsRef = useRef(edits); editsRef.current = edits;
  const remember = () => recordHistory(viewRef.current);
  const travel = (direction: 'undo' | 'redo') => {
    const result = travelHistory(direction, viewRef.current);
    if (!result || result.runId !== selectedTake || !result.view) return;
    const view = result.view;
    viewRef.current = view;
    setMix(normalizeSolo(view.mix)); setGroupMix(view.groupMix || {}); setMasterLevel(view.masterLevel ?? 1); setEdits(view.edits || {}); setGroups(view.groups || []);
    setChannelColors(view.channelColors || {}); setCollapsed(new Set(view.collapsed || []));
    setRowHeight(clampRow(view.rowHeight ?? ROW_DEFAULT)); setRowHeights(view.rowHeights || {});
    setZoom(view.zoom); setWaveHeight(view.waveHeight);
  };
  const travelRef = useRef(travel); travelRef.current = travel;
  const [mixOpen, setMixOpen] = useState(false);
  const [brushMode, setBrushMode] = useState(false);
  const brushRef = useRef({ brushMode, onBrush, available: brushAvailable }); brushRef.current = { brushMode, onBrush, available: brushAvailable };
  useEffect(() => { if (!brushAvailable) setBrushMode(false); }, [brushAvailable]);
  useEffect(() => {
    if (!brushMode) return;
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape' && !document.querySelector('.modal-backdrop')) setBrushMode(false); };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [brushMode]);
  // In brush mode, holding Alt shows the channel that one click would create (a skeleton row) and the click brushes the whole timeline.
  const [brushAll, setBrushAll] = useState(false);
  useEffect(() => {
    if (!brushMode) { setBrushAll(false); return; }
    const mark = (event: KeyboardEvent) => setBrushAll(event.altKey), clear = () => setBrushAll(false);
    window.addEventListener('keydown', mark); window.addEventListener('keyup', mark); window.addEventListener('blur', clear);
    return () => { clear(); window.removeEventListener('keydown', mark); window.removeEventListener('keyup', mark); window.removeEventListener('blur', clear); };
  }, [brushMode]);
  // Holding Shift over the timeline swaps the pointer for an animated range marker (it follows the pointer, as a cursor image cannot animate).
  const [shiftHeld, setShiftHeld] = useState(false);
  const rangeCursor = useRef<HTMLDivElement>(null), lastPointer = useRef<{ x: number; y: number } | null>(null);
  useEffect(() => { const remember = (event: PointerEvent) => { lastPointer.current = { x: event.clientX, y: event.clientY }; }; window.addEventListener('pointermove', remember, { passive: true }); return () => window.removeEventListener('pointermove', remember); }, []);
  useEffect(() => {
    const mark = (event: KeyboardEvent) => setShiftHeld(event.shiftKey), clear = () => setShiftHeld(false);
    window.addEventListener('keydown', mark); window.addEventListener('keyup', mark); window.addEventListener('blur', clear);
    return () => { window.removeEventListener('keydown', mark); window.removeEventListener('keyup', mark); window.removeEventListener('blur', clear); };
  }, []);
  useEffect(() => {
    const element = rangeCursor.current; if (!shiftHeld || !element) return;
    const place = (x: number, y: number, target: Element | null) => {
      const over = target?.closest?.('.waveform-lane,.track-ruler'); element.classList.toggle('is-on', !!over);
      if (over) { const zoom = pageZoom(); element.style.transform = `translate(${x / zoom}px, ${y / zoom}px)`; }
    };
    // Pressing Shift shows the marker where the pointer already is, without waiting for it to move.
    const last = lastPointer.current; if (last) place(last.x, last.y, document.elementFromPoint(last.x, last.y));
    const move = (event: PointerEvent) => place(event.clientX, event.clientY, event.target as Element | null);
    window.addEventListener('pointermove', move); return () => { window.removeEventListener('pointermove', move); element.classList.remove('is-on'); };
  }, [shiftHeld]);
  const [takeMenu, setTakeMenu] = useState<{ id: string; x: number; y: number } | null>(null);
  useEffect(() => {
    if (!takeMenu) return;
    const dismiss = (event: PointerEvent) => { if (!(event.target as Element)?.closest('.take-menu')) setTakeMenu(null); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setTakeMenu(null); };
    window.addEventListener('pointerdown', dismiss); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', key); };
  }, [takeMenu]);
  const tabs = useRef<HTMLDivElement>(null);
  const tabPan = useRef<{ x: number; left: number } | null>(null);
  const [tabFade, setTabFade] = useState({ left: false, right: false });
  const measureTabs = () => { const el = tabs.current; if (el) setTabFade({ left: el.scrollLeft > 2, right: el.scrollLeft + el.clientWidth < el.scrollWidth - 2 }); };
  useEffect(() => {
    const el = tabs.current; if (!el) return;
    const observer = new ResizeObserver(measureTabs); observer.observe(el); measureTabs();
    const wheel = (event: WheelEvent) => { if (!event.ctrlKey) return; event.preventDefault(); el.scrollLeft += event.deltaY || event.deltaX; };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => { observer.disconnect(); el.removeEventListener('wheel', wheel); };
  }, []);
  useEffect(() => { measureTabs(); tabs.current?.querySelector('.is-selected')?.scrollIntoView({ inline: 'nearest', block: 'nearest' }); }, [takes.length, selectedTake]);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set(initialView?.collapsed || []));
  const [groups, setGroups] = useState<ChannelGroup[]>(initialView?.groups || []);
  const groupsRef = useRef(groups); groupsRef.current = groups;
  const [groupMix, setGroupMix] = useState<Record<string, Mix>>(initialView?.groupMix || {});
  const groupMixRef = useRef(groupMix); groupMixRef.current = groupMix;
  const [masterLevel, setMasterLevel] = useState(initialView?.masterLevel ?? 1);
  const masterRef = useRef(masterLevel); masterRef.current = masterLevel;
  const resolvedMix = useMemo(() => resolveMix(mix, stems, groups, groupMix, masterLevel), [mix, stems, groups, groupMix, masterLevel]);
  // Naming dialog for a new group (ids) or a rename (id), and the right-click menu of a group row.
  const [groupAsk, setGroupAsk] = useState<{ ids?: string[]; id?: string; stem?: string; name: string; color: string | null } | null>(null);
  const [channelColors, setChannelColors] = useState<Record<string, string>>(initialView?.channelColors || {});
  const [groupMenu, setGroupMenu] = useState<{ group: ChannelGroup; x: number; y: number } | null>(null);
  const [menu, setMenu] = useState<{ stem: Stem; at: number; x: number; y: number } | null>(null);
  const [waveHeight, setWaveHeight] = useState(Math.max(.1, Math.min(1, initialView?.waveHeight ?? .7))), [zoom, setZoom] = useState(Math.max(1, Math.min(8, initialView?.zoom || 1)));
  const [rowHeight, setRowHeight] = useState(clampRow(initialView?.rowHeight ?? ROW_DEFAULT)), [rowHeights, setRowHeights] = useState<Record<string, number>>(() => Object.fromEntries(Object.entries(initialView?.rowHeights || {}).map(([id, px]) => [id, clampRow(px)])));
  const [picked, setPicked] = useState<Set<string>>(new Set()), pickAnchor = useRef('');
  const [pickedClip, setPickedClip] = useState<{ stem: string; id: string } | null>(null);
  function deleteClip(stemId: string, id: string) { remember(); setEdits(previous => ({ ...previous, [stemId]: removeClip(previous[stemId], id, duration) })); setPickedClip(null); }
  const [deleteAsk, setDeleteAsk] = useState<{ x: number; y: number; ids: string[] } | null>(null);
  const [dragRange, setDragRange] = useState(false);
  // The channel a range was drawn on (null when it was drawn on the ruler, which marks every channel).
  const [selectionStem, setSelectionStem] = useState<string | null>(null);
  const dragEnds = useRef({ anchor: 0, at: 0 });
  const rowGrip = useRef<{ y: number; height: number; id: string; track: HTMLElement } | null>(null);
  const [error, setError] = useState(''), [loading, setLoading] = useState(false), [panning, setPanning] = useState(false);
  const { duration, playing, selection, loopLocked } = playback;
  const [horizon, setHorizon] = useState(0);
  useEffect(() => transport.subscribe(state => { const band = Math.floor(state.position / 15); setHorizon(previous => previous === band ? previous : band); }), [transport]);
  // The skeleton row is where the brush paints; when the channel list reaches the bottom it is scrolled into view.
  const ghostLane = useRef<HTMLDivElement>(null);
  useEffect(() => { if (brushMode) ghostLane.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); }, [brushMode, brushAll, duration]);
  const section = useRef<HTMLElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const zoomAnchor = useRef<{ fraction: number; x: number } | null>(null);
  useLayoutEffect(() => {
    const viewport = scroll.current, anchor = zoomAnchor.current;
    if (!viewport || !anchor) return;
    zoomAnchor.current = null;
    const gutter = viewport.querySelector<HTMLElement>('.track-ruler-label')?.offsetWidth || 0;
    viewport.scrollLeft = Math.max(0, Math.min(viewport.scrollWidth - viewport.clientWidth, anchor.fraction * (viewport.scrollWidth - gutter) - (anchor.x - gutter)));
  }, [zoom]);
  function zoomWheel(event: WheelEvent) {
    if (!event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    event.stopPropagation();
    const viewport = scroll.current; if (!viewport) return;
    const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.clientHeight : 1);
    const next = Math.max(1, Math.min(8, zoom * Math.exp(-delta * .0018)));
    if (Math.abs(next - zoom) < .0001) return;
    const gutter = viewport.querySelector<HTMLElement>('.track-ruler-label')?.offsetWidth || 0;
    const x = Math.max(gutter, Math.min(viewport.clientWidth, (event.clientX - viewport.getBoundingClientRect().left) / pageZoom()));
    zoomAnchor.current = { fraction: Math.max(0, Math.min(1, (viewport.scrollLeft + x - gutter) / Math.max(1, viewport.scrollWidth - gutter))), x };
    setZoom(next);
  }
  const zoomWheelRef = useRef(zoomWheel); zoomWheelRef.current = zoomWheel;
  useEffect(() => {
    const viewport = scroll.current; if (!viewport) return;
    const wheel = (event: WheelEvent) => zoomWheelRef.current(event);
    viewport.addEventListener('wheel', wheel, { passive: false });
    return () => viewport.removeEventListener('wheel', wheel);
  }, []);
  const viewRef = useRef<TimelineView>({ mix, groupMix, masterLevel, collapsed: [...collapsed], zoom, waveHeight, rowHeight, rowHeights, scrollLeft: initialView?.scrollLeft || 0, scrollTop: initialView?.scrollTop || 0 });
  viewRef.current = { ...viewRef.current, mix, groupMix, masterLevel, edits, groups, channelColors, collapsed: [...collapsed], zoom, waveHeight, rowHeight, rowHeights };
  useEffect(() => { onViewChange(viewRef.current); }, [mix, groupMix, masterLevel, edits, groups, channelColors, collapsed, zoom, waveHeight, rowHeight, rowHeights, onViewChange]);
  useEffect(() => { setPicked(previous => { const keep = new Set([...previous].filter(id => stems.some(stem => stem.id === id))); return keep.size === previous.size ? previous : keep; }); }, [stems.map(stem => stem.id).join(',')]);
  useEffect(() => { setGroups(previous => pruneGroups(previous, stems)); }, [stems.map(stem => stem.id).join(',')]);
  useEffect(() => { setChannelColors(previous => { const keep = Object.fromEntries(Object.entries(previous).filter(([id]) => stems.some(stem => stem.id === id))); return Object.keys(keep).length === Object.keys(previous).length ? previous : keep; }); }, [stems.map(stem => stem.id).join(',')]);
  const deleteFamily = (ids: string[]) => [...new Set(ids.flatMap(id => channelFamily(stems, id)))];
  const askDelete = (ids: string[], x: number, y: number) => { if (ids.length) setDeleteAsk({ x: Math.max(4, Math.min(x, window.innerWidth - 240)), y: Math.max(4, Math.min(y, window.innerHeight - 170)), ids }); };
  const pickedRef = useRef({ picked, ask: false, askDelete, clip: pickedClip, deleteClip }); pickedRef.current = { picked, ask: !!deleteAsk, askDelete, clip: pickedClip, deleteClip };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      const state = pickedRef.current;
      if ((!state.picked.size && !state.clip) || event.ctrlKey || event.altKey || document.querySelector('.modal-backdrop') || (event.target as HTMLElement)?.matches('input:not([type=range]),textarea,select,[contenteditable=true]')) return;
      // A selected clip is deleted first; otherwise the selected channels are.
      if (event.key === 'Delete' && !event.repeat && !state.ask) {
        event.preventDefault();
        if (state.clip) { state.deleteClip(state.clip.stem, state.clip.id); return; }
        const box = section.current?.getBoundingClientRect(); state.askDelete([...state.picked], (box?.left || 0) + 260, (box?.top || 0) + 120);
      }
      else if (event.key === 'Escape' && !state.ask) { setPicked(new Set()); setPickedClip(null); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);
  useEffect(() => {
    if (!deleteAsk) return;
    const dismiss = (event: PointerEvent) => { if (!(event.target as Element)?.closest('.delete-confirm')) setDeleteAsk(null); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setDeleteAsk(null); };
    window.addEventListener('pointerdown', dismiss); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', key); };
  }, [deleteAsk]);
  useEffect(() => { setEdits(previous => {
    const keep = Object.fromEntries(Object.entries(previous).filter(([id]) => stems.some(stem => stem.id === id)));
    for (const stem of stems) if (!keep[stem.id] && Number.isFinite(stem.start) && Number.isFinite(stem.end) && duration > 0) {
      const length = Math.min(stem.end! - stem.start!, duration - stem.start!);
      if (length > 0) keep[stem.id] = { clips: [{ id: 'full', start: 0, end: length, offset: stem.start! }], gains: [] };
    }
    return JSON.stringify(keep) === JSON.stringify(previous) ? previous : keep;
  }); }, [stems.map(stem => stem.id).join(','), duration]);
  // One playhead for the whole timeline, on its own compositor layer. Moving it is a transform on that one element: no style
  // recalculation of the track rows and no repaint of the waveform lanes, however tall the rows are.
  const rail = useRef<HTMLElement>(null);
  useEffect(() => transport.subscribe(state => { const line = rail.current; if (line) line.style.transform = `translate3d(${state.duration ? Math.min(100, state.position / state.duration * 100) : 0}%,0,0)`; }), [transport]);
  // Level meters are optional (a toolbar toggle) and light: about 20 reads per second, only for rows in view, one
  // transform per bar. The transport creates analysers only while metering is on.
  const [metering, setMetering] = useState(() => { try { return localStorage.getItem('channelMeters') !== 'off'; } catch { return true; } });
  useEffect(() => { transport.setMetering(metering); try { localStorage.setItem('channelMeters', metering ? 'on' : 'off'); } catch {} }, [metering, transport]);
  useEffect(() => {
    const root = section.current; if (!root) return;
    const items = [...root.querySelectorAll<HTMLElement>('.channel-meter')].map(el => ({ el, id: el.dataset.meter!, bar: el.firstElementChild as HTMLElement, text: root.querySelector<HTMLElement>(`[data-db="${CSS.escape(el.dataset.meter!)}"]`), shown: 0, label: '\u0000', visible: true, hot: false }));
    const draw = (item: (typeof items)[number], fraction: number) => {
      item.bar.style.transform = `scaleX(${fraction.toFixed(3)})`;
      const hot = fraction > 0.9; if (hot !== item.hot) { item.hot = hot; item.bar.style.background = hot ? '#ff5d5d' : ''; }
      const label = fraction > 0.01 ? String(Math.round(fraction * 60 - 60)) : ''; if (item.text && item.label !== label) { item.text.textContent = label; item.label = label; }
    };
    if (!playing || !metering) { items.forEach(item => draw(item, 0)); return; }
    const observer = new IntersectionObserver(entries => { for (const entry of entries) { const item = items.find(candidate => candidate.el === entry.target); if (item) item.visible = entry.isIntersecting; } }, { root: scroll.current });
    items.forEach(item => observer.observe(item.el));
    let frame = 0, last = 0;
    const tick = (now: number) => {
      frame = requestAnimationFrame(tick);
      if (now - last < 50) return;
      const elapsed = Math.min(0.2, (now - last) / 1000); last = now;
      for (const item of items) {
        if (!item.visible) continue;
        const level = transport.level(item.id), db = level > 0.00001 ? 20 * Math.log10(level) : -120;
        item.shown = Math.max(Math.max(0, Math.min(1, (db + 60) / 60)), item.shown - elapsed * 0.9); draw(item, item.shown);
      }
    };
    frame = requestAnimationFrame(tick);
    return () => { cancelAnimationFrame(frame); observer.disconnect(); };
  }, [playing, metering, tracks, collapsed, transport]);
  useEffect(() => { if (scroll.current && !loading) { scroll.current.scrollLeft = viewRef.current.scrollLeft; scroll.current.scrollTop = viewRef.current.scrollTop; } }, [loading]);
  const editDrag = useRef<{ kind: 'gain' | 'start' | 'end' | 'move' | 'copy'; stem: Stem; id?: string; y: number; db: number; grab: number; initial: ChannelEdit; rect: DOMRect; element?: HTMLElement | null; wave?: { pxPerSecond: number }; latest?: ChannelEdit; copyId?: string } | null>(null);
  const editFrame = useRef<number | null>(null);
  const editPointer = useRef<{ x: number; y: number } | null>(null);
  const [gainDragging, setGainDragging] = useState(false);
  const dragSnapshot = useRef(false);
  const gesture = useRef<{ kind: 'seek' | 'select'; anchor: number } | null>(null);
  const pan = useRef<{ x: number; y: number; left: number; top: number } | null>(null);
  const resizeY = useRef<number | null>(null);
  const rangeStyle = { left: `${duration && selection ? selection.start / duration * 100 : 0}%`, width: `${duration && selection ? (selection.end - selection.start) / duration * 100 : 0}%` };
  const signature = stems.map(stem => stem.id).join(',');
  useEffect(() => {
    if (!menu) return;
    const dismiss = (event: PointerEvent) => { if (!(event.target as Element)?.closest('.timeline-context-menu')) setMenu(null); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setMenu(null); };
    window.addEventListener('pointerdown', dismiss); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', key); };
  }, [menu]);
  useEffect(() => {
    transport.pause(); transport.setAudio(null, [], {}); setError(''); setMenu(null);
    // Rows already on screen stay while new channels are read, so adding a channel never empties the timeline.
    setTracks(previous => previous.filter(track => stems.some(stem => stem.id === track.stem.id)));
    for (const id of cache.current.keys()) if (!stems.some(stem => stem.id === id)) cache.current.delete(id);
    const previousMix = mixRef.current;
    const repairs = stems.filter(s => s.kind === 'repair' && s.parentId);
    const pair = new Set(repairs.flatMap(s => [s.id, s.parentId!]));
    if (repairs.some(s => !previousMix[s.id])) {
      setCollapsed(old => {
        const next = new Set(old);
        for (const s of repairs) if (!previousMix[s.id]) next.delete(s.parentId!);
        return next;
      });
    }
    if (!stems.length) { ctxRef.current = null; setTracks([]); setLoading(false); setMix({}); return; }
    let disposed = false; const controller = new AbortController(), ctx = new AudioContext(); setLoading(true); ctxRef.current = ctx;
    (async () => {
      const decoded: Track[] = []; let memory = 0, cachedPairs = 0;
      const planned = normalizeSolo(initialMix(stems, previousMix, independent));
      const plannedResolved = resolveMix(planned, stems, groupsRef.current, groupMixRef.current, masterRef.current);
      for (const stem of stems) {
        if (stem.missing) continue;
        const cached = cache.current.get(stem.id), position = transport.snapshot().position;
        const nearby = stem.start === undefined || (stem.start <= position + 45 && stem.end! >= position - 5);
        const want = audibleIn(plannedResolved, stem.id) && nearby;
        let track = cached;
        if (!track || (want && !track.buffer)) {
          const buffer = await decodeStem(ctx, stem, controller.signal);
          if (disposed) return;
          const data = peaks(buffer), peak = Math.max(0.000001, ...data);
          const path = data.map((value, i) => `M${i},${40 - Math.min(1, value / peak) * 40}v${Math.min(1, value / peak) * 80}`).join(' ');
          track = { stem, buffer, duration: buffer.duration, channels: buffer.numberOfChannels, rate: buffer.sampleRate, peaks: data, path, peak };
        }
        if (track.buffer) {
          const bytes = track.buffer.length * track.buffer.numberOfChannels * 4;
          if (want && memory + bytes > PREVIEW_BUDGET) throw Error('Preview memory limit reached by the audible channels. Mute some channels or download them instead.');
          if (want) memory += bytes;
          else if (pair.has(stem.id) && cachedPairs + bytes <= 96 * 1024 * 1024) cachedPairs += bytes;
          else track = { ...track, buffer: null };
        }
        cache.current.set(stem.id, track); decoded.push(track);
      }
      // Keep short A/B pairs hot for a seamless switch. Audible tracks always have priority.
      if (memory + cachedPairs > PREVIEW_BUDGET) for (const track of decoded) {
        if (track.buffer && !audibleIn(plannedResolved, track.stem.id)) {
          track.buffer = null; cache.current.set(track.stem.id, track);
        }
      }
      if (!disposed) { setTracks(decoded); setMix(planned); transport.setAudio(ctx, decoded, plannedResolved); }
    })().catch(cause => { if (!disposed) setError(cause.message); }).finally(() => { if (!disposed) setLoading(false); });
    return () => { disposed = true; controller.abort(); transport.pause(); transport.setAudio(null, [], {}); void ctx.close(); };
  }, [signature, independent, transport]);
  // Long recordings keep nearby section buffers only. Peaks stay visible across the entire timeline.
  useEffect(() => {
    if (!stems.some(stem => stem.start !== undefined) || !tracks.length || loading) return;
    const position = transport.snapshot().position;
    const list = tracks.map(track => track.stem.start !== undefined && track.buffer && (track.stem.end! < position - 5 || track.stem.start > position + 75) ? { ...track, buffer: null } : track);
    if (list.some((track, index) => track !== tracks[index])) {
      for (const track of list) cache.current.set(track.stem.id, track);
      setTracks(list); transport.setTracks(list);
    }
  }, [horizon, tracks, loading, stems, transport]);
  // A nearby channel that was left out of memory is decoded when it becomes audible.
  const loadingCold = useRef(false);
  useEffect(() => {
    const ctx = ctxRef.current; if (!stems.length || !ctx || loading || loadingCold.current) return;
    const position = transport.snapshot().position;
    const need = tracks.filter(track => !track.buffer && audibleIn(resolvedMix, track.stem.id) && (track.stem.start === undefined || (track.stem.start <= position + 45 && track.stem.end! >= position - 5)));
    if (!need.length) return;
    let cancelled = false; loadingCold.current = true;
    (async () => {
      const loaded = new Map<string, AudioBuffer>();
      for (const track of need) { const buffer = await decodeStem(ctx, track.stem); if (cancelled) return; loaded.set(track.stem.id, buffer); }
      let list = tracks.map(track => loaded.has(track.stem.id) ? { ...track, buffer: loaded.get(track.stem.id)! } : track);
      const bytes = (track: Track) => track.buffer ? track.buffer.length * track.buffer.numberOfChannels * 4 : 0;
      let total = list.reduce((sum, track) => sum + bytes(track), 0);
      list = list.map(track => { if (total > PREVIEW_BUDGET && track.buffer && !audibleIn(resolvedMix, track.stem.id)) { total -= bytes(track); return { ...track, buffer: null }; } return track; });
      if (total > PREVIEW_BUDGET) throw Error('Preview memory limit reached by the audible channels. Mute some channels or download them instead.');
      for (const track of list) cache.current.set(track.stem.id, track);
      setTracks(list); transport.setTracks(list);
    })().catch(cause => { if (!cancelled) setError(cause.message); }).finally(() => { loadingCold.current = false; });
    return () => { cancelled = true; loadingCold.current = false; };
  }, [resolvedMix, tracks, loading, stems.length, horizon, transport]);
  useEffect(() => { transport.setMix(resolvedMix); transport.setMasterLevel(masterLevel); }, [resolvedMix, masterLevel, transport]);
  useEffect(() => { transport.setEdits(edits); }, [edits, transport]);
  useEffect(() => {
    if (!groupMenu) return;
    const dismiss = (event: PointerEvent) => { if (!(event.target as Element)?.closest('.group-menu')) setGroupMenu(null); };
    const key = (event: KeyboardEvent) => { if (event.key === 'Escape') setGroupMenu(null); };
    window.addEventListener('pointerdown', dismiss); window.addEventListener('keydown', key);
    return () => { window.removeEventListener('pointerdown', dismiss); window.removeEventListener('keydown', key); };
  }, [groupMenu]);
  // Ctrl+G ungroups a selected parent/group member; otherwise it groups the selection.
  const askGroup = useRef((_ids: string[]) => {});
  askGroup.current = ids => { if (ids.length) { setMenu(null); setGroupAsk({ ids, name: `Group ${groupsRef.current.length + 1}`, color: null }); } };
  const toggleGroup = useRef((_ids: string[]) => {});
  toggleGroup.current = ids => {
    if (ids.length === 1) {
      const id = ids[0], group = groupsRef.current.find(item => item.members.includes(id));
      if (group) { remember(); setGroups(previous => ungroup(previous, group.id)); return; }
      if (stems.some(stem => stem.parentId === id)) { remember(); detachDetails(id); return; }
    }
    askGroup.current(ids);
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'g' || document.querySelector('.modal-backdrop') || (event.target as HTMLElement)?.matches('input:not([type=range]),textarea,select,[contenteditable=true]')) return;
      event.preventDefault(); if (event.repeat) return;
      const order = rowsRef.current.flatMap(row => row.stem ? [row.stem.id] : []);
      toggleGroup.current(order.filter(id => pickedRef.current.picked.has(id)));
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);
  // Rename a channel in place: double-click its name or press Ctrl+R over it (or with it selected).
  const startRename = useRef((_id: string) => {});
  startRename.current = id => { const stem = stems.find(item => item.id === id); if (stem) { setMenu(null); setGroupAsk({ stem: id, name: stem.label, color: channelColors[id] ?? null }); } };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || event.key.toLowerCase() !== 'r' || document.querySelector('.modal-backdrop') || (event.target as HTMLElement)?.matches('input,textarea,select,[contenteditable=true]')) return;
      const picks = [...pickedRef.current.picked], target = picks.length === 1 ? picks[0] : hoverStem.current;
      if (!target) return;
      event.preventDefault(); if (!event.repeat) startRename.current(target);
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);
  const hoverStem = useRef(''), clipboard = useRef<{ stemId: string; clip: { id: string; start: number; end: number; offset?: number } } | null>(null);
  const notice = (text: string) => { setError(text); setTimeout(() => setError(previous => previous === text ? '' : previous), 3500); };
  const copyKeys = useRef((_kind: 'copy' | 'paste') => {});
  copyKeys.current = kind => {
    const picks = [...pickedRef.current.picked], target = picks.length === 1 ? picks[0] : hoverStem.current || clipboard.current?.stemId || '', position = transport.snapshot().position, total = transport.snapshot().duration;
    if (!target || !total) return;
    if (kind === 'copy') {
      const clip = clipAt(editsRef.current[target], position, total);
      if (!clip) { notice('Put the playhead over a clip, or hover the channel, then press Ctrl+C.'); return; }
      clipboard.current = { stemId: target, clip }; setError('');
    } else {
      if (!clipboard.current) return;
      const result = placeCopy(editsRef.current[target], clipboard.current.clip, position, total);
      if (!result) { notice('This clip cannot fit on the timeline.'); return; }
      remember(); setEdits(previous => ({ ...previous, [target]: result.edit })); setPickedClip({ stem: target, id: result.id });
    }
  };
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey || document.querySelector('.modal-backdrop') || (event.target as HTMLElement)?.matches('input:not([type=range]),textarea,select,[contenteditable=true]')) return;
      const k = event.key.toLowerCase();
      if (k !== 'c' && k !== 'v') return;
      if (k === 'c' && window.getSelection()?.toString()) return;
      event.preventDefault(); if (!event.repeat) copyKeys.current(k === 'c' ? 'copy' : 'paste');
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, []);
  const splitAtPlayhead = useRef(() => {});
  splitAtPlayhead.current = () => {
    const selected = [...pickedRef.current.picked].filter(id => stems.some(stem => stem.id === id));
    if (!selected.length && pickedClip && stems.some(stem => stem.id === pickedClip.stem)) selected.push(pickedClip.stem);
    const targets = selected.length ? selected : stems.map(stem => stem.id);
    const at = transport.snapshot().position;
    if (!targets.some(id => { const clip = clipAt(editsRef.current[id], at, duration); return clip && at > placedStart(clip) + .02 && at < clip.end + (clip.offset || 0) - .02; })) return;
    remember(); setEdits(previous => {
      const next = { ...previous };
      for (const id of targets) next[id] = splitEdit(previous[id], at, duration);
      return next;
    });
  };
  useEffect(() => { const key = (event: KeyboardEvent) => { if (!event.ctrlKey || event.altKey || document.querySelector('.modal-backdrop') || (event.target as HTMLElement)?.matches('input:not([type=range]),textarea,[contenteditable=true]')) return; const k = event.key.toLowerCase(); if (k === 'z' || k === 'y') { event.preventDefault(); if (!event.repeat) travelRef.current(k === 'y' || event.shiftKey ? 'redo' : 'undo'); } }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, []);
  useEffect(() => {
    const key = (event: KeyboardEvent) => {
      if (event.ctrlKey || event.metaKey || document.querySelector('.modal-backdrop') || (event.target as HTMLElement)?.matches('input:not([type=range]),textarea,select,[contenteditable=true]')) return;
      if (event.altKey || event.repeat) return;
      if (event.code === 'KeyB' && brushRef.current.available) { event.preventDefault(); setBrushMode(value => !value); }
    };
    window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key);
  }, [transport]);
  useEffect(() => { const key = (event: KeyboardEvent) => { if (!(event.ctrlKey || event.metaKey) || event.key.toLowerCase() !== 'b' || event.repeat || document.querySelector('.modal-backdrop')) return; if ((event.target as HTMLElement)?.matches('input,textarea,[contenteditable=true]')) return; event.preventDefault(); splitAtPlayhead.current(); }; window.addEventListener('keydown', key); return () => window.removeEventListener('keydown', key); }, []);
  // Drag-time overrides on waveform pictures are removed once React has drawn the new clip, so there is no frame in between.
  const clearDirect = () => section.current?.querySelectorAll('svg[data-direct]').forEach(element => { element.removeAttribute('data-direct'); element.removeAttribute('style'); const view = (element as SVGElement).dataset.view; if (view) element.setAttribute('viewBox', view); });
  useLayoutEffect(clearDirect, [edits]);
  // Menus start where the pointer was, then are measured and moved back inside the window (and given a scrollbar if the window
  // is shorter than the menu). Measuring beats a fixed allowance: the menu grows with its entries and the page may be zoomed.
  useLayoutEffect(() => {
    const scale = pageZoom();
    section.current?.querySelectorAll<HTMLElement>('.timeline-context-menu').forEach(element => {
      element.style.maxHeight = `${(window.innerHeight - 8) / scale}px`;
      const box = element.getBoundingClientRect();
      let dx = 0, dy = 0;
      if (box.bottom > window.innerHeight - 4) dy = window.innerHeight - 4 - box.bottom;
      if (box.top + dy < 4) dy = 4 - box.top;
      if (box.right > window.innerWidth - 4) dx = window.innerWidth - 4 - box.right;
      if (box.left + dx < 4) dx = 4 - box.left;
      if (dy) element.style.top = `${parseFloat(element.style.top || '0') + dy / scale}px`;
      if (dx) element.style.left = `${parseFloat(element.style.left || '0') + dx / scale}px`;
    });
  }, [menu, deleteAsk, takeMenu, groupMenu]);
  // Menus are placed where the pointer was, then measured and moved back inside the window (and shortened with a scrollbar
  // if the window is too small). Measuring beats a fixed allowance: the menu grows with its entries and the page may be zoomed.
  useLayoutEffect(() => {
    const zoom = parseFloat(document.documentElement.style.zoom) || 1;
    section.current?.querySelectorAll<HTMLElement>('.timeline-context-menu').forEach(element => {
      element.style.maxHeight = `${(window.innerHeight - 8) / zoom}px`;
      const box = element.getBoundingClientRect();
      let dx = 0, dy = 0;
      if (box.bottom > window.innerHeight - 4) dy = window.innerHeight - 4 - box.bottom;
      if (box.top + dy < 4) dy = 4 - box.top;
      if (box.right > window.innerWidth - 4) dx = window.innerWidth - 4 - box.right;
      if (box.left + dx < 4) dx = 4 - box.left;
      if (dy) element.style.top = `${parseFloat(element.style.top || '0') + dy / zoom}px`;
      if (dx) element.style.left = `${parseFloat(element.style.left || '0') + dx / zoom}px`;
    });
  }, [menu, deleteAsk, takeMenu, groupMenu]);
  function editStart(event: React.PointerEvent<HTMLElement>, stem: Stem, requested: 'gain' | 'start' | 'end' | 'move', id?: string) {
    if (event.button !== 0 || !duration) return;
    const kind = requested === 'move' && event.altKey && !event.shiftKey && !brushRef.current.brushMode ? 'copy' : requested;
    if (kind === 'move' && (event.shiftKey || brushRef.current.brushMode)) return; // range picking keeps working over clips
    event.preventDefault(); event.stopPropagation();
    if (kind === 'move') { transport.clearSelection(); setSelectionStem(null); setDragRange(false); }
    if ((kind === 'move' || kind === 'copy') && id) setPickedClip({ stem: stem.id, id });
    const lane = event.currentTarget.closest('.waveform-lane') as HTMLElement;
    dragSnapshot.current = true;
    const initial = channelEdit(editsRef.current[stem.id], duration);
    const moving = kind === 'move' || kind === 'copy' ? initial.clips.find(clip => clip.id === id) : undefined;
    const grab = moving ? pointerTime(event.clientX, lane.getBoundingClientRect().left, lane.getBoundingClientRect().width, duration) - placedStart(moving) : 0;
    const clip = event.currentTarget.closest('.waveform-clip') as HTMLElement | null, base = initial.clips.find(item => item.id === id), track = tracks.find(item => item.stem.id === stem.id);
    // Trimming and moving a clip repaint only that clip's box while the pointer moves; the timeline state, the other rows and the
    // audio are updated once on release.
    const direct = kind === 'start' || kind === 'end' || kind === 'move';
    // While a clip is trimmed or moved, its waveform picture is the whole source audio on its own layer, drawn once and left
    // alone. The clip box masks it, so material that is trimmed away is already there when the edge is dragged back out. A
    // dense waveform is expensive to rasterise, which is why the picture is never redrawn during the drag.
    const picture = direct ? clip?.querySelector('svg') as SVGElement | null : null, pxPerSecond = lane.getBoundingClientRect().width / duration;
    if (picture && base && track) { picture.dataset.direct = '1'; picture.setAttribute('viewBox', `0 0 ${track.peaks.length} 80`); picture.style.width = `${track.duration * pxPerSecond}px`; picture.style.maxWidth = 'none'; picture.style.transform = `translateX(${-base.start * pxPerSecond}px) scaleY(var(--wave-height, .7))`; }
    editDrag.current = { kind, stem, id, grab, y: event.clientY, db: gainAt(initial, selection ? (selection.start + selection.end) / 2 : transport.snapshot().position), initial, rect: lane.getBoundingClientRect(), ...(direct && clip && base && track ? { element: clip, wave: { pxPerSecond } } : {}) };
    event.currentTarget.setPointerCapture(event.pointerId); setGainDragging(kind === 'gain');
  }
  function drawEdit(x: number, y: number) {
    const drag = editDrag.current; if (!drag) return;
    const at = pointerTime(x, drag.rect.left, drag.rect.width, duration);
    const placed = drag.kind === 'copy' ? placeCopy(drag.initial, drag.initial.clips.find(clip => clip.id === drag.id)!, at - drag.grab, duration) : null;
    if (drag.kind === 'copy') drag.copyId = placed?.id;
    const next = drag.kind === 'copy' ? (placed?.edit ?? drag.initial) : drag.kind === 'gain' && selection ? gainEdit(drag.initial, selection.start, selection.end, drag.db + (drag.y - y) / 2, duration) : drag.kind === 'move' ? moveEdit(drag.initial, drag.id!, at - drag.grab, duration) : trimEdit(drag.initial, drag.id!, drag.kind, at, duration);
    drag.latest = next;
    if (drag.element && drag.wave && drag.id) {
      const clip = next.clips.find(item => item.id === drag.id);
      if (clip) {
        drag.element.style.left = `${placedStart(clip) / duration * 100}%`; drag.element.style.width = `${(clip.end - clip.start) / duration * 100}%`;
        const picture = drag.element.querySelector('svg') as SVGElement | null;
        if (picture) picture.style.transform = `translateX(${-clip.start * drag.wave.pxPerSecond}px) scaleY(var(--wave-height, .7))`;
      }
      return;
    }
    // Gain and copy change several parts of the row. Other edits touch only the dragged clip until release.
    setEdits(previous => ({ ...previous, [drag.stem.id]: next }));
  }
  function editMove(event: React.PointerEvent<HTMLElement>) {
    if (!editDrag.current) return; event.stopPropagation();
    if (dragSnapshot.current) { remember(); dragSnapshot.current = false; }
    editPointer.current = { x: event.clientX, y: event.clientY };
    if (editFrame.current === null) editFrame.current = requestAnimationFrame(() => { editFrame.current = null; const point = editPointer.current; if (point) drawEdit(point.x, point.y); });
  }
  function editEnd(event: React.PointerEvent<HTMLElement>) { if (!editDrag.current) return; event.stopPropagation(); const finished = editDrag.current; if (editFrame.current !== null) { cancelAnimationFrame(editFrame.current); editFrame.current = null; } if (editPointer.current) { drawEdit(event.clientX, event.clientY); editPointer.current = null; } if (finished.latest) { const edit = finished.latest; setEdits(previous => ({ ...previous, [finished.stem.id]: edit })); } else clearDirect(); if (finished.copyId) setPickedClip({ stem: finished.stem.id, id: finished.copyId }); editDrag.current = null; dragSnapshot.current = false; setGainDragging(false); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }
  const seek = (at: number) => transport.seek(at);
  function point(event: React.PointerEvent<HTMLElement>) { const rect = event.currentTarget.getBoundingClientRect(); return pointerTime(event.clientX, rect.left, rect.width, duration); }
  function seekPointer(event: React.PointerEvent<HTMLElement>, stemId?: string) {
    if (event.button !== 0 || gesture.current || pan.current || editDrag.current) return;
    event.preventDefault(); event.currentTarget.setPointerCapture(event.pointerId);
    setPickedClip(null);
    if (brushRef.current.brushMode && event.altKey && duration > 0) { event.preventDefault(); brushRef.current.onBrush({ start: 0, end: duration }); return; }
    const at = point(event); const selecting = event.shiftKey || brushRef.current.brushMode;
    gesture.current = { kind: selecting ? 'select' : 'seek', anchor: at };
    if (selecting) setSelectionStem(stemId ?? null);
    if (!selecting) { transport.clearSelection(); setSelectionStem(null); setDragRange(false); if (!event.ctrlKey && !event.metaKey && !event.altKey && (!stemId || !pickedRef.current.picked.has(stemId))) setPicked(new Set()); seek(at); return; }
    // Choosing a range while playing leaves the video and audio alone: seeking on every move would restart every channel.
    if (!transport.snapshot().playing) { transport.setSelection(at, at); transport.scrub(at); }
    paintDrag(at, at); setDragRange(true);
  }
  // The range being picked is drawn through CSS variables and handed to the transport once, on release. While playing it
  // is not scrubbed at all; while paused the preview video follows the pointer.
  function paintDrag(anchor: number, at: number) {
    dragEnds.current = { anchor, at };
    const from = Math.min(anchor, at), to = Math.max(anchor, at), total = Math.max(duration, 0.001);
    section.current?.style.setProperty('--sel-left', `${from / total * 100}%`); section.current?.style.setProperty('--sel-width', `${(to - from) / total * 100}%`);
  }
  function cancelGesture() { gesture.current = null; setDragRange(false); }
  function dragSeek(event: React.PointerEvent<HTMLElement>, final = false) {
    if (!gesture.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const at = point(event);
    if (gesture.current.kind !== 'select') { transport.scrub(at); return; }
    paintDrag(gesture.current.anchor, at);
    if (!transport.snapshot().playing) transport.scrub(at);
    if (final) transport.setSelection(gesture.current.anchor, at);
  }
  function endSeek(event: React.PointerEvent<HTMLElement>) {
    if (!gesture.current || !event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const selecting = gesture.current.kind === 'select'; dragSeek(event, true); gesture.current = null; event.currentTarget.releasePointerCapture(event.pointerId);
    if (!selecting) return;
    setDragRange(false);
    if (brushRef.current.brushMode && !event.shiftKey) {
      const region = transport.snapshot().selection;
      if (region && region.end - region.start >= 0.5) brushRef.current.onBrush(region); else transport.clearSelection();
    } else void transport.commitSelection();
  }
  function panStart(event: React.PointerEvent<HTMLDivElement>) {
    if (event.button !== 1 || gesture.current || pan.current) return;
    event.preventDefault(); event.stopPropagation(); pan.current = { x: event.clientX, y: event.clientY, left: event.currentTarget.scrollLeft, top: event.currentTarget.scrollTop }; event.currentTarget.setPointerCapture(event.pointerId); setPanning(true);
  }
  function panMove(event: React.PointerEvent<HTMLDivElement>) { if (!pan.current) return; event.preventDefault(); event.stopPropagation(); event.currentTarget.scrollLeft = pan.current.left + pan.current.x - event.clientX; event.currentTarget.scrollTop = pan.current.top + pan.current.y - event.clientY; }
  function panEnd(event: React.PointerEvent<HTMLDivElement>) { if (!pan.current) return; event.preventDefault(); event.stopPropagation(); pan.current = null; setPanning(false); if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }
  function lockLoop() { transport.setLoopLocked(!loopLocked); if (!loopLocked && !playing) void transport.play(); }
  // Every channel muted is easy to miss (the rows just look dim and nothing plays), so it is called out with a one-click way back.
  const allMuted = stems.length > 0 && stems.every(stem => resolvedMix[stem.id]?.mute);
  function unmuteAll() { remember(); setMix(values => Object.fromEntries(Object.entries(values).map(([id, entry]) => { const { restoreMute, ...rest } = entry; return [id, { ...rest, mute: false, solo: false }]; }))); setGroupMix(values => Object.fromEntries(Object.entries(values).map(([id, entry]) => [id, { ...entry, mute: false, solo: false }]))); }
  function muteChannel(id: string) { remember(); setMix(values => toggleMute(values, id)); }
  function soloChannel(event: React.MouseEvent, id: string) { remember(); const additive = event.ctrlKey || event.metaKey; setGroupMix(values => clearGroupSolos(values)); setMix(values => toggleSolo(values, id, additive)); }
  function soloGroup(event: React.MouseEvent, id: string) { remember(); setMix(values => clearChannelSolos(values)); setGroupMix(values => toggleGroupSolo(values, id, event.ctrlKey || event.metaKey)); }
  function muteGroup(id: string) { remember(); setGroupMix(values => { const entry = values[id] || { mute: false, solo: false, level: 1, pan: 0 }; return { ...values, [id]: { ...entry, mute: !entry.mute } }; }); }
  function context(event: React.MouseEvent<HTMLElement>, stem: Stem) { event.preventDefault(); setPicked(previous => previous.has(stem.id) ? previous : new Set([stem.id])); const lane = event.currentTarget.closest('.timeline-track')?.querySelector('.waveform-lane'); const rect = lane?.getBoundingClientRect(); const at = rect && event.currentTarget.classList.contains('waveform-lane') ? pointerTime(event.clientX, rect.left, rect.width, duration) : transport.snapshot().position; setMenu({ stem, at, x: Math.max(4, Math.min(event.clientX, window.innerWidth - 235)), y: Math.max(4, Math.min(event.clientY, window.innerHeight - 340 * pageZoom())) }); }
  const popupZoom = pageZoom();
  const rows = arrangeRows(stems, groups, collapsed).map(row => ({ ...row, track: row.stem ? tracks.find(track => track.stem.id === row.stem.id) : undefined })).filter(row => !!row.group || !!row.track);
  const rowsRef = useRef(rows); rowsRef.current = rows;
  const numbers = new Map<string, number>(); rows.forEach(row => { if (row.stem) numbers.set(row.stem.id, numbers.size + 1); });
  function groupContext(event: React.MouseEvent<HTMLElement>, group: ChannelGroup) { event.preventDefault(); setMenu(null); setGroupMenu({ group, x: Math.max(4, Math.min(event.clientX, window.innerWidth - 235)), y: Math.max(4, Math.min(event.clientY, window.innerHeight - 200)) }); }
  function commitGroup() {
    if (!groupAsk) return;
    const { ids, id, stem, name, color } = groupAsk;
    if (stem) {
      remember();
      if (name.trim() && name.trim() !== stems.find(item => item.id === stem)?.label) renameChannel(stem, name);
      setChannelColors(previous => { const { [stem]: _drop, ...rest } = previous; return color ? { ...rest, [stem]: color } : rest; });
      setGroupAsk(null); return;
    }
    if (id || ids) remember();
    if (id) setGroups(previous => recolorGroup(renameGroup(previous, id, name), id, color)); else if (ids) setGroups(previous => createGroup(previous, ids, name, color, `g-${crypto.randomUUID().slice(0, 8)}`));
    setGroupAsk(null);
  }
  function pick(event: React.PointerEvent<HTMLElement>, id: string) {
    if (event.button !== 0 || (event.target as Element).closest('button,input,.row-grip,.level-knob')) return;
    setPickedClip(null);
    const order = rows.flatMap(row => row.stem ? [row.stem.id] : []);
    const next = pickChannelSelection(order, pickedRef.current.picked, pickAnchor.current, id, { shift: event.shiftKey, toggle: event.ctrlKey || event.metaKey });
    pickAnchor.current = next.anchor;
    pickedRef.current.picked = next.selected;
    setPicked(next.selected);
  }
  // The left half of a skeleton row uses the real row's classes, so its placeholders sit exactly where name, mute, solo and knob do.
  const ghostControls = <div className="track-controls"><div className="track-head"><div className="track-name"><span className="track-number ghost-bar"/><strong className="ghost-bar ghost-name"/><button className="icon-button ghost-bar" disabled tabIndex={-1} aria-hidden="true"/></div><div className="track-mix"><button className="ghost-bar" disabled tabIndex={-1} aria-hidden="true"/><button className="ghost-bar" disabled tabIndex={-1} aria-hidden="true"/><span className="level-knob ghost-dot"/></div></div></div>;
  // While the waveform knob turns the pictures are hidden (like while a row is resized) and each clip shows two full-width lines at
  // the target height, which cost nothing to draw; on release the state is set and the waveforms are drawn once, at once.
  const previewWave = (value: number) => {
    const root = section.current; if (!root) return;
    root.classList.add('is-waving');
    root.querySelectorAll<HTMLElement>('.waveform-clip').forEach(clip => clip.style.setProperty('--guide', String(value)));
  };
  const endWave = () => section.current?.classList.remove('is-waving');
  useEffect(() => { if (!selection) setSelectionStem(null); }, [selection]);
  const showRange = (id: string) => selectionStem === null || selectionStem === id;
  // The range the right-click Extract items use: the one drawn on this channel (or on the ruler), otherwise the whole channel.
  const menuRange = menu && selection && showRange(menu.stem.id) ? selection : null;
  const ticks = Array.from({ length: 11 }, (_, i) => duration * i / 10);
  return <section ref={section} style={{ '--wave-height': waveHeight, '--row-height': `${rowHeight}px`, '--ghost-shade': backdrop?.on ? backdrop.opacity * MAX_GHOST_SHADE : 0 } as React.CSSProperties} className={`panel multitrack ${panning ? 'is-panning' : ''} ${brushMode ? 'is-brush' : ''} ${shiftHeld ? 'is-shift' : ''} ${backdrop?.on ? 'is-backdrop' : ''}`} aria-label="Stem timeline">
    <div ref={rangeCursor} className="range-cursor" aria-hidden="true"><svg viewBox="0 0 30 20" width="30" height="20" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><g className="rc-l"><path d="M6 3v14M6 3h4M6 17h4"/></g><g className="rc-r"><path d="M24 3v14M24 3h-4M24 17h-4"/></g><g className="rc-m"><path d="M10.5 10h9M12.5 8l-2 2 2 2M17.5 8l2 2-2 2" strokeWidth="1.6"/></g></svg></div>
    {!expanded && <div className="timeline-resize-handle" role="separator" aria-orientation="horizontal" aria-label="Resize timeline" aria-valuemin={Math.round(resizeBounds.min)} aria-valuemax={Math.round(resizeBounds.max)} aria-valuenow={Math.round(workspaceHeight)} tabIndex={0} title="Drag to resize. Double-click to reset."
      onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); resizeY.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); }}
      onPointerMove={event => { if (resizeY.current === null) return; const delta = event.clientY - resizeY.current; resizeY.current = event.clientY; resize(delta); }}
      onPointerUp={event => { resizeY.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
      onPointerCancel={() => { resizeY.current = null; }} onLostPointerCapture={() => { resizeY.current = null; }} onDoubleClick={resetSize}
      onKeyDown={event => { if (['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) { event.preventDefault(); resize(event.key === 'Home' ? -100000 : event.key === 'End' ? 100000 : event.key === 'ArrowUp' ? -24 : 24); } }}/>} 
    <div className="timeline-toolbar">
      <div className={`take-tabs-wrap ${tabFade.left ? 'fade-left' : ''} ${tabFade.right ? 'fade-right' : ''}`}>
        <div ref={tabs} className="take-tabs" role="tablist" aria-label="Compare model takes" onScroll={measureTabs}
          onPointerDown={event => { if (event.button !== 1 || !tabs.current) return; event.preventDefault(); tabPan.current = { x: event.clientX, left: tabs.current.scrollLeft }; event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => { if (tabPan.current && tabs.current) tabs.current.scrollLeft = tabPan.current.left + tabPan.current.x - event.clientX; }}
          onPointerUp={event => { tabPan.current = null; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); }}
          onPointerCancel={() => { tabPan.current = null; }} onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}>
          {takes.map((take, index) => <button key={take.id} role="tab" aria-selected={take.id === selectedTake} className={`take-tab ${take.id === selectedTake ? 'is-selected' : ''}`} onClick={() => selectTake(take.id)} onContextMenu={event => { event.preventDefault(); setTakeMenu({ id: take.id, x: Math.min(event.clientX, window.innerWidth - 170), y: Math.min(event.clientY, window.innerHeight - 90) }); }} data-tip={take.label}><small>{String(index + 1).padStart(2, '0')}</small><span>{take.label}</span><span className="take-close" role="button" aria-label={`Close ${take.label}`} data-tip="Close take" onPointerDown={event => event.stopPropagation()} onClick={event => { event.stopPropagation(); closeTake(take.id); }}><X size={11}/></span></button>)}
          {!takes.length && <span className="take-empty">Results appear here as you run models</span>}
        </div>
      </div>
      <div className="toolbar-bank view-bank">{externalPreview && <button className="icon-button is-active" aria-label="Bring the preview back" data-tip={'Preview is on another display\nClick to bring it back here.'} onClick={bringPreviewBack}><Monitor size={14}/></button>}{backdrop && <button className={`icon-button ${backdrop.on ? 'is-active' : ''}`} aria-label="Preview behind the timeline" aria-pressed={backdrop.on} data-tip={backdrop.on ? 'Preview behind the timeline\nClick to bring the preview back to its small window. Hold Ctrl and turn the waveform knob to fade the video.' : 'Preview behind the timeline\nFits the video behind the whole timeline, faded. Hold Ctrl and turn the waveform knob to set its opacity.'} onClick={backdrop.toggle}><Ghost size={15}/></button>}<MasterFader value={masterLevel} onBegin={remember} onPreview={level => { transport.setMasterLevel(level); transport.setMix(resolveMix(mixRef.current, stems, groupsRef.current, groupMixRef.current, level)); }} onChange={setMasterLevel}/><button className="icon-button timeline-expand" aria-label={expanded ? 'Restore workspace layout' : 'Expand timeline'} aria-pressed={expanded} data-tip={expanded ? 'Restore layout\nTab' : 'Arrange view\nTab'} onClick={toggleExpanded}>{expanded ? <Minimize2 size={15}/> : <Maximize2 size={15}/>}</button></div>
      <div className="toolbar-bank brush-bank"><button className={`icon-button ${brushMode ? 'is-active' : ''}`} disabled={!brushAvailable} aria-pressed={brushMode} aria-label="Brush" data-tip={brushAvailable ? 'Brush (B)\nDrag over a region, then describe the sound to paint into a new channel. Hold Alt and click to brush the whole timeline. B toggles, Esc leaves.' : 'Brush\nOpen a source and connect to ComfyUI first.'} onClick={() => setBrushMode(value => !value)}><Paintbrush size={14}/></button></div>
      {picked.size > 0 && <div className="toolbar-bank pick-bank"><button className="icon-button selection-trash" aria-label={`Delete ${picked.size} selected channels`} data-tip={`Delete ${picked.size} selected channel${picked.size === 1 ? '' : 's'}\nDelete key. The audio stays on disk.`} onClick={event => { const box = event.currentTarget.getBoundingClientRect(); askDelete([...picked], box.left - 100, box.bottom + 6); }}><Trash2 size={14}/><span className="selection-count-badge" aria-hidden="true">{picked.size}</span></button></div>}
      <div className="toolbar-bank meter-bank"><button className={`icon-button ${metering ? 'is-active' : ''}`} aria-pressed={metering} aria-label="Channel level meters" data-tip={'Level meters\nShow a thin level bar on each channel while playing. Turn off if playback stutters.'} onClick={() => setMetering(value => !value)}><Activity size={14}/></button></div>
      {allMuted && <div className="toolbar-bank mute-warning-bank"><button className="icon-button all-muted" aria-label="Unmute all channels" onClick={unmuteAll} data-tip={'All channels are muted\nClick to unmute all channels.'}><VolumeX size={14}/></button></div>}
      <div className="toolbar-bank history-bank"><button className="icon-button" disabled={!historyState.undo} aria-label="Undo" data-tip={'Undo\nCtrl+Z'} onClick={() => travel('undo')}><Undo2 size={14}/></button><button className="icon-button" disabled={!historyState.redo} aria-label="Redo" data-tip={'Redo\nCtrl+Shift+Z or Ctrl+Y'} onClick={() => travel('redo')}><Redo2 size={14}/></button></div>
      <div className="toolbar-bank range-bank">{selection ? <><output>{clock(selection.start)} → {clock(selection.end)}</output><button className={`icon-button loop-lock ${loopLocked ? 'is-active' : ''}`} aria-label="Loop-lock selection" aria-pressed={loopLocked} data-tip={loopLocked ? 'Unlock loop' : 'Loop selected range'} onClick={lockLoop}><Repeat2 size={14}/>{loopLocked && <LockKeyhole size={9}/>}</button><button className="icon-button" aria-label="Clear selection" data-tip="Clear selection" onClick={() => transport.clearSelection()}><X size={12}/></button></> : <span className="range-hint" data-tip={'Select a range\nShift + drag on the timeline to select and loop a range.'}><Repeat2 size={13}/></span>}</div>
      <div className="toolbar-bank zoom-bank"><WaveformKnob value={waveHeight} onChange={value => { endWave(); setWaveHeight(value); }} onPreview={previewWave} rowValue={knobFromRow(rowHeight)} onRowChange={value => { setRowHeight(rowFromKnob(value)); setRowHeights({}); }} onRowPreview={value => section.current?.style.setProperty("--row-height", `${rowFromKnob(value)}px`)} video={backdrop?.on ? { value: backdrop.opacity, onChange: backdrop.change, onPreview: value => { backdrop.preview(value); section.current?.style.setProperty("--ghost-shade", String(value * MAX_GHOST_SHADE)); } } : undefined} onSizing={active => { section.current?.classList.toggle('is-sizing', active); if (active) section.current?.querySelectorAll<HTMLElement>('.timeline-track').forEach(el => el.style.removeProperty('--row')); }}/><span className="tool-divider"/><button className="icon-button" disabled={zoom <= 1} onClick={() => setZoom(value => Math.max(1, value / 2))} aria-label="Zoom out" data-tip="Zoom out"><ZoomOut size={15}/></button><output>{Number(zoom.toFixed(2))}×</output><button className="icon-button" disabled={zoom >= 8} onClick={() => setZoom(value => Math.min(8, value * 2))} aria-label="Zoom in" data-tip="Zoom in"><ZoomIn size={15}/></button></div>
      <div className="toolbar-bank export-bank"><button disabled={exporting || !stems.length || !canExportVideo} onClick={() => exportVideo(resolvedMix)} data-tip={canExportVideo ? 'Export video with the current mix' : 'Video export needs a video source'}><Film size={14}/><span>Video</span></button><button disabled={exporting || !tracks.length} onClick={() => setMixOpen(true)} data-tip={'Export mix\nRender the current mix to WAV or FLAC.'}><Layers size={14}/><span>Mix</span></button><button disabled={exporting || !stems.length} onClick={() => save()} data-tip="Download all channels"><ArrowDownToLine size={14}/><span>Stems</span></button></div>
    </div>
    <div className="timeline-status"><span>CHANNELS / {stems.length}</span>{loading && <span role="status">Reading waveforms…</span>}</div>
    {stems.some(stem => stem.missing) && <p className="helper" role="status">Missing channels: {stems.filter(stem => stem.missing).map(stem => stem.label).join(", ")}. Project references are retained.</p>}{error && <p className="error-banner" role="alert">{error}</p>}
    {error && !tracks.length && <div className="timeline-export-fallback">{stems.map(stem => <button className="quiet-button" key={stem.id} disabled={exporting} onClick={() => save(stem.id)}><ArrowDownToLine size={13}/>{stem.label}</button>)}</div>}
    <TimelineScrub transport={transport} duration={duration}/>
    <div ref={scroll} className="timeline-scroll" onPointerDown={event => { const target = event.target as HTMLElement; if (event.button !== 0 || event.shiftKey || event.ctrlKey || event.metaKey || event.altKey || brushRef.current.brushMode) return; if (target !== event.currentTarget && !target.classList.contains('timeline-grid') && !target.classList.contains('timeline-loading')) return; transport.clearSelection(); setSelectionStem(null); setDragRange(false); setPicked(new Set()); setPickedClip(null); }} onScroll={event => { setMenu(null); viewRef.current = { ...viewRef.current, scrollLeft: event.currentTarget.scrollLeft, scrollTop: event.currentTarget.scrollTop }; onViewChange(viewRef.current); }} onPointerDownCapture={panStart} onPointerMoveCapture={panMove} onPointerUpCapture={panEnd} onPointerCancelCapture={panEnd} onLostPointerCapture={event => { if (event.target === scroll.current) { pan.current = null; setPanning(false); } }} onAuxClick={event => { if (event.button === 1) event.preventDefault(); }}><div className="timeline-grid" style={{ width: `${zoom * 100}%`, minWidth: '100%' }}>
      <div className="track-ruler-label">CHANNEL / MIX</div><div className="track-ruler" onPointerDown={seekPointer} onPointerMove={dragSeek} onPointerUp={endSeek} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}>{!brushMode && (selection || dragRange) && <div className="timeline-selection" style={dragRange ? dragStyle : rangeStyle}/>} {ticks.map((value, index) => <span key={index} style={{ left: `${index * 10}%` }}>{clock(value)}</span>)}</div>
      {rows.map((row, index) => { if (row.group) { const group = row.group, state = groupMix[group.id] || { mute: false, solo: false, level: 1, pan: 0 }; return <div className={`timeline-track group-row track-color-${row.color} ${state.mute ? 'is-muted' : ''}`} key={`group-${group.id}`} style={{ ...(row.hex ? { '--track': row.hex } : {}) } as React.CSSProperties}>
        <div className="track-controls group-head" onContextMenu={event => groupContext(event, group)}><div className="track-head"><div className="track-name"><button className="group-fold" aria-label={`${collapsed.has(group.id) ? 'Expand' : 'Collapse'} ${group.name}`} aria-expanded={!collapsed.has(group.id)} onClick={() => setCollapsed(previous => { const next = new Set(previous); next.has(group.id) ? next.delete(group.id) : next.add(group.id); return next; })}>{collapsed.has(group.id) ? <ChevronRight size={12}/> : <ChevronDown size={12}/>}</button><Folder className="group-icon" size={12}/><strong title={group.name} onDoubleClick={() => setGroupAsk({ id: group.id, name: group.name, color: group.color ?? null })}>{group.name}</strong><small>{row.count}</small></div><div className="track-mix"><button className={state.mute ? 'is-active' : ''} aria-pressed={state.mute} onClick={() => muteGroup(group.id)} aria-label={`Mute group ${group.name}`} data-tip="Mute group">M</button><button className={state.solo ? 'is-active' : ''} aria-pressed={state.solo} onClick={event => soloGroup(event, group.id)} aria-label={`Solo group ${group.name}`} data-tip={'Solo group\nHold Ctrl to solo multiple groups.'}>S</button><LevelKnob value={state.level} label={`${group.name} group level`} onBegin={remember} onPreview={level => transport.setMix(resolveMix(mixRef.current, stems, groupsRef.current, { ...groupMixRef.current, [group.id]: { ...groupMixRef.current[group.id], level } }, masterRef.current))} onChange={level => setGroupMix(values => ({ ...values, [group.id]: { ...state, ...values[group.id], level } }))} pan={{ value: state.pan || 0, onPreview: pan => transport.setMix(resolveMix(mixRef.current, stems, groupsRef.current, { ...groupMixRef.current, [group.id]: { ...groupMixRef.current[group.id], pan } }, masterRef.current)), onChange: pan => setGroupMix(values => ({ ...values, [group.id]: { ...state, ...values[group.id], pan } })) }}/></div></div></div>
        <div className="waveform-lane group-lane" onContextMenu={event => groupContext(event, group)} onPointerDown={seekPointer} onPointerMove={dragSeek} onPointerUp={endSeek} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}/>
      </div>; } const stem = row.stem!, track = row.track, depth = row.depth, color = row.color; const { peaks: data, path } = track!; const hasChildren = stems.some(child => child.parentId === stem.id); return <div className={`timeline-track track-color-${color} ${depth ? 'is-child' : ''} ${resolvedMix[stem.id]?.mute ? 'is-muted' : ''} ${freshIds?.has(stem.id) ? 'is-entering' : ''}`} key={stem.id} style={{ ...(channelColors[stem.id] || row.hex ? { '--track': channelColors[stem.id] || row.hex } : {}), ...(rowHeights[stem.id] ? { '--row': `${rowHeights[stem.id]}px` } : {}), ...(freshIds?.has(stem.id) ? { '--enter-delay': `${Math.min(index, 14) * 38}ms` } : {}) } as React.CSSProperties}>
        <div className={`track-controls ${picked.has(stem.id) ? 'is-picked' : ''}`} style={{ paddingLeft: 10 + Math.min(depth, 4) * 12 }} onPointerDown={event => pick(event, stem.id)} onContextMenu={event => context(event, stem)}><div className="row-grip" role="separator" aria-orientation="horizontal" aria-label={`Resize ${stem.label}`} data-tip={'Channel height\nDrag to size this channel. Double-click to match the others.'}
          onPointerDown={event => { if (event.button !== 0) return; event.preventDefault(); event.stopPropagation(); const track = event.currentTarget.closest('.timeline-track') as HTMLElement, lane = track.querySelector('.waveform-lane') as HTMLElement; rowGrip.current = { y: event.clientY, height: lane.getBoundingClientRect().height, id: stem.id, track }; section.current?.classList.add('is-sizing'); event.currentTarget.setPointerCapture(event.pointerId); }}
          onPointerMove={event => { const grip = rowGrip.current; if (grip) grip.track.style.setProperty('--row', `${clampRow(grip.height + event.clientY - grip.y)}px`); }}
          onPointerUp={event => { const grip = rowGrip.current; rowGrip.current = null; section.current?.classList.remove('is-sizing'); if (!grip) return; if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); setRowHeights(previous => ({ ...previous, [grip.id]: clampRow(grip.height + event.clientY - grip.y) })); }}
          onPointerCancel={() => { rowGrip.current = null; section.current?.classList.remove('is-sizing'); }}
          onDoubleClick={event => { event.stopPropagation(); (event.currentTarget.closest('.timeline-track') as HTMLElement).style.removeProperty('--row'); setRowHeights(previous => { const next = { ...previous }; delete next[stem.id]; return next; }); }}/><div className="track-head"><div className="track-name">{hasChildren && <button className="group-fold" aria-label={`${collapsed.has(stem.id) ? 'Expand' : 'Collapse'} ${stem.label} details`} aria-expanded={!collapsed.has(stem.id)} onClick={() => setCollapsed(previous => { const next = new Set(previous); next.has(stem.id) ? next.delete(stem.id) : next.add(stem.id); return next; })}>{collapsed.has(stem.id) ? <ChevronRight size={12}/> : <ChevronDown size={12}/>}</button>}<span className="track-number">{String(numbers.get(stem.id) ?? index + 1).padStart(2, '0')}</span><>{stem.kind === 'brush' && <Paintbrush className="track-kind" size={11} data-tip={'Painted with the brush'}/>}<strong title={stem.label} onDoubleClick={event => { event.stopPropagation(); startRename.current(stem.id); }}>{stem.label}</strong></>
          {stem.kind === 'repair' && stem.parentId && mix[stem.parentId] && <span className="repair-ab" role="group" aria-label="Compare dialogue">
            {[stem.parentId, stem.id].map((id, i) => <button key={id} aria-label={i ? 'Listen to repair' : 'Listen to original'} aria-pressed={!!mix[id] && !mix[id].mute}
              data-tip={i ? 'B · Repaired' : 'A · Original'} disabled={!mix[id] || loading}
              onPointerDown={event => event.stopPropagation()} onClick={() => {
                remember(); setMix(prev => compareRepair(prev, stems, stem.parentId!, id));
              }}>{i ? 'B' : 'A'}</button>)}
          </span>}<button className="icon-button" disabled={exporting} onClick={() => save(stem.id)} aria-label={`Download ${stem.label}`}><ArrowDownToLine size={14}/></button></div><div className="track-mix"><button className={mix[stem.id]?.mute ? 'is-active' : ''} aria-pressed={!!mix[stem.id]?.mute} onClick={() => muteChannel(stem.id)} aria-label={`Mute ${stem.label}`} data-tip="Mute">M</button><button className={mix[stem.id]?.solo ? 'is-active' : ''} aria-pressed={!!mix[stem.id]?.solo} onClick={event => soloChannel(event, stem.id)} aria-label={`Solo ${stem.label}`} data-tip={'Solo\nMutes every other channel. Hold Ctrl to solo several.'}>S</button><LevelKnob value={mix[stem.id]?.level ?? 1} label={`${stem.label} level`} onBegin={remember} onPreview={level => transport.setMix(resolveMix({ ...mixRef.current, [stem.id]: { ...mixRef.current[stem.id], level } }, stems, groupsRef.current, groupMixRef.current, masterRef.current))} onChange={level => setMix(values => ({ ...values, [stem.id]: { ...values[stem.id], level } }))} pan={{ value: mix[stem.id]?.pan ?? 0, onPreview: pan => transport.setMix(resolveMix({ ...mixRef.current, [stem.id]: { ...mixRef.current[stem.id], pan } }, stems, groupsRef.current, groupMixRef.current, masterRef.current)), onChange: pan => setMix(values => ({ ...values, [stem.id]: { ...values[stem.id], pan } })) }}/><small>{track!.channels === 1 ? 'MONO' : `${track!.channels}CH`} · {(track!.rate / 1000).toFixed(1)}k</small><em className="meter-db" data-db={stem.id} aria-hidden="true"/></div></div><div className="channel-meter" data-meter={stem.id} aria-hidden="true"><i/></div></div>
        <div className={`waveform-lane ${picked.has(stem.id) ? 'is-picked' : ''}`} onPointerEnter={() => { hoverStem.current = stem.id; }} onContextMenu={event => context(event, stem)} onPointerDown={event => seekPointer(event, stem.id)} onPointerMove={event => { dragSeek(event); const at=point(event); event.currentTarget.classList.toggle('over-selected',!!selection && at>=selection.start && at<=selection.end); }} onPointerLeave={event => event.currentTarget.classList.remove('over-selected')} onPointerUp={endSeek} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}>
          {channelEdit(edits[stem.id], duration).clips.map(clip => <div key={clip.id} className={`waveform-clip editable-clip ${pickedClip?.id === clip.id && pickedClip.stem === stem.id ? 'is-clip-picked' : ''}`} style={{ left: `${placedStart(clip) / duration * 100}%`, width: `${(clip.end - clip.start) / duration * 100}%` }}><div className="clip-grip" role="button" aria-label={`Move ${stem.label}`} data-tip={'Move clip\nDrag sideways to place it elsewhere in this channel. Hold Alt while dragging to copy it instead.'} onPointerDown={event => editStart(event, stem, 'move', clip.id)} onPointerMove={editMove} onPointerUp={editEnd} onPointerCancel={editEnd} onLostPointerCapture={editEnd}><span>{stem.label} · FLAC</span></div><ClipWave label={stem.label} data={data} peak={track!.peak} path={path} duration={track!.duration} clip={clip} gains={edits[stem.id]?.gains ?? NO_GAINS} shaded={!!backdrop?.on}/>{(['start','end'] as const).map(edge => <div key={edge} className={`clip-edge clip-edge-${edge}`} role="separator" aria-label={`Trim ${stem.label} ${edge}`} onPointerDown={event => editStart(event,stem,edge,clip.id)} onPointerMove={editMove} onPointerUp={editEnd} onPointerCancel={editEnd} onLostPointerCapture={editEnd}/>)}</div>)}
          {!brushMode && dragRange && showRange(stem.id) && <div className="timeline-selection" style={dragStyle}/>}{!brushMode && selection && !dragRange && showRange(stem.id) && <><div className="timeline-selection" style={rangeStyle}/><div className={`range-gain ${gainDragging ? 'is-dragging' : ''}`} style={{ ...rangeStyle, top: `${Math.max(14, Math.min(85, 50 - gainAt(edits[stem.id],(selection.start+selection.end)/2))) }%` }} title="Drag vertically to adjust selected range gain. Double-click to reset." onPointerDown={event => editStart(event,stem,'gain')} onPointerMove={editMove} onPointerUp={editEnd} onPointerCancel={editEnd} onLostPointerCapture={editEnd} onDoubleClick={event => { event.stopPropagation(); remember(); setEdits(previous => ({ ...previous, [stem.id]: gainEdit(previous[stem.id],selection.start,selection.end,0,duration) })); }}><span>{gainAt(edits[stem.id],(selection.start+selection.end)/2).toFixed(1)} dB</span></div></>}
        </div>
      </div>; })}
      {pending && duration > 0 && (() => { const percent = pending.progress === null ? null : Math.round(pending.progress * 100), left = pending.eta ? `${Math.floor(pending.eta / 60)}:${String(Math.round(pending.eta % 60)).padStart(2, '0')}` : '', text = [pending.message, percent === null ? '' : `${percent}%`, left ? `about ${left} left` : ''].filter(Boolean).join(' · ');
        return <div className="timeline-track brush-ghost is-pending track-color-0" role="progressbar" aria-label="New channel in progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined} aria-valuetext={text}>
          {ghostControls}
          <div className="waveform-lane" onPointerDown={seekPointer} onPointerMove={dragSeek} onPointerUp={endSeek} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}><div className="ghost-wave"><i className={`ghost-fill ${percent === null ? 'is-indeterminate' : ''}`} style={percent === null ? undefined : { transform: `scaleX(${Math.max(0.02, pending.progress!)})` }}/><span>{text}</span></div></div>
        </div>; })()}
      {brushMode && duration > 0 && <div className="timeline-track brush-ghost track-color-0" aria-hidden="true">
        {ghostControls}
        <div ref={ghostLane} className="waveform-lane" onPointerDown={seekPointer} onPointerMove={dragSeek} onPointerUp={endSeek} onPointerCancel={cancelGesture} onLostPointerCapture={cancelGesture}><div className="ghost-wave">{(dragRange || selection) ? <div className="ghost-paint" style={dragRange ? dragStyle : rangeStyle}/> : brushAll ? <div className="ghost-paint" style={{ left: 0, width: '100%' }}/> : null}<span>{brushAll ? 'New channel · click to paint the whole timeline' : 'New channel · drag to choose the region to paint'}</span></div></div>
      </div>}
      <div className="playhead-rail" aria-hidden="true"><i ref={rail as React.RefObject<HTMLElement>}/></div>
      {!tracks.length && !pending && <p className="timeline-loading">{loading ? 'Preparing waveform lanes…' : 'Separate stems to see waveform lanes.'}</p>}
    </div></div>
    {menu && <div className="timeline-context-menu" role="menu" aria-label={`${menu.stem.label} actions`} style={{ left: menu.x / popupZoom, top: menu.y / popupZoom }}><small>{menu.stem.label}{menuRange ? ` · ${clock(menuRange.start)} → ${clock(menuRange.end)}` : ' · whole channel'}</small><button role="menuitem" disabled={!duration || detailBusy || !detailAvailable} onClick={() => { details(menu.stem, menuRange?.start || 0, menuRange?.end || duration, false); setMenu(null); }}><ScanSearch size={14}/> Extract details <span>USS Auto</span></button><button role="menuitem" disabled={!duration || detailBusy || !detailAvailable} onClick={() => { details(menu.stem, menuRange?.start || 0, menuRange?.end || duration, true); setMenu(null); }}><Crosshair size={14}/> Extract sound…</button>
      <button role="menuitem" disabled={!duration || detailBusy || menu.stem.missing} onClick={() => {
        onRepair(menu.stem, menuRange?.start ?? 0, menuRange?.end ?? duration, !!menuRange); setMenu(null);
      }}><Mic size={14}/> Repair dialogue…</button><button role="menuitem" disabled={!duration} onClick={() => { remember(); setEdits(previous => ({ ...previous, [menu.stem.id]: splitEdit(previous[menu.stem.id], menu.at, duration) })); setMenu(null); }}><Scissors size={14}/> Split channel <span>{clock(menu.at)}</span></button><button role="menuitem" onClick={() => { remember(); setEdits(previous => { const next = { ...previous }; delete next[menu.stem.id]; return next; }); setMenu(null); }}>Reset channel edits</button><button role="menuitem" onClick={() => { useAsReference(menu.stem); setMenu(null); }}><Mic size={14}/> Use as GuideSep reference</button>{groups.filter(group => group.members.includes(menu.stem.id)).map(group => <button key={group.id} role="menuitem" onClick={() => { remember(); setGroups(previous => ungroup(previous, group.id)); setMenu(null); }}><Folder size={14}/> Ungroup {group.name}</button>)}{stems.some(stem => stem.parentId === menu.stem.id) && <button role="menuitem" onClick={() => { remember(); detachDetails(menu.stem.id); setMenu(null); }}><Folder size={14}/> Ungroup details <span>keeps channels</span></button>}<button role="menuitem" disabled={exporting} onClick={() => { save(menu.stem.id); setMenu(null); }}><ArrowDownToLine size={14}/> Download channel</button><button role="menuitem" onClick={() => startRename.current(menu.stem.id)}>Rename or recolor… <span>Ctrl+R</span></button>{(() => { const many = picked.has(menu.stem.id) && picked.size > 1, ids = many ? rows.flatMap(row => row.stem && picked.has(row.stem.id) ? [row.stem.id] : []) : [menu.stem.id]; return <><button role="menuitem" onClick={() => askGroup.current(ids)}><FolderPlus size={14}/> {many ? `Group ${ids.length} channels…` : 'Group channel…'} <span>Ctrl+G</span></button>{groups.some(group => ids.some(id => group.members.includes(id))) && <button role="menuitem" onClick={() => { remember(); setGroups(previous => leaveGroups(previous, ids)); setMenu(null); }}>Remove from group</button>}</>; })()}{(() => { const found = clipAt(edits[menu.stem.id], menu.at, duration); return found ? <button role="menuitem" onClick={() => { deleteClip(menu.stem.id, found.id); setMenu(null); }}><Scissors size={14}/> Delete clip <span>Del</span></button> : null; })()}<button role="menuitem" onClick={() => { const many = picked.has(menu.stem.id) && picked.size > 1; askDelete(many ? [...picked] : [menu.stem.id], menu.x, menu.y); setMenu(null); }}><Trash2 size={14}/> {picked.has(menu.stem.id) && picked.size > 1 ? `Delete ${picked.size} channels…` : 'Delete channel…'}</button></div>}
    {groupMenu && <div className="timeline-context-menu group-menu" role="menu" aria-label={`${groupMenu.group.name} actions`} style={{ left: groupMenu.x / popupZoom, top: groupMenu.y / popupZoom }}><small>{groupMenu.group.name} · {groupMenu.group.members.length} channels</small><button role="menuitem" onClick={() => { setGroupAsk({ id: groupMenu.group.id, name: groupMenu.group.name, color: groupMenu.group.color ?? null }); setGroupMenu(null); }}>Rename or recolor…</button><div className="swatches" role="group" aria-label="Group color">{GROUP_COLORS.map(hex => <button key={hex} className={`swatch ${groupMenu.group.color === hex ? 'is-active' : ''}`} style={{ background: hex }} aria-label={`Color ${hex}`} aria-pressed={groupMenu.group.color === hex} onClick={() => { remember(); setGroups(previous => recolorGroup(previous, groupMenu.group.id, hex)); setGroupMenu(null); }}/>)}<button className={`swatch swatch-auto ${!groupMenu.group.color ? 'is-active' : ''}`} aria-label="Automatic color" data-tip={'Automatic\nUse the color of the first channel.'} onClick={() => { remember(); setGroups(previous => recolorGroup(previous, groupMenu.group.id, null)); setGroupMenu(null); }}>A</button></div><button role="menuitem" onClick={() => { remember(); setGroups(previous => ungroup(previous, groupMenu.group.id)); setGroupMenu(null); }}>Ungroup <span>keeps the channels</span></button></div>}
    {groupAsk && <div className="modal-backdrop" onClick={event => { if (event.target === event.currentTarget) setGroupAsk(null); }}>
      <section className="connection-modal mini-modal group-modal" role="dialog" aria-modal="true" aria-label={groupAsk.stem ? 'Edit channel' : groupAsk.id ? 'Edit group' : 'New group'} onKeyDown={event => { event.stopPropagation(); if (event.key === 'Escape') { event.preventDefault(); setGroupAsk(null); } }}>
        <header><span className="mini-title"><FolderPlus size={15}/><strong>{groupAsk.stem ? 'Rename or recolor channel' : groupAsk.id ? 'Edit group' : `Group ${groupAsk.ids?.length} channel${groupAsk.ids?.length === 1 ? '' : 's'}`}</strong></span><button className="icon-button" onClick={() => setGroupAsk(null)} aria-label="Close"><X size={15}/></button></header>
        <div className="mini-body">
          <label className="group-name-field">{groupAsk.stem ? 'Channel name' : 'Group name'}<input autoFocus maxLength={160} value={groupAsk.name} onFocus={event => event.currentTarget.select()} onChange={event => setGroupAsk(current => current && { ...current, name: event.target.value })} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); commitGroup(); } }}/></label>
          <div className="swatches" role="group" aria-label="Group color"><span>Color</span><button type="button" className={`swatch swatch-auto ${!groupAsk.color ? 'is-active' : ''}`} aria-pressed={!groupAsk.color} data-tip={'Automatic\nUse the default color.'} onClick={() => setGroupAsk(current => current && { ...current, color: null })}>A</button>{GROUP_COLORS.map(hex => <button type="button" key={hex} className={`swatch ${groupAsk.color === hex ? 'is-active' : ''}`} style={{ background: hex }} aria-label={`Color ${hex}`} aria-pressed={groupAsk.color === hex} onClick={() => setGroupAsk(current => current && { ...current, color: hex })}/>)}</div>
          <p className="helper">{groupAsk.stem ? groupAsk.color ? 'Only this channel uses this color.' : 'Automatic keeps the color of its group or the default.' : groupAsk.color ? 'The group and its channels take this color.' : 'Without a color, the group and its channels take the color of the topmost channel.'}</p>
        </div>
        <footer><span className="subtle"/><button className="secondary-button" onClick={() => setGroupAsk(null)}>Cancel</button><button className="primary-button" disabled={!groupAsk.name.trim()} onClick={commitGroup}>{groupAsk.id || groupAsk.stem ? 'Save' : 'Create group'}</button></footer>
      </section>
    </div>}
    {mixOpen && <MixExportModal items={tracks.filter(track => track.buffer).map(track => ({ id: track.stem.id, label: track.stem.label, buffer: track.buffer! }))} mix={resolvedMix} edits={edits} duration={duration} name={sourceName} close={() => setMixOpen(false)} exportFile={exportMixFile}/>}
    {takeMenu && <div className="timeline-context-menu take-menu" role="menu" aria-label="Take actions" style={{ left: takeMenu.x / popupZoom, top: takeMenu.y / popupZoom }}><button role="menuitem" onClick={() => { closeTake(takeMenu.id); setTakeMenu(null); }}><X size={14}/> Close take</button><button role="menuitem" disabled={takes.length < 2} onClick={() => { closeTake(takeMenu.id, true); setTakeMenu(null); }}>Close other takes</button></div>}
    {deleteAsk && <div className="timeline-context-menu delete-confirm" role="alertdialog" aria-label="Delete channels" style={{ left: deleteAsk.x / popupZoom, top: deleteAsk.y / popupZoom }}>{(() => { const all = deleteFamily(deleteAsk.ids), extra = all.length - deleteAsk.ids.length, first = stems.find(stem => stem.id === deleteAsk.ids[0]); return <><small>{deleteAsk.ids.length === 1 ? `Delete "${first?.label}"` : `Delete ${deleteAsk.ids.length} channels`}{extra > 0 ? ` and ${extra} detail channel${extra > 1 ? 's' : ''}` : ''}?</small><p>The audio stays on disk. {all.length > 1 ? 'These channels leave' : 'The channel leaves'} this take. Use Ctrl+Z to restore them.</p><div><button className="secondary-button" onClick={() => setDeleteAsk(null)}>Cancel</button><button className="primary-button" onClick={() => { remember(); deleteChannels(all); setPicked(new Set()); setDeleteAsk(null); }}>Delete</button></div></>; })()}</div>}
  </section>;
}
