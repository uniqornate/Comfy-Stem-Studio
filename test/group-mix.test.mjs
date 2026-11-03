import test from 'node:test';
import assert from 'node:assert/strict';
import { clearChannelSolos, resolveMix, toggleGroupSolo } from '../src/group-mix.mjs';

const stems = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
const groups = [{ id: 'g', name: 'Brush', members: ['a', 'b'] }];
const mix = { a: { mute: false, solo: false, level: .8, pan: -.25 }, b: { mute: true, solo: false, level: .5, pan: 0 }, c: { mute: false, solo: false, level: 1, pan: 0 } };

test('group bus affects members without changing their stored channel mix', () => {
  const result = resolveMix(mix, stems, groups, { g: { mute: false, solo: false, level: .5, pan: .5 } }, .5);
  assert.equal(result.a.level, .2);
  assert.equal(result.a.pan, .25);
  assert.equal(result.b.mute, true);
  assert.equal(result.c.level, .5);
  assert.deepEqual(mix.a, { mute: false, solo: false, level: .8, pan: -.25 });
});

test('group solo silences outsiders and group mute silences members', () => {
  const solo = resolveMix(mix, stems, groups, { g: { mute: false, solo: true, level: 1 } });
  assert.equal(solo.a.solo, true);
  assert.equal(solo.c.mute, true);
  const muted = resolveMix(mix, stems, groups, { g: { mute: true, solo: false, level: 1 } });
  assert.equal(muted.a.mute, true);
  assert.equal(muted.c.mute, false);
});

test('group bus also reaches extracted detail children', () => {
  const detail = { id: 'step', parentId: 'a' };
  const source = { ...mix, step: { mute: false, solo: false, level: .6, pan: 0 } };
  const result = resolveMix(source, [...stems, detail], groups, { g: { mute: false, solo: false, level: .5, pan: 0 } });
  assert.equal(result.step.level, .3);
});

test('solo helpers restore independent child mute and allow additive groups', () => {
  const channel = clearChannelSolos({ a: { mute: false, solo: true, restoreMute: true, level: 1 } });
  assert.deepEqual(channel.a, { mute: true, solo: false, level: 1 });
  const first = toggleGroupSolo({}, 'g');
  const both = toggleGroupSolo(first, 'h', true);
  assert.equal(both.g.solo, true);
  assert.equal(both.h.solo, true);
  assert.equal(toggleGroupSolo(both, 'g').g.solo, false);
});
