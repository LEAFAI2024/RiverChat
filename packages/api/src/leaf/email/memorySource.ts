import { z } from 'zod';
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { PrivateEmailSource } from './sourceRef';
import type { PrivateEmailActor } from './private';
import { createPrivateEmailSourceReferences } from './sourceRef';
import { privateEmailResponses } from './input';

export type PrivateEmailMemoryContext = {
  scope: 'private_personal';
  tenantId: string;
  ownerUserId: string;
  sessionId: string;
  projectId: string | null;
  conversationId: string;
  mailboxId: string;
  requestSurface: 'memory';
};

const contextSchema: z.ZodType<PrivateEmailMemoryContext> = z
  .object({
    scope: z.literal('private_personal'),
    tenantId: z.string().min(1).max(128),
    ownerUserId: z.string().min(1).max(128),
    sessionId: z.string().min(1).max(128),
    projectId: z.string().min(1).max(128).nullable(),
    conversationId: z.string().min(1).max(128),
    mailboxId: z.string().min(1).max(128),
    requestSurface: z.literal('memory'),
  })
  .strict();

export type PrivateEmailMemorySourceReference = {
  handle: string;
  sourceId: string;
  sourceRevision: string;
};

export type PrivateEmailMemorySourceError =
  | 'EMAIL_SOURCE_INVALID'
  | 'EMAIL_SOURCE_DENIED'
  | 'EMAIL_SOURCE_STALE'
  | 'EMAIL_SOURCE_UNAVAILABLE'
  | 'EMAIL_SOURCE_RESPONSE_INVALID'
  | 'EMAIL_SOURCE_TOO_LARGE';

type Failure = { ok: false; error: { code: PrivateEmailMemorySourceError } };
type SourceReferences = ReturnType<typeof createPrivateEmailSourceReferences>;
type Dependencies = {
  sourceReferences: SourceReferences;
  /** A persistent deployment key, independent of user-supplied context. */
  scopeKey: Buffer;
  /** Context must come from the authenticated Memory server, never model or browser input. */
  memoryScopeGuard: (context: PrivateEmailMemoryContext) => Promise<boolean>;
  /** Resolve and revalidate the real request-bound LEAF session, never the Memory session ID. */
  resolveEmailActor: (context: PrivateEmailMemoryContext) => Promise<PrivateEmailActor | null>;
  /**
   * Re-read under current authorization. Source identity must be independently verified:
   * mailbox ownership/revision from the repository, folder/UIDVALIDITY/UID/messageRevision
   * from the provider or verified server state. Never echo the requested source as proof.
   */
  readMessage: (
    context: PrivateEmailMemoryContext,
    source: PrivateEmailSource,
    actor: PrivateEmailActor,
  ) => Promise<{ source: PrivateEmailSource; data: unknown }>;
  maxResponseBytes: number;
};

const failure = (code: PrivateEmailMemorySourceError): Failure => ({ ok: false, error: { code } });

function parseContext(candidate: unknown): PrivateEmailMemoryContext | null {
  const parsed = contextSchema.safeParse(candidate);
  if (!parsed.success) return null;
  const { tenantId, ownerUserId, sessionId, projectId, conversationId, mailboxId } = parsed.data;
  if (
    tenantId.trim() !== tenantId ||
    ownerUserId.trim() !== ownerUserId ||
    sessionId.trim() !== sessionId ||
    (projectId !== null && projectId.trim() !== projectId) ||
    conversationId.trim() !== conversationId ||
    mailboxId.trim() !== mailboxId ||
    [tenantId, ownerUserId, sessionId, projectId, conversationId, mailboxId].some(
      (value) =>
        value !== null &&
        [...value].some((char) => {
          const code = char.codePointAt(0);
          return code === undefined || code < 32 || code === 127;
        }),
    )
  ) {
    return null;
  }
  return parsed.data;
}

