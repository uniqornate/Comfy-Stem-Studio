import { useEffect, useRef } from 'react';

export function MasterFader({ value, onBegin, onPreview, onChange }: { value: number; onBegin: () => void; onPreview: (value: number) => void; onChange: (value: number) => void }) {
  const input = useRef<HTMLInputElement>(null), editing = useRef(false);
  useEffect(() => { if (input.current && !editing.current) input.current.value = String(value); }, [value]);
  const commit = () => { if (!editing.current || !input.current) return; editing.current = false; onChange(Number(input.current.value)); };
  return <div className="master-fader" data-tip={`Master volume ${Math.round(value * 100)}%\nDrag the fader to adjust the whole mix. Double-click for unity.`}>
    <span className="master-fader-label" aria-hidden="true">MASTER</span>
    <span className="master-fader-rail"><input ref={input} type="range" min="0" max="1" step="0.01" defaultValue={value} aria-label="Master volume"
      onPointerDown={event => { if (event.button !== 0) return; editing.current = true; onBegin(); }}
      onInput={event => onPreview(Number(event.currentTarget.value))}
      onPointerUp={commit} onPointerCancel={commit} onBlur={commit}
      onKeyDown={event => { if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key) && !editing.current) { editing.current = true; onBegin(); } }}
      onKeyUp={commit}
      onDoubleClick={event => { event.stopPropagation(); if (!editing.current) onBegin(); editing.current = false; event.currentTarget.value = '1'; onPreview(1); onChange(1); }}/></span>
  </div>;
}
