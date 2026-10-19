import { test } from 'node:test';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { strict as assert } from 'node:assert';
import { mkdtempSync, mkdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { designMetadataIsFresh } from './static-checks.mts';

const tokenCss = ':root { --surface-primary: #fff; }\n';

function fixture(t: { after(callback: () => void): void }): string {
  const root = mkdtempSync(join(tmpdir(), 'librechat-static-checks-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));

  const packageRoot = join(root, 'packages/client');
  const sourceTheme = join(packageRoot, 'src/theme');
  const dist = join(packageRoot, 'dist');
  mkdirSync(sourceTheme, { recursive: true });
  mkdirSync(dist, { recursive: true });

  writeFileSync(
    join(packageRoot, 'package.json'),
    JSON.stringify({
      main: 'dist/index.cjs',
      module: 'dist/index.mjs',
      types: './dist/index.d.cts',
      exports: {
        '.': {
          import: { types: './dist/index.d.mts', default: './dist/index.mjs' },
          require: { types: './dist/index.d.cts', default: './dist/index.cjs' },
        },
        './theme.css': './dist/tokens.css',
        './style.css': './dist/style.css',
      },
    }),
  );
  for (const file of [
    join(root, 'package.json'),
    join(root, 'package-lock.json'),
    join(packageRoot, 'tsdown.config.mjs'),
    join(packageRoot, 'tsconfig.json'),
  ]) {
    writeFileSync(file, '{}\n');
  }

  const source = join(sourceTheme, 'tokens.css');
  writeFileSync(source, tokenCss);
  writeFileSync(join(dist, 'tokens.css'), tokenCss);
  for (const file of ['index.cjs', 'index.mjs', 'index.d.cts', 'index.d.mts', 'style.css']) {
    writeFileSync(join(dist, file), 'generated bundle output\n');
  }

  const sourceTime = Date.now() - 120_000;
  const buildTime = Date.now() - 60_000;
  const setTime = (path: string, time: number): void => {
    utimesSync(path, time / 1000, time / 1000);
  };
  for (const file of [
    join(root, 'package.json'),
    join(root, 'package-lock.json'),
    join(packageRoot, 'package.json'),
    join(packageRoot, 'tsdown.config.mjs'),
    join(packageRoot, 'tsconfig.json'),
    source,
    join(dist, 'tokens.css'),
  ]) {
    setTime(file, sourceTime);
  }
  setTime(join(packageRoot, 'src'), sourceTime);
  setTime(sourceTheme, sourceTime);
  for (const file of ['index.cjs', 'index.mjs', 'index.d.cts', 'index.d.mts', 'style.css']) {
    setTime(join(dist, file), buildTime);
  }

  return resolve(root);
}

test('accepts verbatim copied token CSS when its preserved source mtime is older', (t) => {
  const root = fixture(t);
  const source = join(root, 'packages/client/src/theme/tokens.css');
  const output = join(root, 'packages/client/dist/tokens.css');

  assert.equal(statSync(output).mtimeMs, statSync(source).mtimeMs);
  assert.ok(
    statSync(output).mtimeMs < statSync(join(root, 'packages/client/dist/index.mjs')).mtimeMs,
  );
  assert.equal(designMetadataIsFresh(root), true);
});

test('rejects copied token CSS whose contents differ from its source', (t) => {
  const root = fixture(t);
  const output = join(root, 'packages/client/dist/tokens.css');
  writeFileSync(output, `${tokenCss}/* stale copy */\n`);

  assert.equal(designMetadataIsFresh(root), false);
});

test('still rejects an old generated bundle entry', (t) => {
  const root = fixture(t);
  const output = join(root, 'packages/client/dist/index.mjs');
  const staleTime = Date.now() - 180_000;
  utimesSync(output, staleTime / 1000, staleTime / 1000);

  assert.equal(designMetadataIsFresh(root), false);
});
