import { arrangeRows } from './channel-groups.mjs';

const clamp = (value, min, max) => Math.max(min, Math.min(max, value));

export function clearChannelSolos(mix) {
  if (!Object.values(mix).some(entry => entry.solo)) return mix;
  return Object.fromEntries(Object.entries(mix).map(([id, { restoreMute, ...entry }]) => [id, { ...entry, mute: restoreMute ?? entry.mute, solo: false }]));
}

export function clearGroupSolos(groupMix) {
  if (!Object.values(groupMix).some(entry => entry.solo)) return groupMix;
  return Object.fromEntries(Object.entries(groupMix).map(([id, entry]) => [id, { ...entry, solo: false }]));
}

export function toggleGroupSolo(groupMix, id, additive = false) {
  const next = groupMix[id] || { mute: false, solo: false, level: 1, pan: 0 };
  if (next.solo) return { ...groupMix, [id]: { ...next, solo: false } };
  return { ...(additive ? groupMix : clearGroupSolos(groupMix)), [id]: { ...next, solo: true } };
}

// A group is a bus control. Child fader, mute and pan settings stay editable and are never overwritten.
// Flatten the bus settings before playback and export so both paths use exactly the same mix.
export function resolveMix(mix, stems, groups = [], groupMix = {}, masterLevel = 1) {
  const owner = new Map(arrangeRows(stems, groups, new Set()).filter(row => row.stem && row.groupId).map(row => [row.stem.id, row.groupId]));
  const anyGroupSolo = groups.some(group => groupMix[group.id]?.solo);
  const master = clamp(Number.isFinite(masterLevel) ? masterLevel : 1, 0, 1);
  return Object.fromEntries(Object.entries(mix).map(([id, channel]) => {
    const group = groupMix[owner.get(id)] || {};
    const mute = !!channel.mute || !!group.mute || (anyGroupSolo && !group.solo);
    const solo = anyGroupSolo ? !!group.solo && !mute : !!channel.solo;
    return [id, { ...channel, mute, solo, level: clamp((channel.level ?? 1) * (group.level ?? 1) * master, 0, 1), pan: clamp((channel.pan ?? 0) + (group.pan ?? 0), -1, 1) }];
  }));
}
