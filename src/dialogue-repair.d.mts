import type { Stem, RepairOptions, SeparationOptions } from './types';
export function repairSection(stem: Stem, edits: SeparationOptions['edits'], options: RepairOptions): Pick<SeparationOptions, 'edits' | 'repair'>;
export function compareRepair<T extends {mute: boolean; solo: boolean; level: number}>(mix: Record<string, T>, stems: Stem[], parentId: string, takeId: string): Record<string, T>;
