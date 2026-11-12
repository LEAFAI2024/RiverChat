import { z } from 'zod';
import type { PrivateEmailSendReservation } from '@librechat/data-schemas';
import type { PrivateEmailSendContent } from './sendApproval';
import type { RoundcubeReadSession } from './readTransport';
import { PRIVATE_DRAFT_MIME_MAX_BYTES } from './draftMime';
import { parseRoundcubeBase } from './identityTransport';
import { readBoundedUtf8 } from './response';

type Dispatch = {
  reservation: Readonly<PrivateEmailSendReservation>;
  content: Readonly<PrivateEmailSendContent>;
  beforeDispatch: () => Promise<void>;
};

export type RoundcubeSentReference = { folder: string; uid: string; uidValidity: string };
export type RoundcubeEmailSendResult = {
  status: 'accepted';
  sentReference: RoundcubeSentReference;
};

type Dependencies = {
  baseUrl: string;
  fetch: (url: URL, init: RequestInit) => Promise<Response>;
  maxCookieHeaderBytes: number;
  issueGrant: (input: {
    mime: Buffer;
    cookie: string;
    reservation: Readonly<PrivateEmailSendReservation>;
    envelope: { from: string; recipients: readonly string[] };
  }) => Promise<string>;
};

const reservationSchema = z.object({
  operationId: z.string().uuid(),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
});
const tokenSchema = z.strictObject({ token: z.string().regex(/^[A-Za-z0-9]{16,128}$/) });
const imapIdSchema = z
  .string()
  .regex(/^[1-9][0-9]{0,9}$/)
  .refine((value) => Number(value) <= 0xffffffff);
const sentReferenceSchema: z.ZodType<RoundcubeSentReference> = z.strictObject({
  folder: z
    .string()
    .min(1)
    .max(255)
    .refine((value) => !/\p{Cc}/u.test(value)),
  uid: imapIdSchema,
  uidValidity: imapIdSchema,
});
const receiptSchema = z.strictObject({ accepted: z.literal(true), sent: sentReferenceSchema });
const jsonContent = /^application\/json(?:\s*;\s*charset\s*=\s*(?:utf-8|"utf-8"))?\s*$/i;
const MAX_COOKIE_HEADER_BYTES = 16 * 1024;

