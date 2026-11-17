import { Pool } from 'pg';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import { execFile } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, writeFile, rm, realpath, readFile, readdir } from 'node:fs/promises';
import type { WhatsAppSendRequest } from 'librechat-data-provider';
import type { WhatsAppUploadTypeDetector } from './uploadSecurity';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppVoiceArtifact } from './voice';
import type { WhatsAppBinding } from './types';
import { validateWhatsAppVoiceBytes, verifyWhatsAppVoiceUpload, WhatsAppUploads } from './uploads';
import { convertWhatsAppVoice, cleanupWhatsAppVoiceArtifact } from './voice';
import { inspectWhatsAppSendUpload, WHATSAPP_VOICE_MIME } from './uploads';
import { WhatsAppManualSend } from './send';
import { WhatsAppStore } from './store';

// Three independently checksummed Ogg pages: mono OpusHead, OpusTags, and a 20ms Opus silence packet.
const opus = Buffer.from(
  'T2dnUwACAAAAAAAAAAAqAAAAAAAAAFEo26MBE09wdXNIZWFkAQEAAIC7AAAAAABPZ2dTAAAAAAAAAAAAACoAAAABAAAAkuw1hQEQT3B1c1RhZ3MAAAAAAAAAAE9nZ1MABMADAAAAAAAAKgAAAAIAAADoWrioAQP4//4=',
  'base64',
);

/** Independent bit-at-a-time Ogg CRC, retaining the original verified OpusHead/OpusTags pages. */
function oggWithPacket(packet: Buffer): Buffer {
  const segments = Math.floor(packet.length / 255) + 1;
  if (segments > 255) throw new Error('TEST_SINGLE_PAGE_PACKET_TOO_LARGE');
  const page = Buffer.alloc(27 + segments + packet.length);
  page.write('OggS');
  page[5] = 4;
  page.writeBigUInt64LE(960n, 6);
  page.writeUInt32LE(42, 14);
  page.writeUInt32LE(2, 18);
  page[26] = segments;
  page.fill(255, 27, 27 + segments - 1);
  page[27 + segments - 1] = packet.length % 255;
  packet.copy(page, 27 + segments);
  let crc = 0;
  for (const octet of page) {
    crc ^= octet << 24;
    for (let bit = 0; bit < 8; bit++) crc = (crc << 1) ^ (crc < 0 ? 0x04c11db7 : 0);
  }
  page.writeUInt32LE(crc >>> 0, 22);
  return Buffer.concat([opus.subarray(0, 91), page]);
}

const opusPacket = (header: number[], payloadLength = 0): Buffer =>
  Buffer.concat([Buffer.from(header), Buffer.alloc(payloadLength)]);

