import { createOnlyOfficeSessionMethods } from './onlyOfficeSession';

describe('Office message attachment authorization', () => {
  const input = {
    userId: 'owner',
    tenantId: 'tenant-a',
    accessScopeId: 'scope',
    conversationId: 'chat',
    sourceFileId: 'file',
    ttlSeconds: 300,
    maxFileBytes: 10000,
  };
  function setup(conversation: boolean, legacy: boolean, message: boolean, file = true) {
    const conversationExists = jest
      .fn()
      .mockImplementation((query) => Promise.resolve('files' in query ? legacy : conversation));
    const messageExists = jest.fn().mockResolvedValue(message);
    const create = jest.fn().mockImplementation(async (doc) => doc);
    const findOne = jest.fn().mockReturnValue({
      select: () => ({
        exec: async () =>
          file
            ? { file_id: 'file', filename: 'file.docx', bytes: 12, updatedAt: new Date() }
            : null,
      }),
    });
    const mongoose = {
      models: {
        Conversation: { exists: conversationExists },
        Message: { exists: messageExists },
        File: { findOne },
        OnlyOfficeSession: { create },
      },
    };
    const methods = createOnlyOfficeSessionMethods(mongoose as never);
    return { methods, conversationExists, messageExists, findOne, create };
  }
  it('opens an attachment linked by a message in the owned conversation', async () => {
    const x = setup(true, false, true);
    await x.methods.createOnlyOfficeSession(input);
    expect(x.messageExists).toHaveBeenCalledWith({
      conversationId: 'chat',
      user: 'owner',
      tenantId: 'tenant-a',
      'files.file_id': 'file',
    });
    expect(x.conversationExists).toHaveBeenCalledWith({
      conversationId: 'chat',
      user: 'owner',
      tenantId: 'tenant-a',
    });
    expect(x.findOne).toHaveBeenCalledWith(
      expect.objectContaining({
        file_id: 'file',
        user: 'owner',
        tenantId: 'tenant-a',
        context: 'message_attachment',
      }),
    );
    expect(x.create).toHaveBeenCalledTimes(1);
  });
  it('preserves previously supported conversation file links', async () => {
    const x = setup(true, true, false);
    await x.methods.createOnlyOfficeSession(input);
    expect(x.create).toHaveBeenCalledTimes(1);
  });
  it.each([
    [false, true, true, true],
    [true, false, false, true],
    [true, false, true, false],
  ])(
    'rejects a missing conversation, association, or owned file',
    async (conversation, legacy, message, file) => {
      const x = setup(conversation, legacy, message, file);
      await expect(x.methods.createOnlyOfficeSession(input)).rejects.toThrow(
        'ONLYOFFICE_SOURCE_FILE_NOT_FOUND',
      );
      expect(x.create).not.toHaveBeenCalled();
    },
  );
});
