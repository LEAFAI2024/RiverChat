import { tmpdir } from 'node:os';
import fs from 'node:fs/promises';
import { resolve } from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { parseFilexDocument } from './document';

it('parses an actual DOCX with the existing document parser and removes its temporary copy', async () => {
  const before = (await readdir(tmpdir())).filter((name) => name.startsWith('riverchat-filex-'));
  const bytes = await readFile(resolve(__dirname, '../../files/documents/sample.docx'));
  const text = await parseFilexDocument({
    bytes,
    name: 'sample.docx',
    mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  });
  expect(text.trim().length).toBeGreaterThan(0);
  const after = (await readdir(tmpdir())).filter((name) => name.startsWith('riverchat-filex-'));
  expect(after.sort()).toEqual(before.sort());
});

it('rejects unsupported bytes instead of reporting a successful empty document', async () => {
  await expect(
    parseFilexDocument({ bytes: Buffer.from('test'), name: 'image.png', mime: 'image/png' }),
  ).rejects.toMatchObject({ code: 'FILEX_DOCUMENT_TYPE_UNSUPPORTED' });
});

it('cleans a partially written document after a disk write failure', async () => {
  const before = (await readdir(tmpdir())).filter((name) => name.startsWith('riverchat-filex-'));
  const actualOpen = fs.open;
  const spy = jest.spyOn(fs, 'open').mockImplementation(async (path, flags, mode) => {
    const handle = await actualOpen(path, flags, mode);
    jest.spyOn(handle, 'writeFile').mockImplementation(async () => {
      await handle.write(Buffer.from('partial private document'));
      throw new Error('ENOSPC');
    });
    return handle;
  });
  try {
    await expect(
      parseFilexDocument({ bytes: Buffer.from('test'), name: 'test.pdf', mime: 'application/pdf' }),
    ).rejects.toThrow('ENOSPC');
    const after = (await readdir(tmpdir())).filter((name) => name.startsWith('riverchat-filex-'));
    expect(after.sort()).toEqual(before.sort());
  } finally {
    spy.mockRestore();
  }
});
