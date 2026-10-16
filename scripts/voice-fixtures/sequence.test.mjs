import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sequence } from './sequence.mjs';

test('three intact copies with zero gaps and no sample-rate change', () => {
  const input = readFileSync(new URL('./input.wav', import.meta.url));
  const result = sequence(input);
  const rate = result.manifest.sample_rate;
  // Verify the actual fixture's data chunk, not a synthesized speech substitute.
  let speech;
  for (let offset = 12; offset + 8 <= input.length;) {
    const declared = input.readUInt32LE(offset + 4);
    const size = declared === 0xffffffff ? input.length - offset - 8 : declared;
    if (input.toString('ascii', offset, offset + 4) === 'data')
      speech = input.subarray(offset + 8, offset + 8 + size);
    offset += 8 + size + (size % 2);
  }
  assert.ok(speech);
  const data = result.bytes.subarray(44);
  let previous = 0;
  for (const item of result.manifest.speech) {
    const start = Math.round(item.start_seconds * rate) * 2;
    assert.ok(data.subarray(previous, start).every((value) => value === 0));
    assert.deepEqual(data.subarray(start, start + speech.length), speech);
    previous = start + speech.length;
  }
  assert.ok(data.subarray(previous).every((value) => value === 0));
  assert.equal(result.bytes.readUInt32LE(24), rate);
});

test('missing and truncated inputs fail rather than substitute speech', () => {
  assert.throws(() => sequence(Buffer.alloc(0)), /TEST_INVALID_WAV/);
  const input = readFileSync(new URL('./input.wav', import.meta.url));
  assert.throws(() => sequence(input.subarray(0, input.length - 1)), /TEST_PCM16_MONO_REQUIRED/);
  const declared = Buffer.from(input);
  declared.writeUInt32LE(input.length - 8, 4);
  assert.throws(() => sequence(declared), /TEST_TRUNCATED_WAV/);
});

test('two long questions preserve speech bytes on one continuous timeline', () => {
  const input = readFileSync(new URL('./long.wav', import.meta.url));
  const original = sequence(input);
  const result = sequence(input, { rounds: 2, gapSeconds: 100, tailSeconds: 100 });
  const rate = result.manifest.sample_rate;
  const originalStart = Math.round(original.manifest.speech[0].start_seconds * rate) * 2;
  const originalEnd = Math.round(original.manifest.speech[0].end_seconds * rate) * 2;
  const speech = original.bytes.subarray(44 + originalStart, 44 + originalEnd);
  const data = result.bytes.subarray(44);
  assert.equal(result.manifest.speech.length, 2);
  assert.equal(result.manifest.gap_seconds, 100);
  assert.equal(result.manifest.tail_seconds, 100);
  let previous = 0;
  for (const item of result.manifest.speech) {
    const start = Math.round(item.start_seconds * rate) * 2;
    assert.ok(data.subarray(previous, start).every((value) => value === 0));
    assert.deepEqual(data.subarray(start, start + speech.length), speech);
    previous = start + speech.length;
  }
  assert.ok(data.subarray(previous).every((value) => value === 0));
  assert.equal(result.bytes.readUInt32LE(24), rate);
});

test('invalid continuous fixture settings fail before allocating audio', () => {
  const input = readFileSync(new URL('./long.wav', import.meta.url));
  for (const options of [
    { rounds: 0 },
    { rounds: 4 },
    { gapSeconds: -1 },
    { gapSeconds: 101 },
    { tailSeconds: NaN },
  ])
    assert.throws(() => sequence(input, options), /TEST_INVALID_SEQUENCE/);
});
