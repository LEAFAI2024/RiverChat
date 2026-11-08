const assert = require('node:assert/strict');
const os = require('node:os');
const { mkdtemp, mkdir, writeFile, rm } = require('node:fs/promises');
const ts = require('typescript');

async function main() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const sources = JSON.parse(input);
  const cache = new Map();
  const load = (name) => {
    if (cache.has(name)) return cache.get(name).exports;
    const module = { exports: {} };
    cache.set(name, module);
    const compiled = ts.transpileModule(sources[name], {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;
    const localRequire = (id) => (id.startsWith('./') ? load(id.slice(2)) : require(id));
    new Function('require', 'module', 'exports', compiled)(localRequire, module, module.exports);
    return module.exports;
  };
  const { createDraftLocalOpener } = load('draftLocal');
  const { createDraftStorageReader } = load('draftStorage');
  const dir = await mkdtemp(`${os.tmpdir()}/leaf-email-storage-`);
  const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const scope = { tenantId: 'tenant', userId, projectId: 'project', conversationId: 'chat' };
  const ref = { fileId: 'file', version: 'v1' };
  const metadata = {
    ...ref,
    filename: 'file.txt',
    contentType: 'text/plain',
    bytes: 3,
    storage: { source: 'local', filepath: `/uploads/${userId}/file.txt` },
  };
  let allowed = true;
  let openCount = 0;
  const localOpener = createDraftLocalOpener({ uploads: dir, images: dir });
  const openStorage = async (...args) => {
    openCount++;
    return localOpener(...args);
  };
  const deps = {
    lookup: async (owner) => (owner.userId === userId ? metadata : null),
    authorizeProject: async () => allowed,
    openStorage,
  };
  try {
    await mkdir(`${dir}/${userId}`);
    await writeFile(`${dir}/${userId}/file.txt`, 'abc');
    const read = createDraftStorageReader(deps);
    assert.equal((await read(scope, ref, 3)).content.toString(), 'abc');
    await assert.rejects(
      () => read({ ...scope, userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' }, ref, 3),
      /EMAIL_DRAFT_FILE_DENIED/,
    );
    assert.equal(openCount, 1);
    const revokeDuringOpen = createDraftStorageReader({
      ...deps,
      openStorage: async (...args) => {
        const stream = await openStorage(...args);
        allowed = false;
        return stream;
      },
    });
    await assert.rejects(() => revokeDuringOpen(scope, ref, 3), /EMAIL_DRAFT_FILE_DENIED/);
    assert.equal(openCount, 2);
    process.stdout.write('draftStorage Linux integration checks passed\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

main().catch((error) => {
  process.stderr.write(`draftStorage Linux integration checks failed: ${error.stack}\n`);
  process.exitCode = 1;
});
