import { useEffect, useRef, useState } from 'react';
import { Film, FolderOpen, Music2 } from 'lucide-react';
import type { ProjectInfo } from './types';

export function ProjectPreview({ media }: { media: ProjectInfo['media'] }) {
  const frame = useRef<HTMLSpanElement>(null);
  const [visible, setVisible] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
    setVisible(false);
    if (media?.kind !== 'video' || !media.url) return;
    const target = frame.current;
    if (!target || !('IntersectionObserver' in window)) { setVisible(true); return; }
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) { setVisible(true); observer.disconnect(); }
    }, { rootMargin: '60px' });
    observer.observe(target);
    return () => observer.disconnect();
  }, [media?.kind, media?.url]);

  return <span ref={frame} className={`project-preview ${media?.kind === 'audio' ? 'is-audio' : ''}`} aria-hidden="true">
    {media?.kind === 'audio' ? <Music2 size={20}/> : media?.kind === 'video' ? visible && media.url && !failed
      ? <video src={media.url} muted playsInline preload="metadata" onLoadedMetadata={event => {
          const video = event.currentTarget;
          if (Number.isFinite(video.duration) && video.duration > .25) video.currentTime = Math.min(1, video.duration * .15);
        }} onError={() => setFailed(true)}/>
      : <Film size={20}/>
      : <FolderOpen size={19}/>}
  </span>;
}