/** Uses Roundcube's configured SMTP session and dispatches the approved MIME once. */
export function createRoundcubeEmailSendTransport(deps: Dependencies) {
  const base = parseRoundcubeBase(deps.baseUrl);
  if (
    !Number.isSafeInteger(deps.maxCookieHeaderBytes) ||
    deps.maxCookieHeaderBytes <= 0 ||
    deps.maxCookieHeaderBytes > MAX_COOKIE_HEADER_BYTES ||
    typeof deps.issueGrant !== 'function'
  ) {
    throw new Error('EMAIL_SEND_CONFIGURATION_INVALID');
  }
  const target = (action: string) => {
    const url = new URL(base);
    url.search = new URLSearchParams({ _task: 'mail', _action: action }).toString();
    return url;
  };
  const readCookies = (response: Response) => {
    const values = response.headers.getSetCookie();
    if (
      values.some((value) => /[\r\n]/.test(value)) ||
      values.reduce((size, value) => size + Buffer.byteLength(value, 'utf8'), 0) >
        deps.maxCookieHeaderBytes
    ) {
      throw new Error('EMAIL_SEND_RESPONSE_INVALID');
    }
    return values;
  };
  const cookieHeader = (session: RoundcubeReadSession) => {
    const value = session.cookieHeader();
    if (
      !value ||
      /[\r\n]/.test(value) ||
      Buffer.byteLength(value, 'utf8') > deps.maxCookieHeaderBytes
    ) {
      throw new Error('EMAIL_SEND_SESSION_INVALID');
    }
    return value;
  };

  return async (
    session: RoundcubeReadSession,
    envelope: { from: string; recipients: string[] },
    mime: Buffer,
    dispatch: Dispatch,
    signal?: AbortSignal,
  ): Promise<RoundcubeEmailSendResult> => {
    const parsedEnvelope = z
      .strictObject({
        from: z.string().email().max(254),
        recipients: z.array(z.string().email().max(254)).min(1).max(150),
      })
      .safeParse(envelope);
    if (
      !parsedEnvelope.success ||
      new Set(parsedEnvelope.data.recipients).size !== parsedEnvelope.data.recipients.length ||
      !Buffer.isBuffer(mime) ||
      mime.length === 0 ||
      mime.length > PRIVATE_DRAFT_MIME_MAX_BYTES ||
      !reservationSchema.safeParse(dispatch.reservation).success ||
      typeof dispatch.beforeDispatch !== 'function' ||
      signal?.aborted
    ) {
      throw new Error('EMAIL_SEND_INVALID');
    }
    if (
      parsedEnvelope.data.from !== dispatch.content.envelopeFrom ||
      JSON.stringify(parsedEnvelope.data.recipients) !==
        JSON.stringify(dispatch.content.envelopeRecipients)
    ) {
      throw new Error('EMAIL_SEND_INVALID');
    }

    const tokenResponse = await deps.fetch(target('plugin.riverchat_read_token'), {
      method: 'GET',
      headers: { accept: 'application/json', cookie: cookieHeader(session) },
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
      throw new Error('EMAIL_SEND_TOKEN_UNAVAILABLE');
    }
    const tokenCookies = readCookies(tokenResponse);
    const tokenText = await readBoundedUtf8(tokenResponse, 512, 'EMAIL_SEND_TOKEN_UNAVAILABLE');
    let tokenValue: unknown;
    try {
      tokenValue = JSON.parse(tokenText);
    } catch {
      throw new Error('EMAIL_SEND_TOKEN_UNAVAILABLE');
    }
    const token = tokenSchema.safeParse(tokenValue);
    if (!token.success) throw new Error('EMAIL_SEND_TOKEN_UNAVAILABLE');
    if (tokenCookies.length) {
      session.updateCookies(tokenCookies);
      await session.verifyIdentity();
    }
    const cookie = cookieHeader(session);
    const grant = await deps.issueGrant({
      mime: Buffer.from(mime),
      cookie,
      reservation: dispatch.reservation,
      envelope: {
        from: parsedEnvelope.data.from,
        recipients: [...parsedEnvelope.data.recipients],
      },
    });
    if (typeof grant !== 'string' || !/^[A-Za-z0-9_-]{44,2048}$/.test(grant)) {
      throw new Error('EMAIL_SEND_GRANT_UNAVAILABLE');
    }
    if (signal?.aborted) throw new Error('EMAIL_SEND_CANCELLED');

    // This is the last host-side authorization/journal gate before the one SMTP dispatch.
    await dispatch.beforeDispatch();
    if (signal?.aborted) throw new Error('EMAIL_SEND_OUTCOME_UNCERTAIN');
    try {
      const response = await deps.fetch(target('plugin.riverchat_send'), {
        method: 'POST',
        headers: {
          accept: 'application/json',
          'content-type': 'application/json',
          'x-roundcube-request': token.data.token,
          'x-riverchat-send-grant': grant,
          cookie,
        },
        body: JSON.stringify({
          mime: mime.toString('base64'),
          operationId: dispatch.reservation.operationId,
          from: parsedEnvelope.data.from,
          recipients: parsedEnvelope.data.recipients,
        }),
        redirect: 'manual',
        signal,
      });
      if (
        response.redirected ||
        response.headers.has('location') ||
        response.status !== 200 ||
        !jsonContent.test(response.headers.get('content-type') ?? '')
      ) {
        await response.body?.cancel();
        throw new Error('EMAIL_SEND_OUTCOME_UNCERTAIN');
      }
      const responseCookies = readCookies(response);
      if (responseCookies.length) {
        session.updateCookies(responseCookies);
        await session.verifyIdentity();
      }
      const body = await readBoundedUtf8(response, 1024, 'EMAIL_SEND_OUTCOME_UNCERTAIN');
      let receipt: unknown;
      try {
        receipt = JSON.parse(body);
      } catch {
        throw new Error('EMAIL_SEND_OUTCOME_UNCERTAIN');
      }
      const parsedReceipt = receiptSchema.safeParse(receipt);
      if (!parsedReceipt.success) throw new Error('EMAIL_SEND_OUTCOME_UNCERTAIN');
      return { status: 'accepted', sentReference: parsedReceipt.data.sent };
    } catch {
      // Once the POST may have reached Roundcube, every failure is non-retryable.
      throw new Error('EMAIL_SEND_OUTCOME_UNCERTAIN');
    }
  };
}
