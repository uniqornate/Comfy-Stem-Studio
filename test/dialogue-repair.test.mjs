import test from 'node:test';
import assert from 'node:assert/strict';
import { stemWorkflow } from '../electron/separation.mjs';
import { compareRepair, repairChannels, repairSection } from '../src/dialogue-repair.mjs';
import { initialMix } from '../src/detail-groups.mjs';

const options = { mode: 'repair', outputPrefix: 'StemStudio/project/job', repair: {
  start: 1, end: 4.5, mode: 'restore', strength: 1, autoRegions: true, isolate: true,
} };

test('repairing the source keeps a full original and a repaired take under the same project', () => {
  const graph = stemWorkflow(options);
  assert.deepEqual(repairChannels(options).map(c => c.node), ['11', '10']);
  assert.deepEqual(graph['11'].inputs.audio, ['1', 0]);
  assert.deepEqual(graph['10'].inputs.audio, ['2', 0]);
  assert.equal(graph['10'].inputs.filename_prefix, 'StemStudio/project/job/repair');
  assert.equal(graph['2'].class_type, 'StemStudioDialogueRepair');
  assert.equal(graph['2'].inputs.isolate, true);
  assert.equal(graph['6'], undefined);
});

test('channel repair renders edits once and delegates the range to the full-track repair node', () => {
  const request = { ...options, parentId: 'p', edits: { clips: [{ start: 1, end: 3, offset: 1 }], gains: [] } };
  const graph = stemWorkflow(request);
  assert.deepEqual(repairChannels(request).map(c => c.node), ['10']);
  assert.equal(graph['7'].class_type, 'StemStudioEditAudio');
  assert.deepEqual(graph['2'].inputs.audio, ['7', 0]);
  assert.equal(graph['2'].inputs.start, 1);
  assert.equal(graph['11'], undefined);
  assert.throws(() => stemWorkflow({ ...request, range: { start: 1, end: 2 } }));
});

test('regeneration validates transcript and duration, and alone connects a video', () => {
  const repair = { ...options.repair, mode: 'regenerate', words: 'The noise?', keepVoice: false };
  const graph = stemWorkflow({ ...options, repair });
  assert.equal(graph['6'].class_type, 'LoadVideo');
  assert.equal(graph['2'].inputs.keep_voice, false);
  assert.equal(graph['2'].inputs.keep_timing, true);
  for (const change of [{ words: ' ' }, { end: 18 }, { start: -1 }, { end: 1 }, { mode: 'unknown' }, { strength: NaN }]) {
    assert.throws(() => stemWorkflow({ ...options, repair: { ...repair, ...change } }));
  }
});

test('section edits use local FLAC time and H3 keeps full video time', () => {
  const section = { start: 120, end: 180 };
  const edits = { clips: [{ start: 0, end: 60, offset: 120 }], gains: [{ start: 122, end: 125, db: 6 }] };
  const request = repairSection(section, edits, { ...options.repair, mode: 'regenerate', words: 'Yes.', start: 121, end: 126 });
  assert.equal(request.edits.clips[0].offset, 0);
  assert.equal(request.edits.gains[0].start, 2);
  const graph = stemWorkflow({ ...options, parentId: 'p', ...request });
  assert.equal(graph['2'].inputs.video_offset, 120);
  assert.equal(graph['2'].inputs.start, 1);
  assert.equal(graph['2'].inputs.end, 6);
  assert.throws(() => repairSection(section, edits, options.repair));
});

test('A/B keeps level, pan and other tracks, and switches off prior repaired versions', () => {
  const stems = [{ id: 'a' }, { id: 'b', kind: 'repair', parentId: 'a' }, { id: 'c', kind: 'repair', parentId: 'a' }, { id: 'fx' }];
  const mix = initialMix(stems, { a: { mute: false, solo: false, level: .7, pan: -.2 } });
  assert.equal(mix.b.mute, true);
  assert.equal(mix.b.pan, -.2);
  const second = compareRepair(compareRepair(mix, stems, 'a', 'b'), stems, 'a', 'c');
  assert.deepEqual([second.a.mute, second.b.mute, second.c.mute], [true, true, false]);
  assert.equal(second.c.level, .7);
  assert.equal(second.fx, mix.fx);
  assert.deepEqual(compareRepair(second, stems, 'a', 'a'), mix);
  assert.equal(mix.a.mute, false);
});
