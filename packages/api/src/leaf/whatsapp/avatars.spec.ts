import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import type { WhatsAppBinding } from './types';
import { readWhatsAppAvatars } from './avatars';

jest.mock('node:child_process', () => ({ execFile: jest.fn() }));

const mockedExecFile = execFile as unknown as jest.Mock;
const chatId = '60123456789@s.whatsapp.net';
const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

describe('WhatsApp avatar reads', () => {
  let storePath: string;
  let executablePath: string;
  let binding: WhatsAppBinding;
  let config: { executablePath: string; executableSha256: string };

  beforeEach(async () => {
    storePath = await mkdtemp(join(tmpdir(), 'leaf-whatsapp-avatar-'));
    executablePath = join(storePath, 'wacli');
    await writeFile(executablePath, 'verified test executable');
    binding = {
      tenantId: 'test-tenant',
      riverUserId: 'test-owner',
      accountId: 'test-account',
      label: 'Test',
      timeZone: 'Asia/Singapore',
      storePath,
    };
    config = {
      executablePath,
      executableSha256: createHash('sha256').update('verified test executable').digest('hex'),
    };
    mockedExecFile.mockReset();
    mockedExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args.at(-1) as (error: Error | null, stdout: string) => void;
      const commandArgs = args[1] as string[];
      callback(
        null,
        commandArgs[0] === '--version'
          ? 'wacli v0.20.0\n'
          : JSON.stringify({
              items: [
                {
                  jid: chatId,
                  id: 'picture-1',
                  url: 'https://mmg.whatsapp.net/avatar',
                },
              ],
            }),
      );
    });
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValue(new Response(png, { headers: { 'content-type': 'image/png' } }));
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await rm(storePath, { recursive: true, force: true });
  });

  test('reads the scoped avatar once and serves subsequent reads from the verified cache', async () => {
    const first = await readWhatsAppAvatars(config, binding, [chatId]);
    expect(first).toEqual([{ chatId, dataUrl: `data:image/png;base64,${png.toString('base64')}` }]);
    expect(mockedExecFile).toHaveBeenCalledTimes(2);

    const second = await readWhatsAppAvatars(config, binding, [chatId]);
    expect(second).toEqual(first);
    expect(mockedExecFile).toHaveBeenCalledTimes(2);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('rejects a non-WhatsApp image host before making a network request', async () => {
    mockedExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args.at(-1) as (error: Error | null, stdout: string) => void;
      callback(
        null,
        (args[1] as string[])[0] === '--version'
          ? 'wacli v0.20.0\n'
          : JSON.stringify({
              items: [{ jid: chatId, url: 'https://example.com/avatar.png' }],
            }),
      );
    });

    await expect(readWhatsAppAvatars(config, binding, [chatId])).rejects.toMatchObject({
      code: 'WHATSAPP_AVATAR_SOURCE_INVALID',
    });
    expect(fetch).not.toHaveBeenCalled();
  });

  test('returns an explicit unsupported result for bot JIDs without calling the provider', async () => {
    await expect(readWhatsAppAvatars(config, binding, ['12345@bot'])).resolves.toEqual([
      { chatId: '12345@bot', errorCode: 'WHATSAPP_AVATAR_JID_UNSUPPORTED' },
    ]);
    expect(mockedExecFile).toHaveBeenCalledTimes(0);
  });

  test('keeps supported avatars in a mixed batch and marks unsupported JIDs explicitly', async () => {
    const result = await readWhatsAppAvatars(config, binding, ['12345@bot', chatId]);
    expect(result).toEqual([
      { chatId: '12345@bot', errorCode: 'WHATSAPP_AVATAR_JID_UNSUPPORTED' },
      { chatId, dataUrl: `data:image/png;base64,${png.toString('base64')}` },
    ]);
    const providerArgs = mockedExecFile.mock.calls.find(
      (call: unknown[]) => (call[1] as string[])[0] === '--store',
    )?.[1] as string[];
    expect(providerArgs).toContain('--jid');
    expect(providerArgs).toContain(chatId);
    expect(providerArgs).not.toContain('12345@bot');
    expect(mockedExecFile).toHaveBeenCalledTimes(2);
  });

  test('does not convert provider failure into an avatar result', async () => {
    mockedExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args.at(-1) as (error: Error | null, stdout: string) => void;
      const commandArgs = args[1] as string[];
      callback(
        commandArgs[0] === '--version' ? null : new Error('provider failure'),
        commandArgs[0] === '--version' ? 'wacli v0.20.0\n' : '',
      );
    });

    await expect(readWhatsAppAvatars(config, binding, [chatId])).rejects.toMatchObject({
      code: 'WHATSAPP_AVATAR_PROVIDER_FAILED',
    });
  });
});
