import sharp from 'sharp';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID, createHash } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, symlink, link, realpath } from 'node:fs/promises';
import type { WhatsAppBinding } from './types';
import {
  readWhatsAppMediaRow,
  readWhatsAppMediaFile,
  classifyWhatsAppMediaProviderFailure,
  whatsappMediaFilename,
  whatsappMediaKeySchema,
  whatsappMediaMime,
} from './media';

describe('verified local WhatsApp media with real SQLite and files', () => {
  let directory: string;
  let database: DatabaseSync;
  let binding: WhatsAppBinding;
  let image: Buffer;
  const key = { chatId: '60123456789@s.whatsapp.net', messageId: 'source-image' };
  beforeEach(async () => {
    directory = await realpath(await mkdtemp(join(tmpdir(), 'whatsapp-media-local-')));
    database = new DatabaseSync(join(directory, 'wacli.db'));
    database.exec(`CREATE TABLE messages (
      chat_jid TEXT, msg_id TEXT, media_type TEXT, mime_type TEXT, filename TEXT, local_path TEXT,
      deleted_at INTEGER, payload_purged_at INTEGER, file_sha256 BLOB, file_length INTEGER);
      CREATE TABLE message_payload_purges(chat_jid TEXT,msg_id TEXT);`);
    database
      .prepare(
        'INSERT INTO messages(chat_jid,msg_id,media_type,mime_type,filename,local_path) VALUES(?,?,?,?,?,?)',
      )
      .run(key.chatId, key.messageId, 'image', 'image/jpeg', null, null);
    binding = {
      tenantId: 'test-tenant',
      riverUserId: 'test-owner',
      accountId: randomUUID(),
      label: 'Test',
      timeZone: 'Asia/Singapore',
      storePath: directory,
    };
    image = await sharp({ create: { width: 2, height: 2, channels: 3, background: '#ffffff' } })
      .jpeg()
      .toBuffer();
    database
      .prepare('UPDATE messages SET file_sha256=?,file_length=?')
      .run(createHash('sha256').update(image).digest(), image.length);
  });
  afterEach(async () => {
    database.close();
    await rm(directory, { recursive: true, force: true });
  });
  const setPath = (path: string) => database.prepare('UPDATE messages SET local_path=?').run(path);
  async function cache() {
    await mkdir(join(directory, 'media'));
    const path = join(directory, 'media', whatsappMediaFilename(key, 'image/jpeg'));
    await writeFile(path, image);
    setPath(path);
    return path;
  }
  test('serves real JPEG bytes from the verified local_path and hashes exact source keys', async () => {
    await cache();
    const row = readWhatsAppMediaRow(binding, key);
    expect(await readWhatsAppMediaFile(binding, row)).toEqual({ bytes: image, mime: 'image/jpeg' });
    expect(whatsappMediaFilename(key, 'image/jpeg')).toBe(
      createHash('sha256')
        .update(JSON.stringify([key.chatId, key.messageId]))
        .digest('hex') + '.jpg',
    );
    expect(whatsappMediaFilename({ ...key, messageId: '../source-image' }, 'image/jpeg')).toMatch(
      /^[a-f0-9]{64}\.jpg$/,
    );
  });
  test.each([
    'image/jpeg',
    'image/png',
    'image/webp',
    'image/gif',
    'audio/ogg',
    'audio/mpeg',
    'audio/mp4',
    'audio/wav',
    'video/mp4',
    'video/webm',
    'application/pdf',
    'application/msword',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    'application/vnd.ms-excel',
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    'application/vnd.ms-powerpoint',
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    'text/plain',
    'text/csv',
    'text/markdown',
  ])('accepts explicitly declared supported MIME %s', (mime) => {
    database.prepare('UPDATE messages SET mime_type=?').run(mime);
    expect(readWhatsAppMediaRow(binding, key).mime_type).toBe(mime);
  });
  test.each(['text/html', 'image/svg+xml', 'audio/mp3', '', 'image/jpeg; charset=utf-8'])(
    'rejects MIME %s without inventing a type',
    (mime) => {
      database.prepare('UPDATE messages SET mime_type=?').run(mime);
      expect(() => readWhatsAppMediaRow(binding, key)).toThrow('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
    },
  );
  test.each(['text/plain', 'text/csv', 'text/markdown'])(
    'accepts UTF-8 %s as download-only text, rejects binary evidence',
    async (mime) => {
      await mkdir(join(directory, 'media'));
      const path = join(directory, 'media', whatsappMediaFilename(key, mime));
      const bytes = Buffer.from('報價,100\n<script>not executed</script>');
      const set = async (value: Buffer) => {
        await writeFile(path, value);
        database
          .prepare(
            'UPDATE messages SET media_type=?,mime_type=?,local_path=?,file_sha256=?,file_length=?',
          )
          .run('document', mime, path, createHash('sha256').update(value).digest(), value.length);
      };
      await set(bytes);
      expect(await readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key))).toEqual({
        bytes,
        mime,
      });
      for (const invalid of [Buffer.from([0, 1, 2]), Buffer.from([255, 254])]) {
        await set(invalid);
        await expect(
          readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
        ).rejects.toThrow('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
      }
    },
  );
  test.each([
    {
      mime: 'application/octet-stream',
      filename: 'Leaf_IM.pem',
      extension: '.pem',
      bytes: Buffer.from('-----BEGIN CERTIFICATE-----\nAQID\n-----END CERTIFICATE-----\n'),
    },
    {
      mime: 'application/octet-stream',
      filename: 'Encrypted-key.pem',
      extension: '.pem',
      bytes: Buffer.from(
        '-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-256-CBC,0123456789ABCDEF\n\nAQIDBA==\n-----END RSA PRIVATE KEY-----\n',
      ),
    },
    {
      mime: 'application/x-putty-private-key',
      filename: 'Leaf_IM.ppk',
      extension: '.ppk',
      bytes: Buffer.from('PuTTY-User-Key-File-3: ssh-ed25519\nPrivate-Lines: 1\nAQID\n'),
    },
  ])(
    'accepts verified text key attachment $filename',
    async ({ mime, filename, extension, bytes }) => {
      await mkdir(join(directory, 'media'));
      const path = join(directory, 'media', whatsappMediaFilename(key, mime, filename));
      expect(path).toMatch(new RegExp(`\\${extension}$`));
      await writeFile(path, bytes);
      database
        .prepare(
          'UPDATE messages SET media_type=?,mime_type=?,filename=?,local_path=?,file_sha256=?,file_length=?',
        )
        .run(
          'document',
          mime,
          filename,
          path,
          createHash('sha256').update(bytes).digest(),
          bytes.length,
        );
      const row = readWhatsAppMediaRow(binding, key);
      expect(await readWhatsAppMediaFile(binding, row)).toEqual({ bytes, mime });
      expect(whatsappMediaFilename(key, mime, filename)).toMatch(
        new RegExp(`^[a-f0-9]{64}\\${extension}$`),
      );
    },
  );
  test.each([
    { mime: 'application/octet-stream', filename: 'Leaf_IM.pem', bytes: Buffer.from('plain text') },
    {
      mime: 'application/x-putty-private-key',
      filename: 'Leaf_IM.ppk',
      bytes: Buffer.from('not a PuTTY key'),
    },
  ])(
    'rejects unverified text type $mime with filename $filename',
    async ({ mime, filename, bytes }) => {
      await mkdir(join(directory, 'media'));
      const path = join(directory, 'media', whatsappMediaFilename(key, mime, filename));
      await writeFile(path, bytes);
      database
        .prepare(
          'UPDATE messages SET media_type=?,mime_type=?,filename=?,local_path=?,file_sha256=?,file_length=?',
        )
        .run(
          'document',
          mime,
          filename,
          path,
          createHash('sha256').update(bytes).digest(),
          bytes.length,
        );
      await expect(
        readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
      ).rejects.toThrow('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
    },
  );
  test.each([
    { mime: 'application/pdf', extension: '.pdf', signature: Buffer.from('%PDF-1.4\n') },
    {
      mime: 'application/msword',
      extension: '.doc',
      signature: Buffer.from([208, 207, 17, 224, 161, 177, 26, 225]),
    },
    {
      mime: 'application/vnd.ms-excel',
      extension: '.xls',
      signature: Buffer.from([208, 207, 17, 224, 161, 177, 26, 225]),
    },
    {
      mime: 'application/vnd.ms-powerpoint',
      extension: '.ppt',
      signature: Buffer.from([208, 207, 17, 224, 161, 177, 26, 225]),
    },
    {
      mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      extension: '.docx',
      signature: Buffer.from([80, 75, 3, 4]),
    },
    {
      mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      extension: '.xlsx',
      signature: Buffer.from([80, 75, 3, 4]),
    },
    {
      mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      extension: '.pptx',
      signature: Buffer.from([80, 75, 3, 4]),
    },
  ])(
    'checks document container evidence for $mime, retains integrity fences',
    async ({ mime, extension, signature }) => {
      // Explicit signature fixtures: this does not validate an entire Office document or scan macros.
      await mkdir(join(directory, 'media'));
      const filename = whatsappMediaFilename(key, mime);
      expect(filename).toMatch(new RegExp(`^[a-f0-9]{64}\\${extension}$`));
      const path = join(directory, 'media', filename);
      const bytes = Buffer.concat([signature, Buffer.from('signature test fixture')]);
      await writeFile(path, bytes);
      database
        .prepare(
          'UPDATE messages SET media_type=?,mime_type=?,local_path=?,file_sha256=?,file_length=?',
        )
        .run('document', mime, path, createHash('sha256').update(bytes).digest(), bytes.length);
      expect(await readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key))).toEqual({
        bytes,
        mime,
      });
      const substituted = Buffer.from(bytes);
      substituted[substituted.length - 1] ^= 1;
      await writeFile(path, substituted);
      await expect(
        readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
      ).rejects.toThrow('WHATSAPP_MEDIA_FILE_INVALID');
      const disguisedHtml = Buffer.from('<html>not a document</html>');
      await writeFile(path, disguisedHtml);
      database
        .prepare('UPDATE messages SET file_sha256=?,file_length=?')
        .run(createHash('sha256').update(disguisedHtml).digest(), disguisedHtml.length);
      await expect(
        readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
      ).rejects.toThrow('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
    },
  );
  test.each(['jpeg', 'png', 'webp', 'gif'] as const)(
    'verifies actual %s image signatures',
    async (format) => {
      const bytes = await sharp(image).toFormat(format).toBuffer();
      const mime = format === 'jpeg' ? 'image/jpeg' : `image/${format}`;
      await mkdir(join(directory, 'media'));
      const path = join(directory, 'media', whatsappMediaFilename(key, mime));
      await writeFile(path, bytes);
      database.prepare('UPDATE messages SET mime_type=?,local_path=?').run(mime, path);
      database
        .prepare('UPDATE messages SET file_sha256=?,file_length=?')
        .run(createHash('sha256').update(bytes).digest(), bytes.length);
      expect(
        (await readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key))).bytes,
      ).toEqual(bytes);
    },
  );
  test('returns the precise missing-cache code for absent paths and files', async () => {
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_NOT_DOWNLOADED');
    await cache();
    const path = readWhatsAppMediaRow(binding, key).local_path!;
    await rm(path);
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_NOT_DOWNLOADED');
  });
  test.each([
    'UPDATE messages SET deleted_at=1',
    'UPDATE messages SET payload_purged_at=1',
    'INSERT INTO message_payload_purges SELECT chat_jid,msg_id FROM messages',
    'DELETE FROM messages',
  ])('refuses retained files after live deletion or purge: %s', async (sql) => {
    await cache();
    database.exec(sql);
    expect(() => readWhatsAppMediaRow(binding, key)).toThrow('WHATSAPP_MESSAGE_NOT_FOUND');
  });
  test('does not guess local_media aliases or missing purge contracts', () => {
    database.exec('ALTER TABLE messages RENAME COLUMN local_path TO local_media');
    expect(() => readWhatsAppMediaRow(binding, key)).toThrow('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
    database.exec(
      'ALTER TABLE messages RENAME COLUMN local_media TO local_path; DROP TABLE message_payload_purges',
    );
    expect(() => readWhatsAppMediaRow(binding, key)).toThrow('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  });
  test('retains official Opus MIME evidence while returning a safe base type and extension', () => {
    const mime = 'audio/ogg; codecs=opus';
    database.prepare('UPDATE messages SET mime_type=?').run(mime);
    expect(readWhatsAppMediaRow(binding, key).mime_type).toBe(mime);
    expect(whatsappMediaMime(mime)).toBe('audio/ogg');
    expect(whatsappMediaMime('audio/ogg; codecs="opus"')).toBe('audio/ogg');
    expect(whatsappMediaFilename(key, mime)).toMatch(/^[a-f0-9]{64}\.ogg$/);
    for (const invalid of [
      'audio/ogg; codecs=unknown',
      'audio/ogg; codecs=opus; extra=x',
      'audio/ogg; codecs=opus\r\nX-Header: x',
      'audio/ogg; codecs=opus\n',
      'application/octet-stream',
      'application/x-putty-private-key',
    ])
      expect(() => whatsappMediaMime(invalid)).toThrow('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
    expect(() => whatsappMediaMime('application/octet-stream', 'file.txt')).toThrow(
      'WHATSAPP_MEDIA_TYPE_UNSUPPORTED',
    );
    expect(() => whatsappMediaMime('application/x-putty-private-key', 'file.pem')).toThrow(
      'WHATSAPP_MEDIA_TYPE_UNSUPPORTED',
    );
  });
  test('does not classify arbitrary octet-stream attachments as PEM without source filename evidence', () => {
    database
      .prepare('UPDATE messages SET mime_type=?,filename=?')
      .run('application/octet-stream', 'unknown.bin');
    expect(() => readWhatsAppMediaRow(binding, key)).toThrow('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
    expect(() => whatsappMediaFilename(key, 'application/octet-stream', 'unknown.bin')).toThrow(
      'WHATSAPP_MEDIA_TYPE_UNSUPPORTED',
    );
  });
  test('rejects outside paths, relative paths, lexical traversal and sibling-prefix paths', async () => {
    await cache();
    const outside = join(directory, 'outside.jpg');
    await writeFile(outside, image);
    for (const path of [
      outside,
      'media/photo.jpg',
      join(directory, 'media-other', 'photo.jpg'),
      `${directory}/media/../outside.jpg`,
    ]) {
      setPath(path);
      await expect(
        readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
      ).rejects.toThrow('WHATSAPP_MEDIA_PATH_INVALID');
    }
  });
  test('rejects symlink directories and hardlinked files', async () => {
    const path = await cache();
    const outside = join(directory, 'other');
    await mkdir(outside);
    await writeFile(join(outside, 'image.jpg'), image);
    await symlink(
      outside,
      join(directory, 'media', 'alias'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    setPath(join(directory, 'media', 'alias', 'image.jpg'));
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_PATH_INVALID');
    await link(path, join(directory, 'copy.jpg'));
    setPath(path);
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_PATH_INVALID');
  });
  test('rejects a media directory redirected outside the canonical store', async () => {
    const outside = join(directory, 'other');
    await mkdir(outside);
    await writeFile(join(outside, 'image.jpg'), image);
    await symlink(
      outside,
      join(directory, 'media'),
      process.platform === 'win32' ? 'junction' : 'dir',
    );
    setPath(join(directory, 'media', 'image.jpg'));
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_PATH_INVALID');
  });
  test('rejects HTML renamed to JPEG and empty media without claiming availability', async () => {
    const path = await cache();
    const html = Buffer.from('<html>not an image</html>');
    await writeFile(path, html);
    database
      .prepare('UPDATE messages SET file_sha256=?,file_length=?')
      .run(createHash('sha256').update(html).digest(), html.length);
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_TYPE_UNSUPPORTED');
    await writeFile(path, Buffer.alloc(0));
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_FILE_INVALID');
  });
  test('rejects a different valid JPEG of the exact same byte length', async () => {
    const path = await cache();
    const replacement = await sharp({
      create: { width: 2, height: 2, channels: 3, background: '#eeeeee' },
    })
      .jpeg()
      .toBuffer();
    expect(replacement.length).toBe(image.length);
    expect(replacement.equals(image)).toBe(false);
    await writeFile(path, replacement);
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_FILE_INVALID');
  });
  test('rejects truncation retaining a valid JPEG signature', async () => {
    const path = await cache();
    await writeFile(path, image.subarray(0, image.length - 10));
    await expect(
      readWhatsAppMediaFile(binding, readWhatsAppMediaRow(binding, key)),
    ).rejects.toThrow('WHATSAPP_MEDIA_FILE_INVALID');
  });
  test.each([
    null,
    Buffer.alloc(0),
    Buffer.alloc(31),
    Buffer.alloc(33),
    '0'.repeat(64),
    Buffer.alloc(32).toString('base64'),
  ])('fails closed for missing or invalid digest evidence %p', (digest) => {
    database.prepare('UPDATE messages SET file_sha256=?').run(digest);
    expect(() => readWhatsAppMediaRow(binding, key)).toThrow(
      'WHATSAPP_MEDIA_SOURCE_EVIDENCE_INVALID',
    );
  });
  test.each([null, 0, -1, 267.5, 'not-an-integer'])(
    'fails closed for missing or invalid length evidence %p',
    (length) => {
      database.prepare('UPDATE messages SET file_length=?').run(length);
      expect(() => readWhatsAppMediaRow(binding, key)).toThrow(
        'WHATSAPP_MEDIA_SOURCE_EVIDENCE_INVALID',
      );
    },
  );
  test.each(['file_sha256', 'file_length'])('requires the official %s schema column', (column) => {
    database.exec(`ALTER TABLE messages DROP COLUMN ${column}`);
    expect(() => readWhatsAppMediaRow(binding, key)).toThrow('WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED');
  });
  test.each(['chatId', 'messageId'])('requires exact nonempty %s', (field) => {
    for (const value of [undefined, null, '', '\0'])
      expect(whatsappMediaKeySchema.safeParse({ ...key, [field]: value }).success).toBe(false);
  });
});

describe('allowlisted WhatsApp media provider diagnostics', () => {
  const base = { subsystem: 'whatsapp', phase: 'media_provider_execution' };

  test('classifies timeouts without retaining error text, stderr, or command details', () => {
    const secret = 'private provider text and token';
    const diagnostic = classifyWhatsAppMediaProviderFailure(
      Object.assign(new Error(secret), {
        code: 'ETIMEDOUT',
        killed: true,
        signal: 'SIGKILL',
        stderr: secret,
        stdout: secret,
        path: secret,
      }),
    );

    expect(diagnostic).toEqual({
      ...base,
      provider_failure_kind: 'timeout',
      provider_system_code: 'ETIMEDOUT',
      provider_signal: 'SIGKILL',
    });
    expect(JSON.stringify(diagnostic)).not.toContain(secret);
  });

  test('records only a bounded numeric exit code', () => {
    expect(
      classifyWhatsAppMediaProviderFailure(
        Object.assign(new Error('private provider output'), { code: 7, stderr: 'private' }),
      ),
    ).toEqual({ ...base, provider_failure_kind: 'process_exit', provider_exit_code: 7 });
  });

  test('allowlists spawn codes and process signals', () => {
    expect(
      classifyWhatsAppMediaProviderFailure(Object.assign(new Error('private'), { code: 'ENOENT' })),
    ).toEqual({
      ...base,
      provider_failure_kind: 'spawn_error',
      provider_system_code: 'ENOENT',
    });
    expect(
      classifyWhatsAppMediaProviderFailure(
        Object.assign(new Error('private'), { signal: 'SIGTERM' }),
      ),
    ).toEqual({ ...base, provider_failure_kind: 'process_signal', provider_signal: 'SIGTERM' });
  });

  test('does not expose arbitrary error codes or signal strings', () => {
    const secret = 'customer-address-provider-code';
    const diagnostic = classifyWhatsAppMediaProviderFailure(
      Object.assign(new Error(secret), { code: secret, signal: secret, stderr: secret }),
    );

    expect(diagnostic).toEqual({
      ...base,
      provider_failure_kind: 'process_signal',
      provider_signal: 'OTHER',
    });
    expect(JSON.stringify(diagnostic)).not.toContain(secret);
  });

  test('classifies cancellation and rejects out-of-range exit codes as unknown', () => {
    expect(
      classifyWhatsAppMediaProviderFailure(
        Object.assign(new Error('private'), { code: 'ABORT_ERR' }),
      ),
    ).toEqual({ ...base, provider_failure_kind: 'aborted' });
    expect(
      classifyWhatsAppMediaProviderFailure(Object.assign(new Error('private'), { code: 9999 })),
    ).toEqual({ ...base, provider_failure_kind: 'unknown' });
  });
});
