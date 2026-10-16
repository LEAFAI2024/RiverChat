import childProcess from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, readdir, rm, realpath, link } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ExecFileException, ExecFileOptions } from 'node:child_process';
import type { WhatsAppBinding } from './types';
import type { WhatsAppResolvedUpload } from './uploads';
import type { WhatsAppVoiceEncoderConfig, WhatsAppVoiceArtifact } from './voice';
import { inspectWhatsAppSendUpload, WHATSAPP_VOICE_MIME } from './uploads';
import { inspectWhatsAppUpload } from './uploadSecurity';
import { createWhatsAppSendProvider } from './sendProvider';
import {
  convertWhatsAppVoice,
  cleanupWhatsAppVoiceArtifact,
  verifyWhatsAppVoiceArtifact,
  whatsappVoiceConversionArguments,
} from './voice';
import { FoundationError } from '../foundation/types';

const executablePath = process.env.LEAF_WHATSAPP_FFMPEG_TEST_PATH;
const integration = executablePath ? describe : describe.skip;
const fileTypeModule = require.resolve('../../../../../api/node_modules/file-type/index.js');
const nativeExecFile = childProcess.execFile;
const digest = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');
const detectFileType = async (path: string) => {
  const output = await new Promise<string>((resolve, reject) => {
    nativeExecFile(
      process.execPath,
      [
        '-e',
        'require(process.argv[1]).fileTypeFromFile(process.argv[2]).then(value=>process.stdout.write(JSON.stringify(value ?? null)))',
        fileTypeModule,
        path,
      ],
      { timeout: 5000, env: { SystemRoot: process.env.SystemRoot } },
      (error, stdout) => (error ? reject(error) : resolve(stdout)),
    );
  });
  const value: { mime: string } | null = JSON.parse(output);
  return value === null ? undefined : value;
};

