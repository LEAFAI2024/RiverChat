import { tmpdir } from 'node:os';
import { join } from 'node:path';
import fs from 'node:fs/promises';
import { Readable } from 'node:stream';
import { documentParserMimeTypes } from 'librechat-data-provider';
import type { FilexDocumentParser } from './tools';
import { parseDocument } from '~/files/documents/crud';
import { FilexAccessError } from '../filex';

/** Adapt the existing document parser without storing FileX documents as chat uploads. */
export const parseFilexDocument: FilexDocumentParser = async ({ bytes, name, mime }) => {
  if (!documentParserMimeTypes.some((pattern) => pattern.test(mime)))
    throw new FilexAccessError('FILEX_DOCUMENT_TYPE_UNSUPPORTED', 409);
  const directory = await fs.mkdtemp(join(tmpdir(), 'riverchat-filex-'));
  const path = join(directory, 'document');
  let owned = false;
  try {
    const file = await fs.open(path, 'wx', 0o600);
    owned = true;
    try {
      await file.writeFile(bytes);
    } finally {
      await file.close();
    }
    const result = await parseDocument({
      file: {
        fieldname: 'document',
        originalname: name,
        encoding: 'binary',
        mimetype: mime,
        size: bytes.length,
        destination: directory,
        filename: 'document',
        path,
        buffer: bytes,
        stream: Readable.from(bytes),
      },
    });
    if (!result.text?.trim()) throw new FilexAccessError('FILEX_DOCUMENT_TEXT_MISSING', 409);
    return result.text;
  } finally {
    if (owned) await fs.unlink(path);
    await fs.rmdir(directory);
  }
};