const fileTypeModule = require.resolve('../../../../../api/node_modules/file-type/index.js');
const detectFileType: WhatsAppUploadTypeDetector = async (path) => {
  const stdout = await new Promise<string>((resolve, reject) => {
    execFile(
      process.execPath,
      [
        '-e',
        'require(process.argv[1]).fileTypeFromFile(process.argv[2]).then(value=>process.stdout.write(JSON.stringify(value ?? null)))',
        fileTypeModule,
        path,
      ],
      { timeout: 5000, env: { SystemRoot: process.env.SystemRoot } },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
  });
  const value: { mime: string } | null = JSON.parse(stdout);
  return value === null ? undefined : value;
};

const ffmpegPath = process.env.LEAF_WHATSAPP_FFMPEG_TEST_PATH;
const encodedAudio = ffmpegPath ? describe : describe.skip;
const generateAudio = async (format: 'ogg' | 'webm' | 'mp4'): Promise<Buffer> => {
  if (!ffmpegPath) throw new Error('SYNTHETIC_AUDIO_ENCODER_NOT_CONFIGURED');
  const args = [
    '-v',
    'error',
    '-nostdin',
    '-f',
    'lavfi',
    '-i',
    'anullsrc=r=48000:cl=mono',
    '-t',
    '0.12',
    '-c:a',
    format === 'mp4' ? 'aac' : 'libopus',
  ];
  if (format === 'mp4') args.push('-movflags', 'frag_keyframe+empty_moov');
  args.push('-f', format, 'pipe:1');
  return new Promise((resolve, reject) => {
    execFile(
      ffmpegPath,
      args,
      {
        encoding: 'buffer',
        timeout: 10000,
        maxBuffer: 1024 * 1024,
        env: { SystemRoot: process.env.SystemRoot },
      },
      (error, output) => (error ? reject(error) : resolve(output)),
    );
  });
};

describe('voice upload bytes, independent of filename or multipart MIME', () => {
  test('independent CRC-valid adversarial container builder matches known valid Ogg bytes', () => {
    expect(oggWithPacket(Buffer.from([0xf8, 0xff, 0xfe]))).toEqual(opus);
  });
  test.each([
    ['code 3 missing required control byte (Noether P2)', opusPacket([0x03])],
    ['empty audio packet', opusPacket([])],
    ['code 0 frame exceeds 1275 bytes', opusPacket([0xf8], 1276)],
    ['code 1 CBR payload not divisible by two', opusPacket([0xf9], 3)],
    ['code 1 frames exceed 1275 bytes', opusPacket([0xf9], 2552)],
    ['code 2 missing first frame size', opusPacket([0xfa])],
    ['code 2 truncated two-byte frame size', opusPacket([0xfa, 252])],
    ['code 2 declared frame exceeds remaining bytes', opusPacket([0xfa, 2], 1)],
    ['code 2 inferred last frame exceeds 1275 bytes', opusPacket([0xfa, 0], 1276)],
    ['code 3 missing control after valid TOC', opusPacket([0xfb])],
    ['code 3 CBR zero frame count', opusPacket([0xfb, 0])],
    ['code 3 VBR zero frame count', opusPacket([0xfb, 128])],
    ['code 3 CELT 2.5ms count exceeds 48 frames', opusPacket([0x83, 49])],
    ['code 3 CELT 20ms duration exceeds 120ms', opusPacket([0xfb, 7])],
    ['code 3 SILK 60ms duration exceeds 120ms', opusPacket([0x1b, 3])],
    ['code 3 hybrid 20ms duration exceeds 120ms', opusPacket([0x6b, 7])],
    ['code 3 missing padding length', opusPacket([0xfb, 65])],
    ['code 3 continued padding missing terminal byte', opusPacket([0xfb, 65, 255], 254)],
    ['code 3 padding exceeds available bytes', opusPacket([0xfb, 65, 1])],
    ['code 3 continued padding exceeds available bytes', opusPacket([0xfb, 65, 255, 0], 253)],
    ['code 3 CBR remainder is not divisible by count', opusPacket([0xfb, 3], 5)],
    ['code 3 CBR frames exceed 1275 bytes', opusPacket([0xfb, 2], 2552)],
    ['code 3 VBR missing size headers', opusPacket([0xfb, 131])],
    ['code 3 VBR truncated two-byte size', opusPacket([0xfb, 130, 252])],
    ['code 3 VBR cannot read length from padding', opusPacket([0xfb, 194, 1, 252, 0])],
    ['code 3 VBR frame size exceeds remaining data', opusPacket([0xfb, 130, 3], 2)],
    ['code 3 VBR sum of sizes exceeds remaining data', opusPacket([0xfb, 131, 2, 2], 3)],
    ['code 3 VBR inferred last frame exceeds 1275 bytes', opusPacket([0xfb, 130, 0], 1276)],
  ])('rejects CRC-valid Ogg carrying %s', (_label, packet) => {
    if (!Buffer.isBuffer(packet)) throw new Error('TEST_PACKET_REQUIRED');
    expect(() => validateWhatsAppVoiceBytes(oggWithPacket(packet))).toThrow(
      'WHATSAPP_VOICE_BYTES_INVALID',
    );
  });
  test.each([
    ['code 0 silence frame', Buffer.from([0xf8, 0xff, 0xfe])],
    ['code 1 two equal silence frames', Buffer.from([0xf9, 0xff, 0xfe, 0xff, 0xfe])],
    ['code 2 two separately sized silence frames', Buffer.from([0xfa, 2, 0xff, 0xfe, 0xff, 0xfe])],
    [
      'code 3 CBR six silence frames at 120ms',
      Buffer.from([0xfb, 6, ...Array.from({ length: 6 }, () => [0xff, 0xfe]).flat()]),
    ],
    ['code 3 VBR two silence frames', Buffer.from([0xfb, 130, 2, 0xff, 0xfe, 0xff, 0xfe])],
    ['code 0 maximum frame length', opusPacket([0xf8], 1275)],
    ['code 1 maximum frame lengths', opusPacket([0xf9], 2550)],
    ['code 2 maximum two-byte length 255+4*255', opusPacket([0xfa, 255, 255], 1275)],
    ['code 3 maximum CBR frame lengths', opusPacket([0xfb, 2], 2550)],
    ['code 3 maximum VBR last frame', opusPacket([0xfb, 130, 0], 1275)],
    ['code 3 continued padding encodes 254 not 255 bytes', opusPacket([0xfb, 65, 255, 0], 254)],
    ['code 3 legal nonzero padding bytes', Buffer.from([0xfb, 65, 1, 0xff, 0xfe, 0xff])],
    [
      'code 3 VBR size headers exclude padding',
      Buffer.from([0xfb, 194, 1, 2, 0xff, 0xfe, 0xff, 0xfe, 0]),
    ],
    [
      'code 3 legal padding beyond former arbitrary packet cap',
      opusPacket([0x83, 65, ...Array.from({ length: 242 }, () => 255), 254], 242 * 254 + 254),
    ],
  ])('accepts valid packet framing: %s', (_label, packet) => {
    if (!Buffer.isBuffer(packet)) throw new Error('TEST_PACKET_REQUIRED');
    expect(() => validateWhatsAppVoiceBytes(oggWithPacket(packet))).not.toThrow();
  });
  test.each(Array.from({ length: 32 }, (_, config) => config))(
    'all TOC durations enforce the exact 120ms boundary for configuration %i',
    (config) => {
      let durationMs: number;
      if (config < 12) durationMs = [10, 20, 40, 60][config % 4];
      else if (config < 16) durationMs = [10, 20][config % 2];
      else durationMs = [2.5, 5, 10, 20][config % 4];
      const count = 120 / durationMs;
      for (const vbr of [0, 128]) {
        const sizes = vbr === 128 ? Array.from({ length: count - 1 }, () => 0) : [];
        const packet = opusPacket([(config << 3) | 3, vbr | count, ...sizes]);
        expect(() => validateWhatsAppVoiceBytes(oggWithPacket(packet))).not.toThrow();
        expect(() =>
          validateWhatsAppVoiceBytes(
            oggWithPacket(opusPacket([(config << 3) | 3, vbr | (count + 1), ...sizes, 0])),
          ),
        ).toThrow('WHATSAPP_VOICE_BYTES_INVALID');
      }
      for (const code of [0, 1, 2]) {
        const header = [(config << 3) | code];
        if (code === 2) header.push(0);
        expect(() => validateWhatsAppVoiceBytes(oggWithPacket(opusPacket(header)))).not.toThrow();
      }
    },
  );
  encodedAudio('synthetic bytes from installed mature encoder', () => {
    test('validates Ogg/Opus output', async () => {
      const bytes = await generateAudio('ogg');
      expect(() => validateWhatsAppVoiceBytes(bytes)).not.toThrow();
    });
  });
  test('accepts complete Ogg/Opus mono recording bytes', () => {
    expect(() => validateWhatsAppVoiceBytes(opus)).not.toThrow();
  });
  test.each([
    Buffer.alloc(0),
    Buffer.from('audio/ogg; codecs=opus'),
    Buffer.from([0x1a, 0x45, 0xdf, 0xa3]),
    Buffer.from('RIFF0000WAVE'),
    opus.subarray(0, -1),
    opus.subarray(0, 91),
    Buffer.concat([opus, opus]),
  ])('rejects mislabeled, truncated, header-only, or chained data %#', (bytes) => {
    expect(() => validateWhatsAppVoiceBytes(bytes)).toThrow('WHATSAPP_VOICE_BYTES_INVALID');
  });
  test.each([4, 5, 18, 22, 36, 50, 78, 113])('rejects corruption at byte %i', (index) => {
    const bytes = Buffer.from(opus);
    bytes[index] ^= 1;
    expect(() => validateWhatsAppVoiceBytes(bytes)).toThrow('WHATSAPP_VOICE_BYTES_INVALID');
  });
  test('sniffs real bytes and hash, then blocks changed staging bytes and nonvoice MIME', async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'whatsapp-voice-bytes-'));
    const uploadId = randomUUID();
    await mkdir(join(root, uploadId));
    const path = join(root, uploadId, 'payload');
    await writeFile(path, opus);
    try {
      const evidence = await inspectWhatsAppSendUpload(root, uploadId, detectFileType);
      expect(evidence.mimeType).toBe(WHATSAPP_VOICE_MIME);
      await expect(verifyWhatsAppVoiceUpload(evidence)).resolves.toBeUndefined();
      await expect(
        verifyWhatsAppVoiceUpload({ ...evidence, mimeType: 'video/webm' }),
      ).rejects.toThrow('WHATSAPP_VOICE_TYPE_UNSUPPORTED');
      await writeFile(path, Buffer.concat([opus, Buffer.from('changed')]));
      await expect(verifyWhatsAppVoiceUpload(evidence)).rejects.toThrow('WHATSAPP_UPLOAD_CHANGED');
      await writeFile(path, 'OggS, not a real recording');
      const invalid = await inspectWhatsAppSendUpload(root, uploadId, detectFileType);
      await expect(verifyWhatsAppVoiceUpload(invalid)).rejects.toThrow();
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  test('matching receipt hash and detected Ogg MIME cannot authorize a CRC-valid malformed Opus packet', async () => {
    const root = await mkdtemp(join(await realpath(tmpdir()), 'whatsapp-opus-framing-'));
    if (!root.startsWith(join(await realpath(tmpdir()), 'whatsapp-opus-framing-')))
      throw new Error('TEST_CLEANUP_SCOPE_INVALID');
    const uploadId = randomUUID();
    await mkdir(join(root, uploadId));
    const bytes = oggWithPacket(Buffer.from([0x03]));
    await writeFile(join(root, uploadId, 'payload'), bytes);
    try {
      const receipt = await inspectWhatsAppSendUpload(root, uploadId, detectFileType);
      expect(receipt).toMatchObject({
        mimeType: WHATSAPP_VOICE_MIME,
        byteLength: bytes.length,
        sha256: createHash('sha256').update(bytes).digest('hex'),
      });
      await expect(verifyWhatsAppVoiceUpload(receipt)).rejects.toThrow(
        'WHATSAPP_VOICE_BYTES_INVALID',
      );
      expect(await readFile(receipt.path)).toEqual(bytes);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

const integration = process.env.LEAF_WHATSAPP_PG_TEST === '1' ? describe : describe.skip;
integration('recorded voice staging and ledger in isolated PostgreSQL', () => {
  const pool = new Pool({
    host: '127.0.0.1',
    port: 55439,
    database: 'leaf_foundation_test',
    user: 'leaf_test',
    password: 'isolated_local_test_only',
    max: 6,
    connectionTimeoutMillis: 2000,
  });
  const store = new WhatsAppStore(pool);
  const authorize = async () => {};
  const ready = async () => {};
  const chatId = '60123@s.whatsapp.net';
  let directory: string;
  let binding: WhatsAppBinding;
  let uploads: WhatsAppUploads;
  let service: WhatsAppManualSend;
  const send = jest.fn<
    ReturnType<WhatsAppSendProvider['send']>,
    Parameters<WhatsAppSendProvider['send']>
  >(async (_binding, input, beforeSpawn) => {
    await beforeSpawn();
    return { id: 'voice-provider-boundary-ack', to: input.chatId, providerHistory: 'stored' };
  });
  const provider: WhatsAppSendProvider = { prepare: async () => {}, send };
  beforeAll(async () => {
    const check = await pool.query<{ database: string; role: string }>(
      'SELECT current_database() AS database,current_user AS role',
    );
    if (check.rows[0]?.database !== 'leaf_foundation_test' || check.rows[0]?.role !== 'leaf_test')
      throw new Error('VOICE_TEST_REQUIRES_ISOLATED_DATABASE');
  });
  beforeEach(async () => {
    send.mockReset();
    send.mockImplementation(async (_binding, input, beforeSpawn) => {
      await beforeSpawn();
      return { id: 'voice-provider-boundary-ack', to: input.chatId, providerHistory: 'stored' };
    });
    directory = await mkdtemp(join(await realpath(tmpdir()), 'whatsapp-voice-ledger-'));
    const root = join(directory, 'staging');
    const source = join(directory, 'source');
    await mkdir(root, { mode: 0o700 });
    await mkdir(source);
    binding = {
      tenantId: `voice-test-${randomUUID()}`,
      riverUserId: 'synthetic-owner',
      accountId: randomUUID(),
      label: 'Voice test account',
      storePath: source,
      timeZone: 'Asia/Singapore',
    };
    uploads = new WhatsAppUploads(pool, root, detectFileType);
    service = new WhatsAppManualSend(pool, provider, uploads);
    await service.bootstrap();
    await store.ensureAccount(binding, 'off');
    await store.capture(binding, binding.accountId, {
      sourceCursor: 1,
      removals: [],
      messages: [
        {
          id: 'captured',
          chatId,
          timestamp: '2026-10-07T00:00:00Z',
          fromMe: false,
          text: 'Captured chat',
        },
      ],
    });
  });
  afterEach(async () => {
    try {
      if (!/^voice-test-[0-9a-f-]{36}$/.test(binding.tenantId))
        throw new Error('TEST_CLEANUP_SCOPE_INVALID');
      await pool.query('DELETE FROM leaf_whatsapp.uploads WHERE tenant_id=$1', [binding.tenantId]);
      await pool.query('DELETE FROM leaf_whatsapp.accounts WHERE tenant_id=$1', [binding.tenantId]);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
  afterAll(async () => {
    await pool.end();
  });
  const stage = async (bytes: Buffer = opus, recipient = chatId): Promise<WhatsAppSendRequest> => {
    const id = await uploads.begin(binding, authorize);
    await uploads.receive(id, Readable.from([bytes]));
    await uploads.finish(binding, id, recipient, 'recording.ogg', authorize);
    return {
      chatId: recipient,
      clientRequestId: randomUUID(),
      text: '',
      attachment: { uploadId: id, voice: true },
    };
  };
  test('native CRC-valid malformed Ogg cannot reach provider or create a durable dispatch fence', async () => {
    const bytes = oggWithPacket(Buffer.from([0x03]));
    const input = await stage(bytes);
    await expect(service.send(binding, input, authorize, ready)).rejects.toThrow(
      'WHATSAPP_VOICE_BYTES_INVALID',
    );
    expect(send).not.toHaveBeenCalled();
    await expect(service.status(binding, input.clientRequestId, authorize)).rejects.toThrow(
      'WHATSAPP_SEND_NOT_FOUND',
    );
    expect(
      await readFile(join(directory, 'staging', input.attachment!.uploadId, 'payload')),
    ).toEqual(bytes);
  });
  test('binds a real voice receipt to owner/chat/UUID; replay does not send again', async () => {
    const input = await stage();
    const sent = await service.send(binding, input, authorize, ready);
    await expect(
      new WhatsAppManualSend(pool, provider, uploads).send(binding, input, authorize, ready),
    ).resolves.toEqual(sent);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0][3]?.voice).toBe(true);
    expect(send.mock.calls[0][3]?.sha256).toBe(createHash('sha256').update(opus).digest('hex'));
    await expect(
      service.send(
        binding,
        { ...input, attachment: { uploadId: input.attachment!.uploadId } },
        authorize,
        ready,
      ),
    ).rejects.toThrow('WHATSAPP_SEND_IDEMPOTENCY_CONFLICT');
    await expect(
      service.send(binding, { ...input, clientRequestId: randomUUID() }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_UPLOAD_NOT_FOUND');
  });
  test('wrong owner/chat, caption, and unsupported bytes cannot dispatch', async () => {
    const input = await stage();
    await expect(
      service.send({ ...binding, riverUserId: 'other' }, input, authorize, ready),
    ).rejects.toThrow('WHATSAPP_ACCOUNT_NOT_FOUND');
    await expect(
      service.send(binding, { ...input, chatId: '60999@s.whatsapp.net' }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_UPLOAD_NOT_FOUND');
    await expect(
      service.send(binding, { ...input, text: 'caption' }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_SEND_INPUT_INVALID');
    const invalid = await stage(Buffer.from('%PDF-1.7\nfixture\n%%EOF'));
    await expect(service.send(binding, invalid, authorize, ready)).rejects.toThrow(
      'WHATSAPP_VOICE_TYPE_UNSUPPORTED',
    );
    expect(send).not.toHaveBeenCalled();
  });
  test('stages and sends an attachment to a number absent from captured chats', async () => {
    const newRecipient = '60987654321@s.whatsapp.net';
    const input = await stage(opus, newRecipient);

    await expect(service.send(binding, input, authorize, ready)).resolves.toMatchObject({
      status: 'sent',
      chatId: newRecipient,
    });
    expect(send).toHaveBeenCalledWith(
      binding,
      expect.objectContaining({ chatId: newRecipient }),
      expect.any(Function),
      expect.anything(),
    );
  });
  encodedAudio('browser recording conversion and durable dispatch proof', () => {
    test.each(['webm', 'mp4'] as const)(
      'actual %s conversion preserves receipt and commits derived proof before provider boundary',
      async (format) => {
        if (!ffmpegPath) throw new Error('EXPLICIT_TEST_ENCODER_REQUIRED');
        const source = await generateAudio(format);
        const command = await stage(source);
        const encoder = {
          executablePath: ffmpegPath,
          executableSha256: createHash('sha256')
            .update(await readFile(ffmpegPath))
            .digest('hex'),
        };
        let proof: WhatsAppVoiceArtifact | undefined;
        send.mockImplementationOnce(async (account, input, beforeSpawn, attachment) => {
          if (!attachment) throw new Error('ORIGINAL_RECEIPT_REQUIRED');
          const derived = await convertWhatsAppVoice(
            account,
            input.clientRequestId,
            attachment,
            encoder,
          );
          proof = derived;
          try {
            await beforeSpawn(derived);
            const stored = await pool.query<{ voice_source: { derivedSha256: string } }>(
              'SELECT voice_source FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND river_user_id=$2 AND account_id=$3 AND client_request_id=$4',
              [binding.tenantId, binding.riverUserId, binding.accountId, input.clientRequestId],
            );
            expect(stored.rows[0].voice_source.derivedSha256).toBe(derived.sha256);
            return {
              id: 'synthetic-conversion-provider-boundary',
              to: input.chatId,
              providerHistory: 'stored',
            };
          } finally {
            await cleanupWhatsAppVoiceArtifact(derived);
          }
        });
        const sent = await service.send(binding, command, authorize, ready);
        expect(proof).toBeDefined();
        const stored = await pool.query<{ voice_source: unknown }>(
          'SELECT voice_source FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND account_id=$2 AND client_request_id=$3',
          [binding.tenantId, binding.accountId, command.clientRequestId],
        );
        expect(stored.rows[0].voice_source).toEqual({
          uploadId: command.attachment!.uploadId,
          sourceSha256: createHash('sha256').update(source).digest('hex'),
          sourceByteLength: source.length,
          sourceMimeType: format === 'webm' ? 'video/webm' : 'video/mp4',
          derivedSha256: proof!.sha256,
          derivedByteLength: proof!.byteLength,
          derivedMimeType: WHATSAPP_VOICE_MIME,
          encoderSha256: encoder.executableSha256,
        });
        const receipt = await pool.query<{
          sha256: string;
          byte_length: number;
          mime_type: string;
        }>(
          'SELECT sha256,byte_length,mime_type FROM leaf_whatsapp.uploads WHERE tenant_id=$1 AND upload_id=$2',
          [binding.tenantId, command.attachment!.uploadId],
        );
        expect(receipt.rows[0]).toEqual({
          sha256: createHash('sha256').update(source).digest('hex'),
          byte_length: source.length,
          mime_type: format === 'webm' ? 'video/webm' : 'video/mp4',
        });
        const parent = join(directory, 'staging', command.attachment!.uploadId);
        expect(await readdir(parent)).toEqual(['payload']);
        expect(await readFile(join(parent, 'payload'))).toEqual(source);
        await expect(service.send(binding, command, authorize, ready)).resolves.toEqual(sent);
        expect(send).toHaveBeenCalledTimes(1);
      },
    );
    test('missing encoder rejects before dispatch and replay never retries the accepted UUID', async () => {
      const command = await stage(await generateAudio('webm'));
      send.mockImplementationOnce(async (account, input, _beforeSpawn, attachment) => {
        if (!attachment) throw new Error('ORIGINAL_RECEIPT_REQUIRED');
        await convertWhatsAppVoice(account, input.clientRequestId, attachment, undefined);
        throw new Error('UNREACHABLE');
      });
      await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
        'WHATSAPP_VOICE_ENCODER_NOT_CONFIGURED',
      );
      expect(await service.status(binding, command.clientRequestId, authorize)).toMatchObject({
        status: 'rejected',
        errorCode: 'WHATSAPP_VOICE_ENCODER_NOT_CONFIGURED',
      });
      await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
        'WHATSAPP_SEND_REJECTED',
      );
      expect(send).toHaveBeenCalledTimes(1);
    });
    test('convertible upload cannot dispatch without derived proof', async () => {
      const command = await stage(await generateAudio('webm'));
      await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
        'WHATSAPP_VOICE_DERIVATION_INVALID',
      );
      expect((await service.status(binding, command.clientRequestId, authorize)).status).toBe(
        'rejected',
      );
    });
    test('post-dispatch cleanup failure remains uncertain, records cause, and never retries', async () => {
      if (!ffmpegPath) throw new Error('EXPLICIT_TEST_ENCODER_REQUIRED');
      const source = await generateAudio('webm');
      const command = await stage(source);
      const encoder = {
        executablePath: ffmpegPath,
        executableSha256: createHash('sha256')
          .update(await readFile(ffmpegPath))
          .digest('hex'),
      };
      send.mockImplementationOnce(async (account, input, beforeSpawn, attachment) => {
        if (!attachment) throw new Error('ORIGINAL_RECEIPT_REQUIRED');
        const derived = await convertWhatsAppVoice(
          account,
          input.clientRequestId,
          attachment,
          encoder,
        );
        try {
          await beforeSpawn(derived);
          await writeFile(join(derived.directory, 'unrelated'), 'preserve');
          return { id: 'synthetic-provider-boundary', to: input.chatId, providerHistory: 'stored' };
        } finally {
          await cleanupWhatsAppVoiceArtifact(derived);
        }
      });
      await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
        'WHATSAPP_SEND_UNCERTAIN',
      );
      const evidence = await pool.query<{ voice_source: { failureCode: string } }>(
        'SELECT voice_source FROM leaf_whatsapp.manual_sends WHERE tenant_id=$1 AND account_id=$2 AND client_request_id=$3',
        [binding.tenantId, binding.accountId, command.clientRequestId],
      );
      expect(evidence.rows[0].voice_source.failureCode).toBe('WHATSAPP_VOICE_CLEANUP_FAILED');
      await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
        'WHATSAPP_SEND_UNCERTAIN',
      );
      expect(send).toHaveBeenCalledTimes(1);
      const parent = join(directory, 'staging', command.attachment!.uploadId);
      expect(await readFile(join(parent, 'payload'))).toEqual(source);
    });
    test.each([
      'owner',
      'account',
      'request',
      'upload',
      'source',
      'derived',
      'uncertain',
      'auth',
    ] as const)(
      'durable fence rejects %s substitution/failure and preserves original bytes',
      async (kind) => {
        if (!ffmpegPath) throw new Error('EXPLICIT_TEST_ENCODER_REQUIRED');
        const source = await generateAudio('webm');
        const command = await stage(source);
        const encoder = {
          executablePath: ffmpegPath,
          executableSha256: createHash('sha256')
            .update(await readFile(ffmpegPath))
            .digest('hex'),
        };
        let dispatched = false;
        let authorizations = 0;
        const authorizeForTest = async () => {
          authorizations++;
          if (kind === 'auth' && authorizations > 2) throw new Error('synthetic auth revoked');
        };
        send.mockImplementationOnce(async (account, input, beforeSpawn, attachment) => {
          if (!attachment) throw new Error('ORIGINAL_RECEIPT_REQUIRED');
          const derived = await convertWhatsAppVoice(
            account,
            input.clientRequestId,
            attachment,
            encoder,
          );
          try {
            const altered = { ...derived };
            if (kind === 'owner') altered.riverUserId = 'other';
            if (kind === 'account') altered.accountId = randomUUID();
            if (kind === 'request') altered.clientRequestId = randomUUID();
            if (kind === 'upload') altered.uploadId = randomUUID();
            if (kind === 'source') await writeFile(attachment.path, Buffer.from('changed source'));
            if (kind === 'derived') await writeFile(derived.path, Buffer.from('changed derived'));
            await beforeSpawn(altered);
            dispatched = true;
            throw new Error('synthetic provider timeout after dispatch');
          } finally {
            await cleanupWhatsAppVoiceArtifact(derived);
          }
        });
        let expectedError = 'WHATSAPP_VOICE_DERIVATION_INVALID';
        if (kind === 'source' || kind === 'derived') expectedError = 'WHATSAPP_UPLOAD_CHANGED';
        if (kind === 'auth') expectedError = 'WHATSAPP_SEND_REJECTED';
        if (kind === 'uncertain') expectedError = 'WHATSAPP_SEND_UNCERTAIN';
        await expect(service.send(binding, command, authorizeForTest, ready)).rejects.toThrow(
          expectedError,
        );
        expect(dispatched).toBe(kind === 'uncertain');
        const status = await service.status(binding, command.clientRequestId, authorize);
        expect(status.status).toBe(kind === 'uncertain' ? 'uncertain' : 'rejected');
        await expect(service.send(binding, command, authorize, ready)).rejects.toThrow(
          kind === 'uncertain' ? 'WHATSAPP_SEND_UNCERTAIN' : 'WHATSAPP_SEND_REJECTED',
        );
        expect(send).toHaveBeenCalledTimes(1);
        const parent = join(directory, 'staging', command.attachment!.uploadId);
        expect(await readdir(parent)).toEqual(['payload']);
        if (kind !== 'source') expect(await readFile(join(parent, 'payload'))).toEqual(source);
      },
    );
  });
  test('changed recording after fence is rejected, never automatically reuploaded or resent', async () => {
    const input = await stage();
    send.mockImplementationOnce(async (_binding, _input, beforeSpawn, attachment) => {
      if (!attachment) throw new Error('Missing voice evidence');
      await writeFile(attachment.path, Buffer.from('changed recording'));
      await beforeSpawn();
      throw new Error('Unreachable');
    });
    await expect(service.send(binding, input, authorize, ready)).rejects.toThrow(
      'WHATSAPP_UPLOAD_CHANGED',
    );
    expect((await service.status(binding, input.clientRequestId, authorize)).status).toBe(
      'rejected',
    );
  });
  test('provider uncertainty remains fenced for both UUID and staged upload', async () => {
    const input = await stage();
    send.mockImplementationOnce(async (_binding, _input, beforeSpawn) => {
      await beforeSpawn();
      throw new Error('timeout after dispatch');
    });
    await expect(service.send(binding, input, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    await expect(service.send(binding, input, authorize, ready)).rejects.toThrow(
      'WHATSAPP_SEND_UNCERTAIN',
    );
    await expect(
      service.send(binding, { ...input, clientRequestId: randomUUID() }, authorize, ready),
    ).rejects.toThrow('WHATSAPP_UPLOAD_NOT_FOUND');
    expect(send).toHaveBeenCalledTimes(1);
  });
});