integration('real pinned FFmpeg, local synthetic recording bytes only', () => {
  let root: string;
  let binding: WhatsAppBinding;
  let config: WhatsAppVoiceEncoderConfig;
  let original: WhatsAppResolvedUpload;
  let requestId: string;
  const runEncoder = (args: string[]) =>
    new Promise<Buffer>((resolve, reject) => {
      nativeExecFile(
        config.executablePath,
        args,
        {
          timeout: 10000,
          encoding: 'buffer',
          maxBuffer: 1024 * 1024,
          env: { SystemRoot: process.env.SystemRoot },
        },
        (error, output) => (error ? reject(error) : resolve(output)),
      );
    });
  const stage = async (format: 'webm' | 'mp4' | 'video') => {
    const args =
      format === 'video'
        ? ['-f', 'lavfi', '-i', 'color=c=black:s=16x16:r=5', '-t', '0.2', '-c:v', 'libvpx']
        : [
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
    const bytes = await runEncoder([
      '-hide_banner',
      '-v',
      'error',
      '-nostdin',
      ...args,
      '-f',
      format === 'mp4' ? 'mp4' : 'webm',
      'pipe:1',
    ]);
    await writeFile(original.path, bytes);
    original = {
      ...original,
      ...(await inspectWhatsAppSendUpload(root, original.uploadId, detectFileType)),
    };
    return bytes;
  };
  beforeEach(async () => {
    if (!executablePath) throw new Error('EXPLICIT_TEST_ENCODER_REQUIRED');
    config = { executablePath, executableSha256: digest(await readFile(executablePath)) };
    root = await mkdtemp(join(await realpath(tmpdir()), 'whatsapp-voice-conversion-'));
    const uploadId = randomUUID();
    await mkdir(join(root, uploadId), { mode: 0o700 });
    original = {
      path: join(root, uploadId, 'payload'),
      directory: join(root, uploadId),
      stagingRoot: root,
      uploadId,
      filename: 'browser-recording',
      voice: true,
      byteLength: 0,
      sha256: '',
      mimeType: '',
      mediaType: 'audio',
      detectFileType,
    };
    requestId = randomUUID();
    binding = {
      tenantId: 'synthetic-voice-conversion',
      riverUserId: 'owner',
      accountId: randomUUID(),
      label: 'Test',
      storePath: root,
      timeZone: 'Asia/Singapore',
    };
    await stage('webm');
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    if (!root.startsWith(join(await realpath(tmpdir()), 'whatsapp-voice-conversion-')))
      throw new Error('TEST_CLEANUP_SCOPE_INVALID');
    await rm(root, { recursive: true, force: true });
  });
  test.each(['webm', 'mp4'] as const)(
    'converts actual %s to independently decoded mono Opus without modifying original receipt',
    async (format) => {
      const source = await stage(format);
      const before = { ...original };
      const artifact = await convertWhatsAppVoice(binding, requestId, original, config);
      try {
        const bytes = await readFile(artifact.path);
        expect(artifact).toMatchObject({
          tenantId: binding.tenantId,
          riverUserId: binding.riverUserId,
          accountId: binding.accountId,
          uploadId: original.uploadId,
          clientRequestId: requestId,
          sourceByteLength: source.length,
          sourceSha256: digest(source),
          byteLength: bytes.length,
          sha256: digest(bytes),
          mimeType: WHATSAPP_VOICE_MIME,
          mediaType: 'audio',
          encoderSha256: config.executableSha256,
        });
        expect(original).toEqual(before);
        expect(await readFile(original.path)).toEqual(source);
        expect(await readdir(artifact.directory)).toEqual(['voice.ogg']);
        await expect(verifyWhatsAppVoiceArtifact(artifact)).resolves.toBeUndefined();
        const pcm = await runEncoder([
          '-v',
          'error',
          '-nostdin',
          '-xerror',
          '-protocol_whitelist',
          'file,pipe',
          '-i',
          artifact.path,
          '-map',
          '0:a:0',
          '-f',
          's16le',
          'pipe:1',
        ]);
        expect(pcm.length).toBeGreaterThan(960);
      } finally {
        await cleanupWhatsAppVoiceArtifact(artifact);
      }
      expect(await readdir(original.directory)).toEqual(['payload']);
    },
  );
  test('supports verified audio/webm detector result without trusting filename or browser MIME', async () => {
    const bytes = await readFile(original.path);
    const evidence = await inspectWhatsAppUpload(root, original.uploadId, async (path) => {
      const value = await detectFileType(path);
      return value?.mime === 'video/webm' ? { mime: 'audio/webm' } : value;
    });
    expect(evidence).toMatchObject({
      mimeType: 'audio/webm',
      mediaType: 'audio',
      sha256: digest(bytes),
    });
    const artifact = await convertWhatsAppVoice(
      binding,
      requestId,
      { ...original, ...evidence },
      config,
    );
    await cleanupWhatsAppVoiceArtifact(artifact);
  });
  test('requires explicit path and hash, never looks up PATH', async () => {
    await expect(convertWhatsAppVoice(binding, requestId, original, undefined)).rejects.toThrow(
      'WHATSAPP_VOICE_ENCODER_NOT_CONFIGURED',
    );
    await expect(
      convertWhatsAppVoice(binding, requestId, original, { ...config, executablePath: 'ffmpeg' }),
    ).rejects.toThrow('WHATSAPP_VOICE_ENCODER_CONFIG_INVALID');
    await expect(
      convertWhatsAppVoice(binding, requestId, original, {
        ...config,
        executableSha256: '0'.repeat(64),
      }),
    ).rejects.toThrow('WHATSAPP_VOICE_ENCODER_PIN_INVALID');
    await expect(
      convertWhatsAppVoice(binding, requestId, original, { ...config, timeoutMs: 0 }),
    ).rejects.toThrow('WHATSAPP_VOICE_ENCODER_CONFIG_INVALID');
    expect(await readdir(original.directory)).toEqual(['payload']);
  });
  test('actual encoder timeout kills subprocess and removes only owned derived job', async () => {
    await expect(
      convertWhatsAppVoice(binding, requestId, original, { ...config, timeoutMs: 1 }),
    ).rejects.toThrow('WHATSAPP_VOICE_CONVERSION_TIMEOUT');
    expect(await readdir(original.directory)).toEqual(['payload']);
  });
  test('audio-less WebM and malformed containers explicitly fail and clean staging', async () => {
    await stage('video');
    await expect(convertWhatsAppVoice(binding, requestId, original, config)).rejects.toThrow(
      'WHATSAPP_VOICE_CONVERSION_FAILED',
    );
    const bytes = Buffer.from('invalid recording container');
    await writeFile(original.path, bytes);
    original = { ...original, byteLength: bytes.length, sha256: digest(bytes) };
    await expect(convertWhatsAppVoice(binding, requestId, original, config)).rejects.toThrow(
      'WHATSAPP_VOICE_CONVERSION_FAILED',
    );
    expect(await readdir(original.directory)).toEqual(['payload']);
  });
  test('source bytes, browser paths, and hardlink substitutions cannot bypass receipt proof', async () => {
    await expect(convertWhatsAppVoice(binding, '../other', original, config)).rejects.toThrow(
      'WHATSAPP_VOICE_INPUT_INVALID',
    );
    await expect(
      convertWhatsAppVoice(binding, requestId, { ...original, path: join(root, 'other') }, config),
    ).rejects.toThrow('WHATSAPP_VOICE_PATH_UNSAFE');
    await writeFile(original.path, Buffer.from('changed'));
    await expect(convertWhatsAppVoice(binding, requestId, original, config)).rejects.toThrow(
      'WHATSAPP_UPLOAD_CHANGED',
    );
    await stage('webm');
    await link(original.path, join(root, 'other-link'));
    await expect(convertWhatsAppVoice(binding, requestId, original, config)).rejects.toThrow(
      'WHATSAPP_UPLOAD_CHANGED',
    );
    expect(await readdir(original.directory)).toEqual(['payload']);
  });
  test('derived corruption and request-path substitution fail verification; cleanup preserves unrelated files', async () => {
    const artifact = await convertWhatsAppVoice(binding, requestId, original, config);
    await expect(
      verifyWhatsAppVoiceArtifact({ ...artifact, clientRequestId: randomUUID() }),
    ).rejects.toThrow('WHATSAPP_VOICE_PATH_UNSAFE');
    await writeFile(artifact.path, Buffer.from('corrupt derived recording'));
    await expect(verifyWhatsAppVoiceArtifact(artifact)).rejects.toThrow('WHATSAPP_UPLOAD_CHANGED');
    const unrelated = join(artifact.directory, 'unrelated');
    await writeFile(unrelated, 'preserve');
    await expect(cleanupWhatsAppVoiceArtifact(artifact)).rejects.toThrow(
      'WHATSAPP_VOICE_CLEANUP_FAILED',
    );
    expect(await readFile(unrelated, 'utf8')).toBe('preserve');
    expect(await readFile(original.path)).toHaveLength(original.byteLength);
  });
  test.each(['ack', 'uncertain', 'unauthorized', 'changed', 'cleanup'] as const)(
    'actual conversion plus isolated wacli process boundary cleans job on %s',
    async (outcome) => {
      const fixturePath = join(root, 'wacli-process-boundary.exe');
      const fixture = 'Not executable; only the explicit external wacli boundary is intercepted';
      await writeFile(fixturePath, fixture);
      const paths = new Set([fixturePath, await realpath(fixturePath)]);
      const calls: string[][] = [];
      const implementation = (
        file: string,
        args: string[],
        options: ExecFileOptions,
        callback: (
          error: ExecFileException | null,
          stdout: string | Buffer,
          stderr: string | Buffer,
        ) => void,
      ) => {
        if (!paths.has(file)) return nativeExecFile(file, args, options, callback);
        calls.push(args);
        if (args[0] === '--version') callback(null, 'wacli 0.20.0', '');
        else {
          expect(args).toContain('voice');
          expect(args[args.indexOf('--file') + 1]).not.toBe(original.path);
          expect(args[args.indexOf('--mime') + 1]).toBe(WHATSAPP_VOICE_MIME);
          expect(options.env?.WACLI_MEDIA_ROOTS).toContain(`voice-${requestId}-`);
          if (outcome === 'uncertain')
            callback(Object.assign(new Error('external timeout'), { killed: true }), '', '');
          else
            callback(
              null,
              JSON.stringify({
                success: true,
                error: null,
                data: {
                  sent: true,
                  to: '60123@s.whatsapp.net',
                  id: 'provider-boundary-ack',
                  file: {
                    name: 'voice.ogg',
                    mime_type: WHATSAPP_VOICE_MIME,
                    media: 'audio',
                    ptt: 'true',
                  },
                },
              }),
              '',
            );
        }
        return new childProcess.ChildProcess();
      };
      jest
        .spyOn(childProcess, 'execFile')
        .mockImplementation(implementation as typeof childProcess.execFile);
      const provider = createWhatsAppSendProvider({
        executablePath: fixturePath,
        executableSha256: digest(fixture),
        voiceEncoder: config,
      });
      const callback = jest.fn(async (artifact?: WhatsAppVoiceArtifact) => {
        if (!artifact) throw new Error('DERIVATION_PROOF_REQUIRED');
        await verifyWhatsAppVoiceArtifact(artifact);
        if (outcome === 'unauthorized') throw new FoundationError('SESSION_INVALID');
        if (outcome === 'changed') await writeFile(artifact.path, 'changed after authorization');
        if (outcome === 'cleanup')
          await writeFile(join(artifact.directory, 'unrelated'), 'preserve');
      });
      const pending = provider.send(
        binding,
        {
          chatId: '60123@s.whatsapp.net',
          text: '',
          clientRequestId: requestId,
          attachment: { uploadId: original.uploadId, voice: true },
        },
        callback,
        original,
      );
      if (outcome === 'ack')
        await expect(pending).resolves.toMatchObject({ id: 'provider-boundary-ack' });
      else {
        let code = 'SESSION_INVALID';
        if (outcome === 'uncertain') code = 'WHATSAPP_SEND_UNCERTAIN';
        if (outcome === 'changed') code = 'WHATSAPP_UPLOAD_CHANGED';
        if (outcome === 'cleanup') code = 'WHATSAPP_VOICE_CLEANUP_FAILED';
        await expect(pending).rejects.toThrow(code);
      }
      expect(callback).toHaveBeenCalledTimes(1);
      expect(calls.filter((args) => args.includes('send'))).toHaveLength(
        outcome === 'unauthorized' || outcome === 'changed' ? 0 : 1,
      );
      const remaining = await readdir(original.directory);
      if (outcome === 'cleanup') {
        expect(remaining).toHaveLength(2);
        expect(remaining).toContain('payload');
        const job = remaining.find((name) => name.startsWith(`voice-${requestId}-`));
        if (!job) throw new Error('CLEANUP_FAILURE_JOB_EVIDENCE_MISSING');
        expect(await readdir(join(original.directory, job))).toEqual(['unrelated']);
      } else expect(remaining).toEqual(['payload']);
    },
  );
});

test('conversion command permits only file/pipe, fixed demuxer, one audio stream and mature libopus', () => {
  const args = whatsappVoiceConversionArguments(join(tmpdir(), 'owned-source'), 'audio/mp4');
  expect(args[args.indexOf('-protocol_whitelist') + 1]).toBe('file,pipe');
  expect(args[args.indexOf('-enable_drefs') + 1]).toBe('0');
  expect(args[args.indexOf('-map') + 1]).toBe('0:a:0');
  expect(args[args.indexOf('-c:a') + 1]).toBe('libopus');
  expect(args[args.indexOf('-ac') + 1]).toBe('1');
  expect(args).toContain('-xerror');
  expect(() =>
    whatsappVoiceConversionArguments('https://example.test/audio', 'audio/webm'),
  ).toThrow('WHATSAPP_VOICE_PATH_UNSAFE');
  expect(() =>
    whatsappVoiceConversionArguments(join(tmpdir(), 'owned-source'), 'application/pdf'),
  ).toThrow('WHATSAPP_VOICE_TYPE_UNSUPPORTED');
});
