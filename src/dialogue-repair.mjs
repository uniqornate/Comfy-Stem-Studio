// Long source files can have a separate FLAC per section. Render those edits in
// file time and place the new child back at its original timeline offset.
export function repairSection(stem, edits, options) {
  if (stem.start == null || stem.end == null) return { repair: options, edits };
  const origin = stem.start, length = stem.end - origin;
  const start = Math.max(0, options.start - origin), end = Math.min(length, options.end - origin);
  if (end - start < .25) throw Error('Select speech inside this audio section.');
  const clips = edits?.clips.map(clip => ({ ...clip, offset: (clip.offset || 0) - origin }));
  if (clips?.some(c => c.start + c.offset < -.000001 || c.end + c.offset > length + .001)) {
    throw Error('A clip has moved beyond its audio section. Repair the original soundtrack at this time instead.');
  }
  const gains = edits?.gains.map(g => ({ ...g, start: Math.max(0, g.start - origin), end: Math.min(length, g.end - origin) }))
    .filter(g => g.end > g.start);
  return { repair: { ...options, start, end, section: { start: origin, end: stem.end } }, edits: edits && { clips, gains } };
}

export function repairChannels(options) {
  const mode = options.repair?.mode;
  const label = { restore: 'Restore', preserve: 'Preserve', regenerate: 'Regenerate' }[mode];
  return [
    ...(!options.parentId ? [{ key: 'original', label: 'Original', node: '11' }] : []),
    { key: 'repair', label: `Dialogue · ${label}`, node: '10' },
  ];
}

export function repairGraph(options) {
  const r = options.repair;
  if (!r || !['restore', 'preserve', 'regenerate'].includes(r.mode) || !Number.isFinite(r.start) ||
      !Number.isFinite(r.end) || r.start < 0 || r.end > 864000 || r.end - r.start < .25 ||
      !Number.isFinite(r.strength) || r.strength < .01 || r.strength > 1 ||
      typeof r.isolate !== 'boolean' || typeof r.autoRegions !== 'boolean' || options.chunkRange || options.range) {
    throw Error('Choose a valid Dialogue Repair range and strength.');
  }
  if (r.section && (!options.parentId || !Number.isFinite(r.section.start) || !Number.isFinite(r.section.end) ||
      r.section.start < 0 || r.section.end > 864000 || r.end > r.section.end - r.section.start + .001)) {
    throw Error('Invalid repair section.');
  }
  const h3 = r.mode === 'regenerate';
  if (h3 && (r.end - r.start > 15 || typeof r.words !== 'string' || !r.words.trim() || r.words.length > 1000)) {
    throw Error('H3 needs a transcript and a selection up to 15 seconds.');
  }
  const graph = {
    '1': { class_type: 'LoadAudio', inputs: { audio: '' } },
    '2': { class_type: 'StemStudioDialogueRepair', inputs: {
      audio: ['1', 0], mode: r.mode, start: r.start, end: r.end, strength: r.strength,
      isolate: r.isolate, auto_regions: r.autoRegions,
      ...(h3 ? { video: ['6', 0], video_offset: r.section?.start ?? 0, words: r.words.trim(), keep_voice: r.keepVoice !== false, keep_timing: r.keepTiming !== false } : {}),
    } },
    '10': { class_type: 'SaveAudio', inputs: { audio: ['2', 0], filename_prefix: 'StemStudio/repair' } },
  };
  if (!options.parentId) graph['11'] = { class_type: 'SaveAudio', inputs: { audio: ['1', 0], filename_prefix: 'StemStudio/original' } };
  if (h3) graph['6'] = { class_type: 'LoadVideo', inputs: { file: '' } };
  return graph;
}

// Audition one take in context, keeping other instruments, mixer settings and transport position.
export function compareRepair(mix, stems, parentId, takeId) {
  const family = new Set([parentId]);
  // Include siblings and ancestors when the user repairs an earlier repair.
  const repairs = stems.filter(s => s.kind === 'repair' && s.parentId);
  let count;
  do {
    count = family.size;
    for (const s of repairs) if (family.has(s.parentId) || family.has(s.id)) {
      family.add(s.id); family.add(s.parentId);
    }
  } while (count !== family.size);
  if (!family.has(takeId) || !mix[takeId] || !mix[parentId]) return mix;
  const next = { ...mix };
  const solo = Object.values(mix).some(item => item.solo);
  for (const id of family) {
    if (!mix[id]) continue;
    next[id] = { ...mix[id], mute: id !== takeId, solo: solo && id === takeId, ...(solo ? { restoreMute: id !== takeId } : {}) };
  }
  return next;
}
