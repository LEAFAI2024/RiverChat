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
      const callback = args[args.length - 1] as (error: Error | null, stdout: string) => void;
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
      const callback = args[args.length - 1] as (error: Error | null, stdout: string) => void;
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

  test('isolates a chat without a profile picture and caches it as no-avatar', async () => {
    const missingChatId = '120363160289872356@g.us';
    mockedExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error | null, stdout: string) => void;
      const commandArgs = args[1] as string[];
      if (commandArgs[0] === '--version') {
        callback(null, 'wacli v0.20.0\n');
        return;
      }
      const requested = commandArgs
        .flatMap((arg, index) => (arg === '--jid' ? [commandArgs[index + 1]] : []))
        .filter((jid): jid is string => typeof jid === 'string');
      if (requested.includes(missingChatId)) {
        callback(
          new Error('provider command failed'),
          JSON.stringify({
            success: false,
            data: null,
            error: `get profile picture info for ${missingChatId}: that user or group does not have a profile picture`,
          }),
        );
        return;
      }
      callback(
        null,
        JSON.stringify({
          items: requested.map((jid) => ({
            jid,
            id: 'picture-1',
            url: 'https://mmg.whatsapp.net/avatar',
          })),
        }),
      );
    });

    await expect(readWhatsAppAvatars(config, binding, [chatId, missingChatId])).resolves.toEqual([
      { chatId, dataUrl: `data:image/png;base64,${png.toString('base64')}` },
      { chatId: missingChatId, errorCode: 'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING' },
    ]);
    const providerCalls = mockedExecFile.mock.calls.filter(
      (call: unknown[]) => (call[1] as string[])[0] === '--store',
    );
    expect(providerCalls).toHaveLength(2);
    expect(providerCalls[1][1]).toContain(chatId);
    expect(providerCalls[1][1]).not.toContain(missingChatId);

    await expect(readWhatsAppAvatars(config, binding, [chatId, missingChatId])).resolves.toEqual([
      { chatId, dataUrl: `data:image/png;base64,${png.toString('base64')}` },
      { chatId: missingChatId, errorCode: 'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING' },
    ]);
    expect(
      mockedExecFile.mock.calls.filter((call: unknown[]) => (call[1] as string[])[0] === '--store'),
    ).toHaveLength(2);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  test('isolates a chat whose profile picture is hidden by privacy settings', async () => {
    const hiddenChatId = '60123456780@s.whatsapp.net';
    mockedExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error | null, stdout: string) => void;
      const commandArgs = args[1] as string[];
      if (commandArgs[0] === '--version') {
        callback(null, 'wacli v0.20.0\n');
        return;
      }
      const requested = commandArgs
        .flatMap((arg, index) => (arg === '--jid' ? [commandArgs[index + 1]] : []))
        .filter((jid): jid is string => typeof jid === 'string');
      if (requested.includes(hiddenChatId)) {
        callback(
          new Error('provider command failed'),
          JSON.stringify({
            success: false,
            data: null,
            error: `get profile picture info for ${hiddenChatId}: the user has hidden their profile picture from you`,
          }),
        );
        return;
      }
      callback(
        null,
        JSON.stringify({
          items: requested.map((jid) => ({
            jid,
            id: 'picture-1',
            url: 'https://mmg.whatsapp.net/avatar',
          })),
        }),
      );
    });

    await expect(readWhatsAppAvatars(config, binding, [chatId, hiddenChatId])).resolves.toEqual([
      { chatId, dataUrl: `data:image/png;base64,${png.toString('base64')}` },
      { chatId: hiddenChatId, errorCode: 'WHATSAPP_AVATAR_PROFILE_PICTURE_MISSING' },
    ]);
    const providerCalls = mockedExecFile.mock.calls.filter(
      (call: unknown[]) => (call[1] as string[])[0] === '--store',
    );
    expect(providerCalls).toHaveLength(2);
    expect(providerCalls[1][1]).toContain(chatId);
    expect(providerCalls[1][1]).not.toContain(hiddenChatId);
  });

  test('accepts a successful provider batch with no-picture entries', async () => {
    const noPictureChatId = '120363160289872356@g.us';
    mockedExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error | null, stdout: string) => void;
      const commandArgs = args[1] as string[];
      if (commandArgs[0] === '--version') {
        callback(null, 'wacli v0.20.0\n');
        return;
      }
      const requested = commandArgs
        .flatMap((arg, index) => (arg === '--jid' ? [commandArgs[index + 1]] : []))
        .filter((jid): jid is string => typeof jid === 'string');
      callback(
        null,
        JSON.stringify({
          items: requested.map((jid) =>
            jid === noPictureChatId
              ? { jid }
              : { jid, id: 'picture-1', url: 'https://mmg.whatsapp.net/avatar' },
          ),
        }),
      );
    });

    const expected = [
      { chatId, dataUrl: `data:image/png;base64,${png.toString('base64')}` },
      { chatId: noPictureChatId },
    ];
    await expect(readWhatsAppAvatars(config, binding, [chatId, noPictureChatId])).resolves.toEqual(
      expected,
    );
    await expect(readWhatsAppAvatars(config, binding, [chatId, noPictureChatId])).resolves.toEqual(
      expected,
    );
    expect(
      mockedExecFile.mock.calls.filter((call: unknown[]) => (call[1] as string[])[0] === '--store'),
    ).toHaveLength(1);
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

  test('isolates captured broadcast and newsletter chats from supported profile lookups', async () => {
    const unsupported = ['status@broadcast', '123456@broadcast', '987654@newsletter'];
    await expect(readWhatsAppAvatars(config, binding, [chatId, ...unsupported])).resolves.toEqual([
      { chatId, dataUrl: `data:image/png;base64,${png.toString('base64')}` },
      ...unsupported.map((id) => ({ chatId: id, errorCode: 'WHATSAPP_AVATAR_JID_UNSUPPORTED' })),
    ]);
    const args = mockedExecFile.mock.calls.find(
      (call: unknown[]) => (call[1] as string[])[0] === '--store',
    )?.[1] as string[];
    for (const id of unsupported) expect(args).not.toContain(id);
  });

  test('returns explicit unsupported results without invoking the provider for non-profile chats', async () => {
    const ids = ['status@broadcast', '123456@newsletter'];
    await expect(readWhatsAppAvatars(config, binding, ids)).resolves.toEqual(
      ids.map((id) => ({ chatId: id, errorCode: 'WHATSAPP_AVATAR_JID_UNSUPPORTED' })),
    );
    expect(mockedExecFile).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test.each([
    ['leading whitespace', ' status@broadcast'],
    ['trailing newline', 'status@broadcast\n'],
    ['NUL character', 'status@broadcast\0'],
    ['arbitrary domain', 'arbitrary@example.com'],
    ['overlong ID', `${'1'.repeat(257)}@newsletter`],
  ])('rejects %s before provider access', async (_label, id) => {
    await expect(readWhatsAppAvatars(config, binding, [id])).rejects.toMatchObject({
      code: 'WHATSAPP_AVATAR_INPUT_INVALID',
    });
    expect(mockedExecFile).not.toHaveBeenCalled();
    expect(fetch).not.toHaveBeenCalled();
  });

  test('retains duplicate and count bounds for non-profile chat batches', async () => {
    for (const ids of [
      [],
      ['status@broadcast', 'status@broadcast'],
      Array.from({ length: 51 }, (_, i) => `${i}@newsletter`),
    ]) {
      await expect(readWhatsAppAvatars(config, binding, ids)).rejects.toMatchObject({
        code: 'WHATSAPP_AVATAR_INPUT_INVALID',
      });
    }
    expect(mockedExecFile).not.toHaveBeenCalled();
  });

  test('does not convert provider failure into an avatar result', async () => {
    mockedExecFile.mockImplementation((...args: unknown[]) => {
      const callback = args[args.length - 1] as (error: Error | null, stdout: string) => void;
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
