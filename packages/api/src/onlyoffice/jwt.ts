import jwt, { type JwtPayload, type SignOptions } from 'jsonwebtoken';

const MAX_TOKEN_TTL_SECONDS = 3_600;
const MIN_SECRET_BYTES = 32;
const CALLBACK_STATUSES = new Set([0, 1, 2, 3, 4, 6, 7]);

export class OnlyOfficeTokenError extends Error {
  readonly code = 'ONLYOFFICE_INVALID_TOKEN';

  constructor() {
    super('ONLYOFFICE token is invalid');
    this.name = 'OnlyOfficeTokenError';
  }
}

export type OnlyOfficeCallbackClaims = JwtPayload & {
  key: string;
  status: number;
  url?: string;
  userdata?: string;
};

export class OnlyOfficeDownloadTokenError extends Error {
  readonly code = 'ONLYOFFICE_INVALID_DOWNLOAD_TOKEN';

  constructor() {
    super('ONLYOFFICE download token is invalid');
    this.name = 'OnlyOfficeDownloadTokenError';
  }
}

type OnlyOfficeCallbackEnvelope = JwtPayload & {
  payload?: unknown;
  operation?: unknown;
};

function assertSecret(secret: string): void {
  if (Buffer.byteLength(secret, 'utf8') < MIN_SECRET_BYTES) {
    throw new Error('ONLYOFFICE_JWT_SECRET must contain at least 32 bytes');
  }
}

/** Resolves the private server-only signing secret without adding it to app config. */
export function resolveOnlyOfficeJwtSecret(
  enabled: boolean,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  if (!enabled) return null;
  const secret = env.ONLYOFFICE_JWT_SECRET;
  if (!secret) throw new Error('ONLYOFFICE_JWT_SECRET is required when ONLYOFFICE is enabled');
  assertSecret(secret);
  return secret;
}

/** Signs the exact Document Editor configuration for ONLYOFFICE Docs (HS256). */
export function signOnlyOfficeEditorConfig(
  config: Record<string, unknown>,
  secret: string,
  ttlSeconds: number,
): string {
  assertSecret(secret);
  if (
    !Number.isInteger(ttlSeconds) ||
    ttlSeconds < 60 ||
    ttlSeconds > MAX_TOKEN_TTL_SECONDS ||
    Object.getPrototypeOf(config) !== Object.prototype
  ) {
    throw new Error('ONLYOFFICE editor configuration is invalid');
  }

  const options: SignOptions = { algorithm: 'HS256', expiresIn: ttlSeconds };
  return jwt.sign(config, secret, options);
}

/** Verifies a Document Server callback token and binds it to the expected editor document key. */
export function verifyOnlyOfficeCallbackToken(
  token: string,
  secret: string,
  expectedDocumentKey: string,
  nowSeconds?: number,
): OnlyOfficeCallbackClaims {
  assertSecret(secret);
  if (
    !token ||
    token.length > 16_384 ||
    !expectedDocumentKey ||
    expectedDocumentKey.length > 256 ||
    /[\r\n\0]/.test(expectedDocumentKey)
  ) {
    throw new OnlyOfficeTokenError();
  }

  let envelope: string | OnlyOfficeCallbackEnvelope;
  try {
    envelope = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      maxAge: `${MAX_TOKEN_TTL_SECONDS}s`,
      ...(nowSeconds === undefined ? {} : { clockTimestamp: nowSeconds }),
    });
  } catch {
    throw new OnlyOfficeTokenError();
  }

  if (
    typeof envelope === 'string' ||
    (envelope.operation !== undefined && envelope.operation !== 'callback')
  ) {
    throw new OnlyOfficeTokenError();
  }

  // Document Server 9.x signs callback fields at the JWT root; newer deployments
  // may wrap request fields in `payload`. Validate either signed wire shape.
  const callback = envelope.payload === undefined ? envelope : envelope.payload;
  if (callback === null || typeof callback !== 'object' || Array.isArray(callback)) {
    throw new OnlyOfficeTokenError();
  }
  const claims = callback as Record<string, unknown>;
  if (
    claims.key !== expectedDocumentKey ||
    typeof claims.status !== 'number' ||
    !Number.isInteger(claims.status) ||
    !CALLBACK_STATUSES.has(claims.status) ||
    (claims.url !== undefined && typeof claims.url !== 'string') ||
    (claims.userdata !== undefined &&
      (typeof claims.userdata !== 'string' ||
        claims.userdata.length > 256 ||
        /[\r\n\0]/.test(claims.userdata))) ||
    ([2, 3, 6, 7].includes(claims.status) && typeof claims.url !== 'string')
  ) {
    throw new OnlyOfficeTokenError();
  }

  return {
    key: claims.key,
    status: claims.status,
    ...(typeof claims.url === 'string' ? { url: claims.url } : {}),
    ...(typeof claims.userdata === 'string' ? { userdata: claims.userdata } : {}),
  };
}

/** Verifies the bearer token ONLYOFFICE sends when fetching a document URL. */
export function verifyOnlyOfficeDownloadToken(
  token: string,
  secret: string,
  expectedUrl: string,
  nowSeconds?: number,
): void {
  assertSecret(secret);
  if (!token || token.length > 16_384 || !expectedUrl || expectedUrl.length > 4_096) {
    throw new OnlyOfficeDownloadTokenError();
  }

  let envelope: string | OnlyOfficeCallbackEnvelope;
  try {
    envelope = jwt.verify(token, secret, {
      algorithms: ['HS256'],
      maxAge: `${MAX_TOKEN_TTL_SECONDS}s`,
      ...(nowSeconds === undefined ? {} : { clockTimestamp: nowSeconds }),
    });
  } catch {
    throw new OnlyOfficeDownloadTokenError();
  }

  if (
    typeof envelope === 'string' ||
    (envelope.operation !== undefined && envelope.operation !== 'download')
  ) {
    throw new OnlyOfficeDownloadTokenError();
  }
  const payload = envelope.payload;
  if (
    payload === null ||
    typeof payload !== 'object' ||
    Array.isArray(payload) ||
    (payload as Record<string, unknown>).url !== expectedUrl
  ) {
    throw new OnlyOfficeDownloadTokenError();
  }
}
