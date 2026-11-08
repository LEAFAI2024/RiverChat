import assert from 'node:assert/strict';
import os from 'node:os';
import { execFileSync } from 'node:child_process';
import {
  mkdtemp,
  mkdir,
  writeFile,
  symlink,
  link,
  unlink,
  rm,
  readdir,
  chmod,
} from 'node:fs/promises';

/** Run with the candidate opener on Linux; all data is created under a fresh temporary directory. */
export async function verifyDraftLocal(createOpener) {
  const dir = await mkdtemp(`${os.tmpdir()}/leaf-email-local-`);
  const userId = 'aaaaaaaaaaaaaaaaaaaaaaaa';
  const owner = `${dir}/${userId}`;
  const secret = `${dir}/outside`;
  const file = `${owner}/file.txt`;
  const scope = { userId };
  const source = { source: 'local', filepath: `/uploads/${userId}/file.txt` };
  const read = createOpener({ uploads: dir, images: dir });
  try {
    const descriptorsBefore = (await readdir('/proc/self/fd')).length;
    await mkdir(owner);
    await writeFile(file, 'abc');
    await writeFile(secret, 'xyz');
    const stream = await read(scope, source);
    let bytes = '';
    for await (const chunk of stream) bytes += chunk.toString();
    assert.equal(bytes, 'abc');
    await chmod(owner, 0o777);
    await assert.rejects(() => read(scope, source), /EMAIL_DRAFT_FILE_DENIED/);
    await chmod(owner, 0o755);
    await chmod(dir, 0o777);
    await assert.rejects(() => read(scope, source), /EMAIL_DRAFT_FILE_DENIED/);
    await chmod(dir, 0o700);
    await assert.rejects(() => read({ userId: 'bbbbbbbbbbbbbbbbbbbbbbbb' }, source));
    await assert.rejects(() => read(scope, { ...source, storageKey: secret }));
    await assert.rejects(() => read(scope, { ...source, filepath: '/etc/passwd' }));
    await unlink(file);
    await symlink(secret, file);
    await assert.rejects(() => read(scope, source));
    await unlink(file);
    await link(secret, file);
    await assert.rejects(() => read(scope, source));
    await unlink(file);
    execFileSync('mkfifo', [file]);
    await assert.rejects(() => read(scope, source));
    await unlink(file);
    await rm(owner, { recursive: true });
    await symlink(dir, owner);
    await assert.rejects(() => read(scope, source));
    const abort = new AbortController();
    abort.abort();
    await assert.rejects(() => read(scope, source, abort.signal), /EMAIL_DRAFT_CANCELLED/);
    assert.equal((await readdir('/proc/self/fd')).length, descriptorsBefore);
    process.stdout.write('draftLocal Linux checks passed\n');
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}
