import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const root = path.resolve(import.meta.dirname, '../..');
const deps = process.env.CHAT_QA_DEPS;
const virtual = process.env.CHAT_QA_VIRTUAL;
const outDir = process.env.CHAT_QA_OUT;
if (![deps, virtual, outDir].every((value) => value && path.isAbsolute(value)))
  throw new Error('Absolute CHAT_QA_DEPS, CHAT_QA_VIRTUAL, CHAT_QA_OUT are required');
const require = createRequire(path.join(deps, 'package.json'));
const { build } = await import(pathToFileURL(path.join(deps, 'vite/dist/node/index.js')).href);
const fixture = path.join(root, 'e2e/chat-cache');
const source = path.join(root, 'client/src');
const replacements = {
  '/components/Chat/Messages/Thread/Row': 'row.tsx',
  '/components/Chat/Messages/PendingTurn': 'empty.tsx',
  '/components/Chat/Messages/MultiMessage': 'empty.tsx',
  '/components/Chat/Messages/Content/Parts/PendingSteers': 'empty.tsx',
  '/components/Chat/Messages/MessageNav': 'empty.tsx',
  '/components/Chat/Messages/ScrollButton': 'bottom.tsx',
};
const aliases = [
  { find: /^~\/Providers$/, replacement: path.join(fixture, 'host.tsx') },
  { find: /^~\/Providers\/MessagePartsHostContext$/, replacement: path.join(fixture, 'host.tsx') },
  {
    find: /^~\/components\/Chat\/Subagents\/surface$/,
    replacement: path.join(fixture, 'host.tsx'),
  },
  { find: /^~\/hooks$/, replacement: path.join(fixture, 'host.tsx') },
  { find: /^~\/hooks\/Messages$/, replacement: path.join(fixture, 'mount.ts') },
  { find: /^~\/utils$/, replacement: path.join(fixture, 'utils.ts') },
  { find: /^@librechat\/chat\/react$/, replacement: path.join(fixture, 'host.tsx') },
  { find: /^@librechat\/client$/, replacement: path.join(fixture, 'host.tsx') },
  { find: /^librechat-data-provider$/, replacement: path.join(fixture, 'transport.ts') },
  {
    find: /^@tanstack\/react-virtual$/,
    replacement: path.join(virtual, 'react-virtual/dist/esm/index.js'),
  },
  {
    find: /^@tanstack\/virtual-core$/,
    replacement: path.join(virtual, 'virtual-core/dist/esm/index.js'),
  },
  { find: /^react-router\/dom$/, replacement: require.resolve('react-router/dom') },
  ...[
    'react',
    'react-dom',
    'jotai',
    '@tanstack/react-query',
    '@tanstack/query-core',
    'react-router-dom',
    'react-router',
    'zod',
  ].map((id) => ({ find: id, replacement: path.dirname(require.resolve(`${id}/package.json`)) })),
  { find: /^~\/(.*)/, replacement: `${source}/$1` },
];
await build({
  configFile: false,
  root: fixture,
  resolve: { alias: aliases },
  esbuild: { jsx: 'automatic' },
  plugins: [
    {
      name: 'explicit-test-row-boundaries',
      enforce: 'pre',
      resolveId(id, importer) {
        if (
          !id.startsWith('.') &&
          !id.startsWith('/') &&
          !path.isAbsolute(id) &&
          !id.startsWith('\0') &&
          !id.startsWith('~') &&
          !id.startsWith('vite/')
        ) {
          return require.resolve(id);
        }
        if (!importer || !id.startsWith('.')) return;
        const resolved = path.resolve(path.dirname(importer), id).replaceAll('\\', '/');
        for (const [suffix, file] of Object.entries(replacements))
          if (resolved.endsWith(suffix)) return path.join(fixture, file);
      },
    },
  ],
  build: { outDir, emptyOutDir: false, sourcemap: true, minify: false },
});
