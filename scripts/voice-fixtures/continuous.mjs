import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { sequence } from './sequence.mjs';

const result = sequence(readFileSync(new URL('./long.wav', import.meta.url)), {
  rounds: 2,
  gapSeconds: 100,
  tailSeconds: 100,
});
result.manifest.sha256 = createHash('sha256').update(result.bytes).digest('hex');
writeFileSync(
  new URL('./continuous.wav', import.meta.url),
  result.bytes,
);
writeFileSync(
  new URL('./continuous.json', import.meta.url),
  JSON.stringify(result.manifest, null, 2),
);
console.log(JSON.stringify(result.manifest));
