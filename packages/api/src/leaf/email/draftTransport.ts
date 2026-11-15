import { z } from 'zod';
import type { PrivateDraftReservation } from '@librechat/data-schemas';
import type { RoundcubeReadSession } from './readTransport';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';
import { parseRoundcubeBase } from './identityTransport';
import { readBoundedUtf8 } from './response';

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxCookieHeaderBytes: number;
  /** The request-scoped host must bind a single-use grant to the message and session. */
  issueGrant: (input: {
    mime: Buffer;
    cookie: string;
    reservation: PrivateDraftReservation;
    operation: 'create' | 'update';
    previous?: { uid: number; uidValidity: number };
  }) => Promise<string>;
};

const receipt = z.strictObject({
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
  folder: z.string().min(1).max(1024).optional(),
});
const reservationSchema = z.object({
  operationId: z.string().uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
const identitySchema = z.strictObject({
  uid: z.number().int().min(1).max(0xffffffff),
  uidValidity: z.number().int().min(1).max(0xffffffff),
});
const knownPrewriteRejection = z.strictObject({
  code: z.enum(['EMAIL_DRAFT_UPDATE_UNSUPPORTED', 'EMAIL_DRAFT_CONFLICT']),
});
const jsonContent = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i;

/** Dispatches exactly once. Caller must retain the journal reservation on uncertainty. */
export function createRoundcubeDraftTransport(deps: Dependencies) {
  const base = parseRoundcubeBase(deps.baseUrl);
  if (
    !Number.isSafeInteger(deps.maxCookieHeaderBytes) ||
    deps.maxCookieHeaderBytes <= 0 ||
    typeof deps.issueGrant !== 'function'
  ) {
    throw new Error('EMAIL_DRAFT_CONFIGURATION_INVALID');
  }
  const cookies = (response: Response) => {
    const values = response.headers.getSetCookie();
    if (
      values.some((value) => /[\r\n]/.test(value)) ||
      values.reduce((size, value) => size + Buffer.byteLength(value, 'utf8'), 0) >
        deps.maxCookieHeaderBytes
    )
      throw new Error('EMAIL_DRAFT_RESPONSE_INVALID');
    return values;
  };
  const header = (session: RoundcubeReadSession) => {
    const value = session.cookieHeader();
    if (
      !value ||
      /[\r\n]/.test(value) ||
      Buffer.byteLength(value, 'utf8') > deps.maxCookieHeaderBytes
    )
      throw new Error('EMAIL_DRAFT_SESSION_INVALID');
    return value;
  };
  const target = (action: string) => {
    const url = new URL(base);
    url.search = new URLSearchParams({ _task: 'mail', _action: action }).toString();
    return url;
  };
  return async (
    session: RoundcubeReadSession,
    input: {
      mime: Buffer;
      reservation: PrivateDraftReservation;
      previous?: { uid: number; uidValidity: number };
    },
    beforeDispatch: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<{ value: unknown; setCookies: string[] }> => {
    if (
      !Buffer.isBuffer(input.mime) ||
      input.mime.length === 0 ||
      input.mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES
    )
      throw new Error('EMAIL_DRAFT_INVALID');
    if (
      !reservationSchema.safeParse(input.reservation).success ||
      (input.previous !== undefined && !identitySchema.safeParse(input.previous).success)
    ) {
      throw new Error('EMAIL_DRAFT_INVALID');
    }
    const tokenResponse = await deps.fetch(target('plugin.riverchat_read_token'), {
      method: 'GET',
      headers: { accept: 'application/json', cookie: header(session) },
      redirect: 'manual',
      signal,
    });
    if (
      tokenResponse.redirected ||
      tokenResponse.headers.has('location') ||
      tokenResponse.status !== 200 ||
      !jsonContent.test(tokenResponse.headers.get('content-type') ?? '')
    ) {
      await tokenResponse.body?.cancel();
      throw new Error('EMAIL_DRAFT_TOKEN_UNAVAILABLE');
    }
    const tokenCookies = cookies(tokenResponse);
    const tokenText = await readBoundedUtf8(tokenResponse, 512, 'EMAIL_DRAFT_TOKEN_UNAVAILABLE');
    const token = z
      .strictObject({ token: z.string().regex(/^[A-Za-z0-9]{16,128}$/) })
      .safeParse(JSON.parse(tokenText));
    if (!token.success) throw new Error('EMAIL_DRAFT_TOKEN_UNAVAILABLE');
    if (tokenCookies.length) {
      session.updateCookies(tokenCookies);
      await session.verifyIdentity();
    }
    const cookie = header(session);
    const grant = await deps.issueGrant({
      mime: input.mime,
      cookie,
      reservation: input.reservation,
      operation: input.previous ? 'update' : 'create',
      ...(input.previous && { previous: input.previous }),
    });
    if (typeof grant !== 'string' || !/^[A-Za-z0-9_-]{44,2048}$/.test(grant)) {
      throw new Error('EMAIL_DRAFT_GRANT_UNAVAILABLE');
    }
    await beforeDispatch();
    if (signal?.aborted) throw new Error('EMAIL_DRAFT_OUTCOME_UNCERTAIN');
    const operation = input.previous ? 'update' : 'create';
    const response = await deps.fetch(target(`plugin.riverchat_draft_${operation}`), {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
        'x-roundcube-request': token.data.token,
        'x-riverchat-draft-grant': grant,
        'x-riverchat-draft-receipt': 'folder-v1',
        cookie,
      },
      body: JSON.stringify({
        mime: input.mime.toString('base64'),
        operationId: input.reservation.operationId,
        ...(input.previous && { previous: input.previous }),
      }),
      redirect: 'manual',
      signal,
    });
    if (
      !response.redirected &&
      !response.headers.has('location') &&
      response.status === 409 &&
      jsonContent.test(response.headers.get('content-type') ?? '')
    ) {
      const body = await readBoundedUtf8(response, 128, 'EMAIL_DRAFT_OUTCOME_UNCERTAIN');
      const rejection = knownPrewriteRejection.safeParse(JSON.parse(body));
      if (rejection.success) throw new Error(rejection.data.code);
      throw new Error('EMAIL_DRAFT_OUTCOME_UNCERTAIN');
    }
    if (
      response.redirected ||
      response.headers.has('location') ||
      response.status !== 200 ||
      !jsonContent.test(response.headers.get('content-type') ?? '')
    ) {
      await response.body?.cancel();
      throw new Error('EMAIL_DRAFT_OUTCOME_UNCERTAIN');
    }
    const setCookies = cookies(response);
    const body = await readBoundedUtf8(response, 8192, 'EMAIL_DRAFT_OUTCOME_UNCERTAIN');
    const parsed = receipt.safeParse(JSON.parse(body));
    if (!parsed.success) throw new Error('EMAIL_DRAFT_OUTCOME_UNCERTAIN');
    return { value: parsed.data, setCookies };
  };
}
