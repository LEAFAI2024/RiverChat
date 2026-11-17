import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { LeafPersonalContactsError, LeafPersonalContactsStore } from '@librechat/data-schemas';
import type {
  PersonalContact,
  PersonalContactCreateInput,
  PersonalContactDuplicateInput,
  PersonalContactDuplicateMatch,
  PersonalContactUpdateInput,
  PersonalContactsPage,
} from 'librechat-data-provider';
import type {
  LeafPersonalContactsAuthorize,
  LeafPersonalContactsOwner,
  PersonalContactSourceImageData,
} from '@librechat/data-schemas';
import type { Request } from 'express';
import type { PoolClient } from 'pg';
import type { AuthContext } from '../foundation/types';
import { FoundationError, validateContext } from '../foundation/types';

const text = (max: number, required = false) =>
  z
    .string()
    .max(max)
    .refine(
      (value) => value === value.trim() && !value.includes('\0') && (!required || value.length > 0),
    );
const point = z.object({ label: text(80, true).optional(), value: text(2048, true) }).strict();
const points = z.array(point).max(20);
const roles = z
  .array(text(80, true))
  .max(20)
  .refine((value) => new Set(value).size === value.length);
const createSchema = z
  .object({
    displayName: text(256, true),
    organization: text(256, true).optional(),
    jobTitle: text(256, true).optional(),
    phones: points.optional(),
    emails: points.optional(),
    addresses: points.optional(),
    websites: points.optional(),
    sourceKind: z.enum(['manual', 'business_card']),
    relationshipRoles: roles.optional(),
  })
  .strict();
const updateSchema = z
  .object({
    displayName: text(256, true).optional(),
    organization: text(256, true).nullable().optional(),
    jobTitle: text(256, true).nullable().optional(),
    phones: points.optional(),
    emails: points.optional(),
    addresses: points.optional(),
    websites: points.optional(),
    relationshipRoles: roles.optional(),
  })
  .strict()
  .refine((value) => Object.keys(value).length > 0);
const duplicateSchema = z.object({ phones: points.optional(), emails: points.optional() }).strict();

const storeCodes: Record<string, string> = {
  LEAF_PERSONAL_CONTACTS_INVALID_OWNER: 'SESSION_INVALID',
  LEAF_PERSONAL_CONTACTS_INVALID_INPUT: 'CONTACTS_PERSONAL_REQUEST_INVALID',
  LEAF_PERSONAL_CONTACTS_INVALID_CURSOR: 'CONTACTS_PERSONAL_CURSOR_INVALID',
  LEAF_PERSONAL_CONTACT_NOT_FOUND: 'CONTACTS_PERSONAL_NOT_FOUND',
  LEAF_PERSONAL_CONTACT_ROW_INVALID: 'CONTACTS_PERSONAL_ROW_INVALID',
  LEAF_PERSONAL_CONTACT_IDEMPOTENCY_CONFLICT: 'CONTACTS_PERSONAL_IDEMPOTENCY_CONFLICT',
  LEAF_PERSONAL_CONTACTS_ROLLBACK_FAILED: 'CONTACTS_PERSONAL_DATABASE_FAILED',
};

function ownerFields(context: AuthContext): LeafPersonalContactsOwner {
  try {
    validateContext(context);
  } catch {
    throw new FoundationError('SESSION_INVALID');
  }
  return { tenantId: context.tenantId, riverUserId: context.riverUserId };
}

/** Exposes Agent-side contact creation only on authenticated, resumable user chat requests. */
export function isInteractiveResumableAgentRequest(req: Request): boolean {
  const pathname = (req.originalUrl || req.url).split('?', 1)[0].replace(/\/+$/, '');
  const isPrimaryStart = pathname.endsWith('/api/agents/chat/agents');
  const isResume = pathname.endsWith('/api/agents/chat/resume');
  const endpointOption = req.body?.endpointOption as { endpoint?: unknown } | undefined;
  const internalRequest = req as Request & { _isSocialAgentTrigger?: boolean };
  if (!isPrimaryStart && !isResume) return false;
  if (isPrimaryStart && endpointOption?.endpoint !== 'agents') return false;
  if (isResume && req.body?.endpoint !== 'agents') return false;
  if (endpointOption?.endpoint !== undefined && endpointOption.endpoint !== 'agents') return false;
  if (
    internalRequest._isSocialAgentTrigger === true ||
    req.body?.scheduleId != null ||
    req.body?.schedule_id != null ||
    req.body?.triggerId != null ||
    req.body?.trigger_id != null
  )
    return false;
  return true;
}

function sameContext(left: AuthContext, right: AuthContext): boolean {
  return (
    left.tenantId === right.tenantId &&
    left.riverUserId === right.riverUserId &&
    left.leafUserId === right.leafUserId &&
    left.sessionId === right.sessionId
  );
}