/** Read-only bridge for Memory to consume a current, owner-bound private email source. */
export function createPrivateEmailMemorySourceAdapter(deps: Dependencies) {
  if (
    !Number.isSafeInteger(deps.maxResponseBytes) ||
    deps.maxResponseBytes <= 0 ||
    !Buffer.isBuffer(deps.scopeKey) ||
    deps.scopeKey.length !== 32 ||
    typeof deps.resolveEmailActor !== 'function'
  ) {
    throw new Error('EMAIL_SOURCE_CONFIGURATION_INVALID');
  }

  const scopeKey = createHmac('sha256', deps.scopeKey)
    .update('private-email-memory-scope-v1')
    .digest();
  const mac = (context: PrivateEmailMemoryContext, purpose: string, value: string) =>
    createHmac('sha256', scopeKey)
      .update(
        JSON.stringify([
          purpose,
          context.tenantId,
          context.ownerUserId,
          context.projectId,
          context.mailboxId,
          context.sessionId,
          context.conversationId,
          value,
        ]),
      )
      .digest('base64url');
  const wrap = (context: PrivateEmailMemoryContext, handle: string) =>
    `m1.${handle}.${mac(context, 'handle', handle)}`;
  const unwrap = (context: PrivateEmailMemoryContext, handle: string): string | null => {
    if (!handle.startsWith('m1.') || Buffer.byteLength(handle, 'utf8') > 4096) return null;
    const separator = handle.lastIndexOf('.');
    if (separator <= 3) return null;
    const inner = handle.slice(3, separator);
    const signature = handle.slice(separator + 1);
    if (!/^[A-Za-z0-9_-]{43}$/.test(signature)) return null;
    const expected = Buffer.from(mac(context, 'handle', inner), 'base64url');
    const supplied = Buffer.from(signature, 'base64url');
    if (
      supplied.toString('base64url') !== signature ||
      supplied.length !== expected.length ||
      !timingSafeEqual(supplied, expected)
    )
      return null;
    return inner;
  };
  const sourceIdentity = (
    context: PrivateEmailMemoryContext,
    sourceId: string,
    revision: string,
  ) => ({
    sourceId: `email-memory:v1:${mac(context, 'source', sourceId)}`,
    sourceRevision: `email-memory-rev:v1:${mac(context, 'revision', revision)}`,
  });

  async function checkMemoryScope(
    context: PrivateEmailMemoryContext,
  ): Promise<'allowed' | 'denied' | 'unavailable'> {
    try {
      return (await deps.memoryScopeGuard({ ...context })) === true ? 'allowed' : 'denied';
    } catch {
      return 'unavailable';
    }
  }

  async function actorFor(context: PrivateEmailMemoryContext): Promise<PrivateEmailActor | null> {
    const actor = await deps.resolveEmailActor({ ...context });
    if (
      !actor ||
      actor.surface !== 'ai' ||
      actor.tenantId !== context.tenantId ||
      actor.userId !== context.ownerUserId ||
      actor.projectId !== context.projectId ||
      actor.conversationId !== context.conversationId ||
      !/^[a-f0-9]{64}$/.test(actor.sessionId)
    )
      return null;
    return Object.freeze({ ...actor });
  }

  return {
    async issueSource(
      candidateContext: unknown,
      candidateSource: unknown,
    ): Promise<{ ok: true; source: PrivateEmailMemorySourceReference } | Failure> {
      const context = parseContext(candidateContext);
      if (!context) return failure('EMAIL_SOURCE_INVALID');
      const candidate = z
        .object({ mailboxId: z.string() })
        .passthrough()
        .safeParse(candidateSource);
      if (!candidate.success || candidate.data.mailboxId !== context.mailboxId)
        return failure('EMAIL_SOURCE_DENIED');
      const scope = await checkMemoryScope(context);
      if (scope !== 'allowed')
        return failure(scope === 'denied' ? 'EMAIL_SOURCE_DENIED' : 'EMAIL_SOURCE_UNAVAILABLE');

      try {
        const actor = await actorFor(context);
        if (!actor) return failure('EMAIL_SOURCE_DENIED');
        const issued = await deps.sourceReferences.issue(actor, candidateSource);
        if (!issued.ok) return failure(issued.code);
        const finalScope = await checkMemoryScope(context);
        if (finalScope !== 'allowed')
          return failure(
            finalScope === 'denied' ? 'EMAIL_SOURCE_DENIED' : 'EMAIL_SOURCE_UNAVAILABLE',
          );
        const currentActor = await actorFor(context);
        if (!currentActor || currentActor.sessionId !== actor.sessionId)
          return failure('EMAIL_SOURCE_DENIED');
        const handle = wrap(context, issued.handle);
        if (Buffer.byteLength(handle, 'utf8') > 4096) return failure('EMAIL_SOURCE_TOO_LARGE');
        return {
          ok: true,
          source: {
            handle,
            ...sourceIdentity(context, issued.sourceId, issued.sourceRevision),
          },
        };
      } catch {
        return failure('EMAIL_SOURCE_UNAVAILABLE');
      }
    },

    async readSource(
      candidateContext: unknown,
      handle: string,
    ): Promise<
      | {
          ok: true;
          source: {
            sourceId: string;
            sourceRevision: string;
            classification: 'private_personal';
            tenantId: string;
            ownerUserId: string;
            projectId: string | null;
            mailboxId: string;
            folder: string;
            uidValidity: string;
            uid: string;
            contentHash: string;
          };
          data: z.infer<(typeof privateEmailResponses)['read']>;
        }
      | Failure
    > {
      const context = parseContext(candidateContext);
      if (!context || typeof handle !== 'string' || handle.length === 0) {
        return failure('EMAIL_SOURCE_INVALID');
      }
      const innerHandle = unwrap(context, handle);
      if (!innerHandle) return failure('EMAIL_SOURCE_INVALID');
      const scope = await checkMemoryScope(context);
      if (scope !== 'allowed')
        return failure(scope === 'denied' ? 'EMAIL_SOURCE_DENIED' : 'EMAIL_SOURCE_UNAVAILABLE');

      try {
        const actor = await actorFor(context);
        if (!actor) return failure('EMAIL_SOURCE_DENIED');
        const resolved = await deps.sourceReferences.resolve(actor, innerHandle);
        if (!resolved.ok) return failure(resolved.code);
        if (resolved.source.mailboxId !== context.mailboxId) return failure('EMAIL_SOURCE_DENIED');
        const fetched = await deps.readMessage({ ...context }, { ...resolved.source }, actor);
        const actual = fetched?.source;
        const expected = resolved.source;
        if (
          !actual ||
          actual.tenantId !== expected.tenantId ||
          actual.ownerUserId !== expected.ownerUserId ||
          actual.mailboxId !== expected.mailboxId ||
          actual.mailboxRevision !== expected.mailboxRevision ||
          actual.folder !== expected.folder ||
          actual.uidValidity !== expected.uidValidity ||
          actual.uid !== expected.uid ||
          actual.messageRevision !== expected.messageRevision
        )
          return failure('EMAIL_SOURCE_STALE');
        const parsed = privateEmailResponses.read.safeParse(fetched.data);
        if (
          !parsed.success ||
          !('message' in parsed.data) ||
          parsed.data.message.uid !== resolved.source.uid
        ) {
          return failure('EMAIL_SOURCE_RESPONSE_INVALID');
        }

        const current = await deps.sourceReferences.resolve(actor, innerHandle);
        if (!current.ok) return failure(current.code);
        if (
          current.sourceId !== resolved.sourceId ||
          current.sourceRevision !== resolved.sourceRevision
        ) {
          return failure('EMAIL_SOURCE_STALE');
        }
        const data = parsed.data as z.infer<(typeof privateEmailResponses)['read']>;
        const contentHash = createHash('sha256').update(JSON.stringify(data)).digest('hex');
        const source = {
          ...sourceIdentity(context, resolved.sourceId, resolved.sourceRevision),
          classification: 'private_personal' as const,
          tenantId: context.tenantId,
          ownerUserId: context.ownerUserId,
          projectId: context.projectId,
          mailboxId: resolved.source.mailboxId,
          folder: resolved.source.folder,
          uidValidity: resolved.source.uidValidity,
          uid: resolved.source.uid,
          contentHash,
        };
        if (Buffer.byteLength(JSON.stringify({ source, data }), 'utf8') > deps.maxResponseBytes) {
          return failure('EMAIL_SOURCE_TOO_LARGE');
        }
        const [finalScope, currentActor] = await Promise.all([
          checkMemoryScope(context),
          actorFor(context),
        ]);
        if (finalScope !== 'allowed')
          return failure(
            finalScope === 'denied' ? 'EMAIL_SOURCE_DENIED' : 'EMAIL_SOURCE_UNAVAILABLE',
          );
        if (!currentActor || currentActor.sessionId !== actor.sessionId)
          return failure('EMAIL_SOURCE_DENIED');
        return { ok: true, source, data };
      } catch {
        return failure('EMAIL_SOURCE_UNAVAILABLE');
      }
    },
  };
}
