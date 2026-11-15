import { z } from 'zod';
import { createHash } from 'node:crypto';
import type { RoundcubeReadSession } from './readTransport';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';
import { parseRoundcubeBase } from './identityTransport';
import { readBoundedUtf8 } from './response';

const identitySchema = z.strictObject({
  mailboxId: z
    .string()
    .min(1)
    .max(256)
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 256),
  mailboxRevision: z.number().int().positive().safe(),
  folder: z
    .string()
    .min(1)
    .max(1024)
    .refine((v) => Buffer.byteLength(v, 'utf8') <= 1024),
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
});
type Identity = z.infer<typeof identitySchema>;
type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxCookieHeaderBytes: number;
  /** Called only after provider identity verification; host must bind a one-use owner grant. */
  issueGrant: (input: { cookie: string; identity: Identity }) => Promise<string>;
};
const json = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i;

/** Server-only raw draft transport. Caller must authorize owner access before and after read. */
export function createRoundcubeDraftReadTransport(deps: Dependencies) {
  const base = parseRoundcubeBase(deps.baseUrl);
  if (!Number.isSafeInteger(deps.maxCookieHeaderBytes) || deps.maxCookieHeaderBytes < 1) {
    throw new Error('EMAIL_DRAFT_READ_CONFIGURATION_INVALID');
  }
  const header = (session: RoundcubeReadSession) => {
    const cookie = session.cookieHeader();
    if (!cookie || /[\r\n]/.test(cookie) || Buffer.byteLength(cookie) > deps.maxCookieHeaderBytes) {
      throw new Error('EMAIL_DRAFT_READ_SESSION_INVALID');
    }
    return cookie;
  };
  const target = (action: string) => {
    const url = new URL(base);
    url.search = new URLSearchParams({ _task: 'mail', _action: action }).toString();
    return url;
  };
  return async (session: RoundcubeReadSession, input: Identity): Promise<Buffer> => {
    const identity = identitySchema.parse(input);
    await session.verifyIdentity();
    const tokenResponse = await deps.fetch(target('plugin.riverchat_read_token'), {
      method: 'GET',
      headers: { accept: 'application/json', cookie: header(session) },
      redirect: 'manual',
    });
    if (
      tokenResponse.redirected ||
      tokenResponse.headers.has('location') ||
      tokenResponse.status !== 200 ||
      !json.test(tokenResponse.headers.get('content-type') ?? '')
    ) {
      await tokenResponse.body?.cancel();
      throw new Error('EMAIL_DRAFT_READ_TOKEN_UNAVAILABLE');
    }
    const tokenCookies = tokenResponse.headers.getSetCookie();
    if (
      tokenCookies.some((value) => /[\r\n]/.test(value)) ||
      tokenCookies.reduce((sum, value) => sum + Buffer.byteLength(value), 0) >
        deps.maxCookieHeaderBytes
    ) {
      await tokenResponse.body?.cancel();
      throw new Error('EMAIL_DRAFT_READ_TOKEN_UNAVAILABLE');
    }
    const tokenText = await readBoundedUtf8(
      tokenResponse,
      512,
      'EMAIL_DRAFT_READ_TOKEN_UNAVAILABLE',
    );
    const token = z
      .strictObject({ token: z.string().regex(/^[A-Za-z0-9]{16,128}$/) })
      .safeParse(JSON.parse(tokenText));
    if (!token.success) throw new Error('EMAIL_DRAFT_READ_TOKEN_UNAVAILABLE');
    if (tokenCookies.length) session.updateCookies(tokenCookies);
    await session.verifyIdentity();
    const cookie = header(session);
    const grant = await deps.issueGrant({ cookie, identity });
    if (typeof grant !== 'string' || !/^[A-Za-z0-9_-]{43,6144}$/.test(grant))
      throw new Error('EMAIL_DRAFT_READ_GRANT_UNAVAILABLE');
    const response = await deps.fetch(target('plugin.riverchat_draft_read'), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-roundcube-request': token.data.token,
        'x-riverchat-draft-read-grant': grant,
        cookie,
      },
      body: JSON.stringify(identity),
      redirect: 'manual',
    });
    if (
      response.redirected ||
      response.headers.has('location') ||
      response.status !== 200 ||
      !json.test(response.headers.get('content-type') ?? '')
    ) {
      await response.body?.cancel();
      if (response.status === 413) throw new Error('EMAIL_DRAFT_TOO_LARGE');
      if (response.status === 409) throw new Error('EMAIL_DRAFT_CONFLICT');
      throw new Error('EMAIL_DRAFT_READ_UNAVAILABLE');
    }
    const cookies = response.headers.getSetCookie();
    if (
      cookies.some((value) => /[\r\n]/.test(value)) ||
      cookies.reduce((sum, value) => sum + Buffer.byteLength(value), 0) > deps.maxCookieHeaderBytes
    ) {
      await response.body?.cancel();
      throw new Error('EMAIL_DRAFT_READ_UNAVAILABLE');
    }
    const text = await readBoundedUtf8(response, 164_000, 'EMAIL_DRAFT_READ_UNAVAILABLE');
    const parsed = z
      .strictObject({
        mime: z.string().min(1).max(160_000),
        sha256: z.string().regex(/^[a-f0-9]{64}$/),
      })
      .safeParse(JSON.parse(text));
    if (!parsed.success) throw new Error('EMAIL_DRAFT_READ_UNAVAILABLE');
    const mime = Buffer.from(parsed.data.mime, 'base64');
    if (
      mime.length === 0 ||
      mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES ||
      mime.toString('base64') !== parsed.data.mime ||
      createHash('sha256').update(mime).digest('hex') !== parsed.data.sha256
    )
      throw new Error('EMAIL_DRAFT_READ_UNAVAILABLE');
    if (cookies.length) session.updateCookies(cookies);
    await session.verifyIdentity();
    return mime;
  };
}