function mapError(error: unknown): never {
  if (error instanceof LeafPersonalContactsError)
    throw new FoundationError(storeCodes[error.code] ?? 'CONTACTS_PERSONAL_DATABASE_FAILED');
  throw error;
}

/** Service shared by the HTTP controller and explicitly confirmed Agent saves. */
export class PersonalContactsService {
  constructor(private readonly store: LeafPersonalContactsStore) {}

  async bootstrap(): Promise<void> {
    try {
      await this.store.bootstrap();
    } catch (error) {
      mapError(error);
    }
  }

  async list(
    context: AuthContext,
    search: string,
    limit: number,
    cursor: string | undefined,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContactsPage> {
    try {
      return await this.store.list(ownerFields(context), search, limit, cursor, authorize);
    } catch (error) {
      mapError(error);
    }
  }

  async get(
    context: AuthContext,
    contactId: string,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContact> {
    try {
      return await this.store.get(ownerFields(context), contactId, authorize);
    } catch (error) {
      mapError(error);
    }
  }

  async create(
    context: AuthContext,
    input: PersonalContactCreateInput,
    authorize: LeafPersonalContactsAuthorize,
    assistantOperationKey?: string,
    sourceImage?: PersonalContactSourceImageData,
  ): Promise<PersonalContact> {
    const parsed = createSchema.safeParse(input);
    if (!parsed.success) throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
    try {
      const owner = ownerFields(context);
      const contactId = randomUUID();
      if (assistantOperationKey === undefined && sourceImage === undefined)
        return await this.store.create(owner, contactId, parsed.data, authorize);
      return await this.store.create(
        owner,
        contactId,
        parsed.data,
        authorize,
        assistantOperationKey,
        sourceImage,
      );
    } catch (error) {
      mapError(error);
    }
  }

  async getSourceImage(
    context: AuthContext,
    contactId: string,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContactSourceImageData> {
    try {
      return await this.store.getSourceImage(ownerFields(context), contactId, authorize);
    } catch (error) {
      mapError(error);
    }
  }

  async update(
    context: AuthContext,
    contactId: string,
    patch: PersonalContactUpdateInput,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContact> {
    const parsed = updateSchema.safeParse(patch);
    if (!parsed.success) throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
    try {
      return await this.store.update(ownerFields(context), contactId, parsed.data, authorize);
    } catch (error) {
      mapError(error);
    }
  }

  async delete(
    context: AuthContext,
    contactId: string,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<void> {
    try {
      await this.store.delete(ownerFields(context), contactId, authorize);
    } catch (error) {
      mapError(error);
    }
  }

  async duplicateCheck(
    context: AuthContext,
    input: PersonalContactDuplicateInput,
    authorize: LeafPersonalContactsAuthorize,
  ): Promise<PersonalContactDuplicateMatch[]> {
    const parsed = duplicateSchema.safeParse(input);
    if (!parsed.success) throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
    try {
      return await this.store.findDuplicates(
        ownerFields(context),
        parsed.data.phones ?? [],
        parsed.data.emails ?? [],
        authorize,
      );
    } catch (error) {
      mapError(error);
    }
  }
}

export interface PersonalContactAssistantPort {
  createContact(
    input: PersonalContactCreateInput,
    stableToolCallId: string,
  ): Promise<PersonalContact>;
}

/** Binds an Agent-side confirmed save to one request's authenticated LEAF context. */
export function createPersonalContactAssistantPort(options: {
  service: PersonalContactsService;
  owner: AuthContext;
  context: (client?: PoolClient) => Promise<AuthContext>;
  authorizeWrite: (owner: AuthContext, client: PoolClient) => Promise<void>;
  assertActive: () => void;
  ensureReady: () => Promise<void>;
  resolveSourceImage: () => Promise<PersonalContactSourceImageData | null>;
}): PersonalContactAssistantPort {
  ownerFields(options.owner);
  return {
    createContact: async (input, stableToolCallId) => {
      options.assertActive();
      if (!stableToolCallId || stableToolCallId.length > 256 || stableToolCallId.includes('\0'))
        throw new FoundationError('CONTACTS_PERSONAL_REQUEST_INVALID');
      await options.ensureReady();
      options.assertActive();
      let sourceImage: PersonalContactSourceImageData | undefined;
      if (input.sourceKind === 'business_card') {
        const resolvedImage = await options.resolveSourceImage();
        options.assertActive();
        if (!resolvedImage) throw new FoundationError('CONTACTS_PERSONAL_CARD_IMAGE_REQUIRED');
        sourceImage = resolvedImage;
      }
      const operationKey = createHash('sha256').update(stableToolCallId).digest('hex');
      return options.service.create(
        options.owner,
        input,
        async (client) => {
          options.assertActive();
          const current = await options.context(client as PoolClient);
          if (!sameContext(current, options.owner)) throw new FoundationError('SESSION_INVALID');
          await options.authorizeWrite(current, client as PoolClient);
          options.assertActive();
        },
        operationKey,
        sourceImage,
      );
    },
  };
}
