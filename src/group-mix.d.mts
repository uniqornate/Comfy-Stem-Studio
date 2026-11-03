import type { Stem, ChannelGroup } from './types';
export type GroupMix = Record<string, { mute: boolean; solo: boolean; level: number; pan?: number }>;
export type ChannelMix = Record<string, { mute: boolean; solo: boolean; level: number; pan?: number; restoreMute?: boolean }>;
export function clearChannelSolos<T extends ChannelMix>(mix: T): T;
export function clearGroupSolos<T extends GroupMix>(mix: T): T;
export function toggleGroupSolo<T extends GroupMix>(mix: T, id: string, additive?: boolean): T;
export function resolveMix<T extends ChannelMix>(mix: T, stems: Stem[], groups?: ChannelGroup[], groupMix?: GroupMix, masterLevel?: number): T;
