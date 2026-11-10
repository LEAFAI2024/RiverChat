import { signOnlyOfficeEditorConfig } from './jwt';

const OFFICE_DOCUMENT_TYPES = {
  docx: 'word',
  xlsx: 'cell',
  pptx: 'slide',
} as const;

type OfficeExtension = keyof typeof OFFICE_DOCUMENT_TYPES;

export interface OnlyOfficeEditorSession {
  sessionId: string;
  documentKey: string;
  sourceFilename: string;
  expiresAt: Date;
  mode?: 'view' | 'edit';
}

export interface CreateOnlyOfficeEditorConfigInput {
  session: OnlyOfficeEditorSession;
  user: { id: string; name: string };
  riverChatUrl: string;
  signingSecret: string;
  now?: Date;
}

export interface OnlyOfficeEditorConfig {
  documentType: (typeof OFFICE_DOCUMENT_TYPES)[OfficeExtension];
  document: {
    fileType: OfficeExtension;
    key: string;
    title: string;
    url: string;
    permissions: { edit: boolean; download: true; print: true };
  };
  editorConfig: {
    callbackUrl: string;
    mode: 'view' | 'edit';
    user: { id: string; name: string };
    customization: {
      compactHeader: true;
      toolbarHideFileName: true;
    };
  };
  height: '100%';
  width: '100%';
  token: string;
}

function resolveOfficeExtension(filename: string): OfficeExtension {
  const match = filename.toLowerCase().match(/\.([^.]+)$/);
  const extension = match?.[1];
  if (!extension || !Object.prototype.hasOwnProperty.call(OFFICE_DOCUMENT_TYPES, extension)) {
    throw new Error('ONLYOFFICE_FILE_TYPE_UNSUPPORTED');
  }
  return extension as OfficeExtension;
}

function buildSessionUrl(
  baseUrl: string,
  sessionId: string,
  suffix: 'document' | 'callback',
  documentKey?: string,
): string {
  const base = new URL(baseUrl);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password) {
    throw new Error('ONLYOFFICE_RIVERCHAT_URL_INVALID');
  }
  const url = new URL(`/api/onlyoffice/sessions/${encodeURIComponent(sessionId)}/${suffix}`, base);
  if (documentKey) url.searchParams.set('key', documentKey);
  return url.toString();
}

/** Builds and signs the exact browser editor config from a server-owned session. */
export function createOnlyOfficeEditorConfig(
  input: CreateOnlyOfficeEditorConfigInput,
): OnlyOfficeEditorConfig {
  const { session, user } = input;
  const now = input.now ?? new Date();
  const ttlSeconds = Math.floor((session.expiresAt.getTime() - now.getTime()) / 1_000);
  if (
    !session.sessionId ||
    !session.documentKey ||
    !user.id ||
    !user.name ||
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 60 ||
    ttlSeconds > 3_600
  ) {
    throw new Error('ONLYOFFICE_EDITOR_SESSION_INVALID');
  }

  const fileType = resolveOfficeExtension(session.sourceFilename);
  const mode = session.mode ?? 'edit';
  const unsignedConfig = {
    documentType: OFFICE_DOCUMENT_TYPES[fileType],
    document: {
      fileType,
      key: session.documentKey,
      title: session.sourceFilename,
      url: buildSessionUrl(input.riverChatUrl, session.sessionId, 'document', session.documentKey),
      permissions: { edit: mode === 'edit', download: true as const, print: true as const },
    },
    editorConfig: {
      callbackUrl: buildSessionUrl(input.riverChatUrl, session.sessionId, 'callback'),
      mode,
      user: { id: user.id, name: user.name },
      customization: {
        compactHeader: true as const,
        toolbarHideFileName: true as const,
      },
    },
    height: '100%' as const,
    width: '100%' as const,
  };

  return {
    ...unsignedConfig,
    token: signOnlyOfficeEditorConfig(unsignedConfig, input.signingSecret, ttlSeconds),
  };
}
