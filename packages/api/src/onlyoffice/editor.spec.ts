import jwt from 'jsonwebtoken';
import { createOnlyOfficeEditorConfig } from './editor';

const signingSecret = 'local-onlyoffice-test-secret-with-at-least-32-bytes';

describe('createOnlyOfficeEditorConfig', () => {
  const session = {
    sessionId: 'session-1',
    documentKey: 'document-1',
    conversationId: 'conversation-1',
    sourceFilename: 'Budget.xlsx',
    expiresAt: new Date('2026-11-10T12:05:00.000Z'),
  };

  it.each([
    ['Report.docx', 'word'],
    ['Data.csv', 'cell'],
    ['Budget.xlsx', 'cell'],
    ['Deck.pptx', 'slide'],
  ] as const)('maps %s to the ONLYOFFICE editor', (sourceFilename, documentType) => {
    const config = createOnlyOfficeEditorConfig({
      session: { ...session, sourceFilename },
      user: { id: 'user-1', name: 'Test User' },
      riverChatUrl: 'http://127.0.0.1:33080',
      browserRiverChatUrl: 'http://127.0.0.1:33090',
      signingSecret,
      now: new Date('2026-11-10T12:00:00.000Z'),
    });

    expect(config.documentType).toBe(documentType);
    expect(config.document.fileType).toBe(sourceFilename.split('.').pop()?.toLowerCase());
    expect(config.document.permissions).toEqual({
      edit: true,
      download: true,
      print: true,
      chat: false,
    });
    expect(config.editorConfig.customization).toEqual({
      ai: { disabled: true },
      compactHeader: true,
      toolbarHideFileName: true,
    });
    expect(config.editorConfig.plugins).toMatchObject({
      autostart: ['asc.{E71C9500-3E85-4A99-8E2B-9D6F47A2B0D4}'],
      disable: ['asc.{9DC93CDB-B576-4F0C-B55E-FCC9C48DD007}'],
      pluginsData: ['http://127.0.0.1:33090/assets/onlyoffice/riverchat/config.json?v=1.0.5'],
      options: {
        'asc.{E71C9500-3E85-4A99-8E2B-9D6F47A2B0D4}': {
          sessionId: 'session-1',
          conversationId: 'conversation-1',
          riverChatOrigin: 'http://127.0.0.1:33090',
        },
      },
    });
    expect(config.document.url).toContain(
      'http://127.0.0.1:33080/api/onlyoffice/sessions/session-1/document?key=document-1',
    );
    expect(config.editorConfig.callbackUrl).toContain(
      '/api/onlyoffice/sessions/session-1/callback',
    );
    expect(jwt.verify(config.token, signingSecret, { algorithms: ['HS256'] })).toMatchObject({
      document: { key: 'document-1', title: sourceFilename, permissions: { chat: false } },
      editorConfig: {
        user: { id: 'user-1', name: 'Test User' },
        plugins: config.editorConfig.plugins,
        customization: {
          ai: { disabled: true },
          compactHeader: true,
          toolbarHideFileName: true,
        },
      },
    });
  });

  it('signs a PDF configuration for view mode only', () => {
    const config = createOnlyOfficeEditorConfig({
      session: { ...session, sourceFilename: 'notice.PDF', mode: 'view' },
      user: { id: 'user-1', name: 'Test User' },
      riverChatUrl: 'http://127.0.0.1:33080',
      browserRiverChatUrl: 'http://127.0.0.1:33090',
      signingSecret,
      now: new Date('2026-11-10T12:00:00.000Z'),
    });

    expect(jwt.verify(config.token, signingSecret, { algorithms: ['HS256'] })).toMatchObject({
      documentType: 'pdf',
      document: { fileType: 'pdf', permissions: { edit: false } },
      editorConfig: { mode: 'view' },
    });
  });

  it('creates a read-only document preview when the session is in view mode', () => {
    const config = createOnlyOfficeEditorConfig({
      session: { ...session, mode: 'view' },
      user: { id: 'user-1', name: 'Test User' },
      riverChatUrl: 'http://127.0.0.1:33080',
      browserRiverChatUrl: 'http://127.0.0.1:33090',
      signingSecret,
      now: new Date('2026-11-10T12:00:00.000Z'),
    });

    expect(config.document.permissions.edit).toBe(false);
    expect(config.editorConfig.mode).toBe('view');
    expect(jwt.verify(config.token, signingSecret, { algorithms: ['HS256'] })).toMatchObject({
      document: { permissions: { edit: false, chat: false } },
      editorConfig: { mode: 'view', customization: { ai: { disabled: true } } },
    });
  });

  it.each([
    { filename: 'notes.pdf', mode: 'view', type: 'pdf', forceSave: undefined },
    { filename: 'Budget.xlsx', mode: 'edit', type: 'cell', forceSave: true },
  ] as const)(
    'preserves FileX editor behavior for $filename',
    ({ filename, mode, type, forceSave }) => {
      const config = createOnlyOfficeEditorConfig({
        session: { ...session, sourceKind: 'filex', sourceFilename: filename, mode },
        user: { id: 'user-1', name: 'Test User' },
        riverChatUrl: 'http://127.0.0.1:33080',
        browserRiverChatUrl: 'http://127.0.0.1:33090',
        signingSecret,
        now: new Date('2026-11-10T12:00:00.000Z'),
      });

      expect(config.documentType).toBe(type);
      expect(config.document.permissions.edit).toBe(mode === 'edit');
      expect(config.editorConfig.customization.forcesave).toBe(forceSave);
    },
  );

  it('rejects unsupported types, invalid service origins, and expired sessions', () => {
    const baseInput = {
      session,
      user: { id: 'user-1', name: 'Test User' },
      riverChatUrl: 'http://127.0.0.1:33080',
      browserRiverChatUrl: 'http://127.0.0.1:33090',
      signingSecret,
      now: new Date('2026-11-10T12:00:00.000Z'),
    };
    expect(() =>
      createOnlyOfficeEditorConfig({
        ...baseInput,
        session: { ...session, sourceFilename: 'notes.pdf' },
      }),
    ).toThrow('ONLYOFFICE_FILE_TYPE_UNSUPPORTED');
    expect(() =>
      createOnlyOfficeEditorConfig({ ...baseInput, riverChatUrl: 'file:///tmp/riverchat' }),
    ).toThrow('ONLYOFFICE_RIVERCHAT_URL_INVALID');
    expect(() =>
      createOnlyOfficeEditorConfig({ ...baseInput, browserRiverChatUrl: 'file:///tmp/riverchat' }),
    ).toThrow('ONLYOFFICE_BROWSER_URL_INVALID');
    expect(() => createOnlyOfficeEditorConfig({ ...baseInput, browserRiverChatUrl: '' })).toThrow(
      'ONLYOFFICE_BROWSER_URL_INVALID',
    );
    expect(() =>
      createOnlyOfficeEditorConfig({
        ...baseInput,
        session: { ...session, expiresAt: new Date('2026-11-10T12:00:30.000Z') },
      }),
    ).toThrow('ONLYOFFICE_EDITOR_SESSION_INVALID');
  });
});
