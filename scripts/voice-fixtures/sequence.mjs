import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

// Test fixture only: preserve each speech sample, with explicit zero-valued gaps.
export function sequence(input, { rounds = 3, gapSeconds = 25, tailSeconds = 15 } = {}) {
  if (
    !Number.isSafeInteger(rounds) ||
    rounds < 1 ||
    rounds > 3 ||
    !Number.isSafeInteger(gapSeconds) ||
    gapSeconds < 0 ||
    gapSeconds > 100 ||
    !Number.isSafeInteger(tailSeconds) ||
    tailSeconds < 0 ||
    tailSeconds > 100
  )
    throw new Error('TEST_INVALID_SEQUENCE');
  if (input.toString('ascii', 0, 4) !== 'RIFF' || input.toString('ascii', 8, 12) !== 'WAVE')
    throw new Error('TEST_INVALID_WAV');
  let format;
  let speech;
  for (let offset = 12; offset + 8 <= input.length;) {
    const name = input.toString('ascii', offset, offset + 4);
    const declaredLength = input.readUInt32LE(offset + 4);
    // FFmpeg's existing pipe-output WAV marks RIFF and final data as unknown length.
    const streaming =
      input.readUInt32LE(4) === 0xffffffff && name === 'data' && declaredLength === 0xffffffff;
    const length = streaming ? input.length - offset - 8 : declaredLength;
    if (offset + 8 + length > input.length) throw new Error('TEST_TRUNCATED_WAV');
    if (name === 'fmt ') format = input.subarray(offset + 8, offset + 8 + length);
    if (name === 'data') speech = input.subarray(offset + 8, offset + 8 + length);
    offset += 8 + length + (length % 2);
  }
  if (
    !format ||
    !speech ||
    format.length < 16 ||
    format.readUInt16LE(0) !== 1 ||
    format.readUInt16LE(2) !== 1 ||
    format.readUInt16LE(14) !== 16 ||
    format.readUInt16LE(12) !== 2 ||
    speech.length === 0 ||
    speech.length % 2
  )
    throw new Error('TEST_PCM16_MONO_REQUIRED');
  const rate = format.readUInt32LE(4);
  if (!rate || format.readUInt32LE(8) !== rate * 2) throw new Error('TEST_INVALID_SAMPLE_RATE');
  const lead = Buffer.alloc(rate * 2 * 2);
  const gap = Buffer.alloc(rate * 2 * gapSeconds);
  const tail = Buffer.alloc(rate * 2 * tailSeconds);
  const parts = [lead];
  for (let index = 0; index < rounds; index++) {
    if (index > 0) parts.push(gap);
    parts.push(speech);
  }
  const data = Buffer.concat([...parts, tail]);
  const header = Buffer.alloc(44);
  header.write('RIFF');
  header.writeUInt32LE(data.length + 36, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  format.copy(header, 20, 0, 16);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  const duration = speech.length / (rate * 2);
  return {
    bytes: Buffer.concat([header, data]),
    manifest: {
      sample_rate: rate,
      source_sha256: createHash('sha256').update(input).digest('hex'),
      duration_seconds: data.length / (rate * 2),
      source_streaming_header: input.readUInt32LE(4) === 0xffffffff,
      speech: Array.from({ length: rounds }, (_, index) => ({
        round: index + 1,
        start_seconds: 2 + index * (duration + gapSeconds),
        end_seconds: 2 + index * (duration + gapSeconds) + duration,
      })),
      gap_seconds: gapSeconds,
      tail_seconds: tailSeconds,
    },
  };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const result = sequence(readFileSync(new URL('./input.wav', import.meta.url)));
  result.manifest.sha256 = createHash('sha256').update(result.bytes).digest('hex');
  writeFileSync(new URL('./sequence.wav', import.meta.url), result.bytes);
  writeFileSync(
    new URL('./sequence.json', import.meta.url),
    JSON.stringify(result.manifest, null, 2),
  );
  console.log(JSON.stringify(result.manifest));
}
