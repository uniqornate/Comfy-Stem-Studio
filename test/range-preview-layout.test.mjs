import test from 'node:test';
import assert from 'node:assert/strict';
import { placePreviewCards } from '../src/range-preview-layout.mjs';

test('nearby frame cards stay ordered with a gap', () => {
  for (const [startTime, endTime] of [[0.45, 0.46], [0.01, 0.02], [0.98, 0.99], [0.5, 0.5]]) {
    const result = placePreviewCards(startTime, endTime, 560);
    assert.ok(result.end - result.start >= result.cardWidth + 12 - 1e-6);
    assert.ok(result.start - result.cardWidth / 2 >= -1e-6);
    assert.ok(result.end + result.cardWidth / 2 <= 560 + 1e-6);
  }
});

test('distant cards follow their own range handles', () => {
  const result = placePreviewCards(0.2, 0.8, 500);
  assert.equal(result.start, 100);
  assert.equal(result.end, 400);
});

test('narrow containers shrink cards to preserve their gap', () => {
  const result = placePreviewCards(0.5, 0.5, 180);
  assert.ok(result.end - result.start >= result.cardWidth + 12 - 1e-6);
  assert.ok(result.start >= result.cardWidth / 2 - 1e-6);
  assert.ok(result.end <= 180 - result.cardWidth / 2 + 1e-6);
});
