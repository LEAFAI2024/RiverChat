import { z } from 'zod';
import { Router } from 'express';
import { dirname } from 'node:path';
import {
  companyChatPreferences,
  WhatsAppAccessError,
  saveWhatsAppCalls,
  saveWhatsAppCallAvailability,
} from '@librechat/data-schemas';
import type {
  WhatsAppAccount,
  WhatsAppChat,
  WhatsAppMessage,
  WhatsAppPage,
  WhatsAppPreferredChat,
  WhatsAppSyncResponse,
} from 'librechat-data-provider';
import type { WhatsAppPreferenceInput } from 'librechat-data-provider';
import type { WhatsAppMessageQuery } from 'librechat-data-provider';
import type { Request, RequestHandler } from 'express';
import type { Pool, PoolClient } from 'pg';
import type {
  WhatsAppCompanyLineContact,
  WhatsAppCompanyLineDataAccess,
  WhatsAppCompanyLineDataScope,
} from '../whatsapp-company-lines/line-data';
import type { WhatsAppOwner, WhatsAppBinding } from './types';
import type { LeafFailureDiagnostic } from '../login/http';
import type { WhatsAppAvatarConfig } from './avatars';
import {
  normalizeWhatsAppContactQuery,
  readWhatsAppContactIds,
  readWhatsAppContacts,
} from './contacts';
import {
  WhatsAppSourceBatchValidationError,
  type WhatsAppSourceBatchValidationIssue,
} from './store';
import { normalizeWhatsAppChatSearch, normalizeWhatsAppMessageQuery, WhatsAppStore } from './store';
import { canonicalWhatsAppSource, parseWhatsAppBindings, ownedWhatsAppBinding } from './bindings';
import { WhatsAppCompanyLineError } from '../whatsapp-company-lines/types';
import { FoundationError } from '../foundation/types';
import { preferenceInputSchema } from './preferences';
import { captureWhatsAppSource } from './capture';
import { readWhatsAppTimeline } from './timeline';
import { readWhatsAppAvatars } from './avatars';
import { readWhatsAppGroup } from './groups';

interface WhatsAppSourceBatchFailureDiagnostic extends LeafFailureDiagnostic {
  subsystem: 'whatsapp';
  phase: 'source_batch_validation';
  source_batch_issue_count: number;
  source_batch_issues: readonly WhatsAppSourceBatchValidationIssue[];
  source_batch_truncated: boolean;
}

const settingsSchema = z
  .object({
    settings: z
      .object({
        mode: z.enum(['off', 'draft', 'auto']),
        dailySummaryEnabled: z.boolean(),
        voiceTranscriptionEnabled: z.boolean(),
        summaryTime: z.literal('22:00'),
        timeZone: z
          .string()
          .min(1)
          .max(128)
          .refine((timeZone) => {
            try {
              new Intl.DateTimeFormat('en', { timeZone });
              return true;
            } catch {
              return false;
            }
          }),
      })
      .strict(),
    expectedRevision: z.number().int().nonnegative().safe(),
  })
  .strict();

export interface WhatsAppHttpOptions {
  pool: Pool;
  avatars?: WhatsAppAvatarConfig;
  bindings: string | undefined;
  resolveBindings?: () => Promise<readonly WhatsAppBinding[]>;
  resolveBinding?: (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => Promise<WhatsAppBinding>;
  preferredAccount?: (owner: WhatsAppOwner) => Promise<string | undefined>;
  initialMode?: (binding: WhatsAppBinding) => Promise<'off' | 'draft'>;
  capabilities?: {
    dailySummary: boolean;
    manualSend: boolean;
    mediaRetrieval?: boolean;
  };
  authorizeCompanyAdminRead?: (request: Request, owner: WhatsAppOwner) => Promise<boolean>;
  companyLines?: {
    sync: (
      owner: WhatsAppOwner,
      scope: WhatsAppCompanyLineDataScope,
      authorize: (client: PoolClient) => Promise<void>,
    ) => Promise<WhatsAppSyncResponse>;
    listAccounts: (
      owner: WhatsAppOwner,
      companyAdminRead: boolean,
    ) => Promise<readonly WhatsAppAccount[]>;
    listProviderAccountReferences: (tenantId: string) => Promise<readonly string[]>;
    isCompanyAccount: (owner: WhatsAppOwner, accountId: string) => Promise<boolean>;
    resolveReadScope: (
      owner: WhatsAppOwner,
      accountId: string,
      companyAdminRead: boolean,
      client?: PoolClient,
    ) => Promise<WhatsAppCompanyLineDataScope | null>;
    listChats: (
      scope: WhatsAppCompanyLineDataScope,
      access: WhatsAppCompanyLineDataAccess,
      options: {
        search?: string;
        kind?: 'all' | 'direct' | 'group';
        oldestFirst?: boolean;
        cursor?: string;
        unreadOnly?: boolean;
        includePreferences?: boolean;
      },
    ) => Promise<WhatsAppPage<WhatsAppChat | WhatsAppPreferredChat>>;
    readChat: (
      scope: WhatsAppCompanyLineDataScope,
      access: WhatsAppCompanyLineDataAccess,
      chatId: string,
    ) => Promise<WhatsAppChat>;
    readMessages: (
      scope: WhatsAppCompanyLineDataScope,
      access: WhatsAppCompanyLineDataAccess,
      chatId: string,
      cursor?: string,
      query?: WhatsAppMessageQuery,
    ) => Promise<WhatsAppPage<WhatsAppMessage>>;
    readMessage: (
      scope: WhatsAppCompanyLineDataScope,
      access: WhatsAppCompanyLineDataAccess,
      chatId: string,
      messageId: string,
    ) => Promise<WhatsAppMessage>;
    listContacts: (
      scope: WhatsAppCompanyLineDataScope,
      access: WhatsAppCompanyLineDataAccess,
      options: { chatId?: string; search?: string; cursor?: string },
    ) => Promise<WhatsAppPage<WhatsAppCompanyLineContact>>;
  };
  publicOrigin: string;
  requireAuth: RequestHandler;
  context: (request: Request, client?: PoolClient) => Promise<WhatsAppOwner>;
  authorizeFeature?: RequestHandler;
  authorizeWrite: (request: Request, owner: WhatsAppOwner, client: PoolClient) => Promise<void>;
  assertLegacySourceWritable?: (
    request: Request,
    owner: WhatsAppOwner,
    accountId: string,
    client: PoolClient,
  ) => Promise<void>;
  includeReplyText?: () => Promise<boolean>;
  reportFailure: (code: string, diagnostic?: LeafFailureDiagnostic) => void;
}

function statusFor(code: string): number {
  switch (code) {
    case 'WHATSAPP_COMPANY_POLICY_REQUIRED':
      return 409;
    case 'WHATSAPP_COMPANY_POLICY_ADMIN_ONLY':
      return 403;
    case 'SESSION_INVALID':
      return 401;
    case 'WHATSAPP_ACCOUNT_NOT_FOUND':
    case 'WHATSAPP_CHAT_NOT_FOUND':
    case 'WHATSAPP_GROUP_NOT_FOUND':
    case 'WHATSAPP_MESSAGE_NOT_FOUND':
    case 'WHATSAPP_CONTACT_NOT_FOUND':
      return 404;
    case 'WHATSAPP_CURSOR_INVALID':
      return 400;
    case 'WHATSAPP_REVISION_CONFLICT':
    case 'WHATSAPP_SYNC_RUNNING':
    case 'WHATSAPP_BINDING_CONFLICT':
    case 'WHATSAPP_SOURCE_UNCLAIMED':
      return 409;
    case 'WHATSAPP_ACCOUNT_QUARANTINED':
    case 'WHATSAPP_ACCOUNT_MIGRATION_READ_ONLY':
      return 423;
    case 'WHATSAPP_REQUEST_FAILED':
    case 'WHATSAPP_SYNC_UNLOCK_FAILED':
      return 500;
    case 'WHATSAPP_SOURCE_UNAVAILABLE':
    case 'WHATSAPP_SOURCE_SCHEMA_UNSUPPORTED':
    case 'WHATSAPP_SOURCE_READ_FAILED':
    case 'WHATSAPP_GROUP_SOURCE_INVALID':
    case 'WHATSAPP_CONTACT_SOURCE_INVALID':
    case 'WHATSAPP_AVATAR_PROVIDER_FAILED':
    case 'WHATSAPP_AVATAR_DOWNLOAD_FAILED':
    case 'WHATSAPP_AVATAR_CACHE_FAILED':
    case 'WHATSAPP_AVATAR_CACHE_INVALID':
    case 'WHATSAPP_AVATAR_STORE_UNAVAILABLE':
    case 'WHATSAPP_AVATAR_SOURCE_INVALID':
    case 'WHATSAPP_AVATAR_IMAGE_INVALID':
    case 'WHATSAPP_AVATAR_RESPONSE_INVALID':
    case 'WHATSAPP_AVATAR_CONFIG_INVALID':
      return 503;
    default:
      return 400;
  }
}

export function createWhatsAppRouter(options: WhatsAppHttpOptions): Router {
  const router = Router();
  const store = new WhatsAppStore(options.pool);
  const bindings = async () =>
    options.resolveBindings ? options.resolveBindings() : parseWhatsAppBindings(options.bindings);
  const resolveOwnedBinding = async (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) =>
    options.resolveBinding
      ? options.resolveBinding(owner, accountId, client)
      : ownedWhatsAppBinding(await bindings(), owner, accountId);
  const ensureAccount = async (binding: WhatsAppBinding) =>
    store.ensureAccount(
      binding,
      options.initialMode ? await options.initialMode(binding) : 'draft',
    );
  let bootstrap: Promise<void> | undefined;
  const initialize = () => {
    if (!bootstrap) {
      bootstrap = store.bootstrap().catch((error) => {
        bootstrap = undefined;
        throw error;
      });
    }
    return bootstrap;
  };
  const companyAccess = async (req: Request) => {
    if (!options.companyLines) return null;
    const owner = await options.context(req);
    const id = z.string().uuid().safeParse(req.params.accountId);
    if (!id.success) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    if (!(await options.companyLines.isCompanyAccount(owner, id.data))) return null;
    const companyAdminRead = (await options.authorizeCompanyAdminRead?.(req, owner)) ?? false;
    const scope = await options.companyLines.resolveReadScope(owner, id.data, companyAdminRead);
    if (!scope) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return { owner, scope, companyAdminRead };
  };
  router.use(options.requireAuth);
  if (options.authorizeFeature) router.use(options.authorizeFeature);
  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method !== 'GET' && req.get('origin') !== options.publicOrigin) {
      res.status(403).json({
        success: false,
        error_code: 'ORIGIN_REJECTED',
        write_allowed: false,
      });
      return;
    }
    next();
  });
  const handle =
    (run: (request: Request) => Promise<object>): RequestHandler =>
    async (req, res) => {
      try {
        res.json(await run(req));
      } catch (error) {
        let code = 'WHATSAPP_REQUEST_FAILED';
        if (error instanceof FoundationError) {
          code = error.code;
        } else if (error instanceof WhatsAppAccessError) {
          code =
            error.code === 'WHATSAPP_ACCESS_DENIED'
              ? 'WHATSAPP_ACCOUNT_NOT_FOUND'
              : 'WHATSAPP_PREFERENCES_INVALID';
        } else if (error instanceof WhatsAppCompanyLineError) {
          if (error.code === 'CHAT_NOT_FOUND') code = 'WHATSAPP_CHAT_NOT_FOUND';
          if (error.code === 'MESSAGE_NOT_FOUND') code = 'WHATSAPP_MESSAGE_NOT_FOUND';
          if (error.code === 'CURSOR_INVALID') code = 'WHATSAPP_CURSOR_INVALID';
        }
        if (error instanceof WhatsAppSourceBatchValidationError) {
          const diagnostic: WhatsAppSourceBatchFailureDiagnostic = {
            subsystem: 'whatsapp',
            phase: 'source_batch_validation',
            source_batch_issue_count: error.diagnostic.issueCount,
            source_batch_issues: error.diagnostic.issues,
            source_batch_truncated: error.diagnostic.truncated,
          };
          options.reportFailure(code, diagnostic);
        } else {
          options.reportFailure(code);
        }
        res
          .status(statusFor(code))
          .json({ success: false, error_code: code, write_allowed: false });
      }
    };
  const personalAccount = async (req: Request) => {
    const owner = await options.context(req);
    const id = z.string().uuid().safeParse(req.params.accountId);
    if (!id.success) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const binding = await resolveOwnedBinding(owner, id.data);
    if (binding.companyLine) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    await initialize();
    await ensureAccount(binding);
    return { owner, binding };
  };
  const account = async (req: Request) => {
    if (await companyAccess(req)) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return personalAccount(req);
  };
  const cursor = (req: Request): string | undefined => {
    if (req.query.cursor === undefined) return undefined;
    if (typeof req.query.cursor !== 'string' || req.query.cursor.length > 4096)
      throw new FoundationError('WHATSAPP_CURSOR_INVALID');
    return req.query.cursor;
  };
  const chatId = (req: Request): string => {
    const parsed = z.string().min(1).max(256).safeParse(req.params.chatId);
    if (!parsed.success || parsed.data !== parsed.data.trim() || parsed.data.includes('\0'))
      throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
    return parsed.data;
  };
  const companyPreferences = async (req: Request, input?: WhatsAppPreferenceInput) => {
    const company = await companyAccess(req);
    if (!company) return null;
    if (input && 'dailySummaryEnabled' in input)
      throw new FoundationError('WHATSAPP_COMPANY_POLICY_ADMIN_ONLY');
    const client = await options.pool.connect();
    let active = false;
    let discard = false;
    const check = async () => {
      const current = await options.context(req, client);
      if (
        current.tenantId !== company.owner.tenantId ||
        current.riverUserId !== company.owner.riverUserId
      )
        throw new FoundationError('SESSION_INVALID');
      if (input) await options.authorizeWrite(req, company.owner, client);
    };
    try {
      await client.query('BEGIN');
      active = true;
      await check();
      const result = await companyChatPreferences(
        client,
        company.scope,
        company.owner.riverUserId,
        chatId(req),
        input,
      );
      await check();
      await client.query('COMMIT');
      active = false;
      return result;
    } catch (error) {
      if (active) {
        try {
          await client.query('ROLLBACK');
        } catch {
          discard = true;
          throw new FoundationError('WHATSAPP_REQUEST_FAILED');
        }
      }
      throw error;
    } finally {
      client.release(discard);
    }
  };
  router.get(
    '/accounts',
    handle(async (req) => {
      const owner = await options.context(req);
      const companyAdminRead = (await options.authorizeCompanyAdminRead?.(req, owner)) ?? false;
      const managedReferences = new Set(
        (await options.companyLines?.listProviderAccountReferences(owner.tenantId)) ?? [],
      );
      const configured = (await bindings()).filter(
        (binding) =>
          binding.tenantId === owner.tenantId &&
          binding.riverUserId === owner.riverUserId &&
          !managedReferences.has(binding.accountId),
      );
      const capabilities = {
        autoReply: false,
        dailySummary: options.capabilities?.dailySummary ?? false,
        mediaRetrieval: options.capabilities?.mediaRetrieval ?? false,
        manualSend: options.capabilities?.manualSend ?? false,
      } as const;
      if (configured.length > 0) {
        await initialize();
        for (const binding of configured) await ensureAccount(binding);
      }
      const ids = new Set(configured.map((binding) => binding.accountId));
      const personalAccounts =
        configured.length === 0
          ? []
          : (await store.accounts(owner)).filter((item) => ids.has(item.id));
      const companyAccounts = [
        ...((await options.companyLines?.listAccounts(owner, companyAdminRead)) ?? []),
      ];
      const accounts = [...personalAccounts, ...companyAccounts];
      const configuredPreferredAccountId = await options.preferredAccount?.(owner);
      if (
        configuredPreferredAccountId !== undefined &&
        !accounts.some((item) => item.id === configuredPreferredAccountId) &&
        !managedReferences.has(configuredPreferredAccountId)
      )
        throw new FoundationError('WHATSAPP_ACCOUNTS_INVALID');
      const assignedCompanyAccounts = companyAccounts.filter(
        (item) => item.kind === 'company' && item.assignedToCurrentUser,
      );
      const preferredAssignedCompany =
        configuredPreferredAccountId !== undefined &&
        assignedCompanyAccounts.some((item) => item.id === configuredPreferredAccountId)
          ? configuredPreferredAccountId
          : undefined;
      const preferredCompanyAccount =
        assignedCompanyAccounts.length === 1
          ? assignedCompanyAccounts[0].id
          : preferredAssignedCompany;
      let preferredAccountId = preferredCompanyAccount;
      if (
        preferredAccountId === undefined &&
        assignedCompanyAccounts.length <= 1 &&
        configuredPreferredAccountId !== undefined &&
        accounts.some((item) => item.id === configuredPreferredAccountId)
      )
        preferredAccountId = configuredPreferredAccountId;
      return {
        accounts,
        capabilities,
        ...(preferredAccountId === undefined ? {} : { preferredAccountId }),
      };
    }),
  );
  router.get(
    '/accounts/:accountId/contacts',
    handle(async (req) => {
      const queryStart = req.originalUrl.indexOf('?');
      const params = new URLSearchParams(
        queryStart === -1 ? '' : req.originalUrl.slice(queryStart + 1),
      );
      const seen = new Set<string>();
      for (const [key] of params) {
        if (!['query', 'cursor', 'chatId'].includes(key) || seen.has(key))
          throw new FoundationError('WHATSAPP_CONTACT_QUERY_INVALID');
        seen.add(key);
      }
      if (req.query.query !== undefined && typeof req.query.query !== 'string')
        throw new FoundationError('WHATSAPP_CONTACT_QUERY_INVALID');
      const query = normalizeWhatsAppContactQuery(req.query.query);
      const pageCursor = cursor(req);
      const requestedChatId = params.get('chatId');
      if (
        requestedChatId !== null &&
        !z
          .string()
          .min(1)
          .max(256)
          .refine((value) => value.trim() === value && !value.includes('\0'))
          .safeParse(requestedChatId).success
      )
        throw new FoundationError('WHATSAPP_CONTACT_QUERY_INVALID');
      const company = await companyAccess(req);
      if (company)
        return options.companyLines!.listContacts(
          company.scope,
          {
            platformUserId: company.owner.riverUserId,
            ...(company.companyAdminRead ? { companyAdminAuthorized: true as const } : {}),
          },
          {
            ...(requestedChatId === null ? {} : { chatId: requestedChatId }),
            search: query,
            cursor: pageCursor,
          },
        );
      if (requestedChatId !== null) throw new FoundationError('WHATSAPP_CONTACT_QUERY_INVALID');
      const { binding } = await account(req);
      return readWhatsAppContacts(store, binding, query, pageCursor);
    }),
  );
  router.get(
    '/accounts/:accountId/contacts/:contactId/chat',
    handle(async (req) => {
      if (Object.keys(req.query).length > 0)
        throw new FoundationError('WHATSAPP_CONTACT_QUERY_INVALID');
      const { binding } = await account(req);
      return store.contactChat(binding, req.params.contactId);
    }),
  );
  router.get(
    ['/accounts/:accountId/chats', '/accounts/:accountId/chats/preferred'],
    handle(async (req) => {
      if (req.query.search !== undefined && typeof req.query.search !== 'string')
        throw new FoundationError('WHATSAPP_SEARCH_INVALID');
      const search = normalizeWhatsAppChatSearch(req.query.search);
      if (Object.keys(req.query).some((key) => key.startsWith('kind[')))
        throw new FoundationError('WHATSAPP_CHAT_FILTER_INVALID');
      const kind = z.enum(['all', 'direct', 'group']).optional().safeParse(req.query.kind);
      if (!kind.success) throw new FoundationError('WHATSAPP_CHAT_FILTER_INVALID');
      const queryStart = req.originalUrl.indexOf('?');
      if (
        queryStart !== -1 &&
        Array.from(new URLSearchParams(req.originalUrl.slice(queryStart + 1)).keys()).some((key) =>
          key.startsWith('sort['),
        )
      )
        throw new FoundationError('WHATSAPP_CHAT_SORT_INVALID');
      const sort = z.enum(['newest', 'oldest']).optional().safeParse(req.query.sort);
      if (!sort.success) throw new FoundationError('WHATSAPP_CHAT_SORT_INVALID');
      const params = new URLSearchParams(
        queryStart === -1 ? '' : req.originalUrl.slice(queryStart + 1),
      );
      const unread = params.getAll('unread');
      if (
        unread.length > 1 ||
        (unread.length === 1 && !['true', 'false'].includes(unread[0])) ||
        Array.from(params.keys()).some((key) => key.startsWith('unread['))
      )
        throw new FoundationError('WHATSAPP_CHAT_FILTER_INVALID');
      const company = await companyAccess(req);
      if (company)
        return options.companyLines!.listChats(
          company.scope,
          {
            platformUserId: company.owner.riverUserId,
            ...(company.companyAdminRead ? { companyAdminAuthorized: true as const } : {}),
          },
          {
            search,
            kind: kind.data,
            oldestFirst: sort.data === 'oldest',
            cursor: cursor(req),
            unreadOnly: unread[0] === 'true',
            includePreferences: req.path.endsWith('/chats/preferred'),
          },
        );
      const { owner, binding } = await account(req);
      const read = req.path.endsWith('/chats/preferred')
        ? store.preferredChats.bind(store)
        : store.chats.bind(store);
      return read(
        owner,
        binding.accountId,
        cursor(req),
        search,
        kind.data,
        sort.data,
        binding,
        unread[0] === 'true',
      );
    }),
  );
  router.get(
    '/accounts/:accountId/chats/:chatId',
    handle(async (req) => {
      if (Object.keys(req.query).length > 0) throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
      const company = await companyAccess(req);
      if (!company) {
        const exactChatId = chatId(req);
        const { binding } = await personalAccount(req);
        return store.readCapturedChat(binding, exactChatId);
      }
      return options.companyLines!.readChat(
        company.scope,
        {
          platformUserId: company.owner.riverUserId,
          ...(company.companyAdminRead ? { companyAdminAuthorized: true as const } : {}),
        },
        chatId(req),
      );
    }),
  );
  router.get(
    '/accounts/:accountId/chats/:chatId/preferences',
    handle(async (req) => {
      if (Object.keys(req.query).length) throw new FoundationError('WHATSAPP_PREFERENCES_INVALID');
      const company = await companyPreferences(req);
      if (company) return company;
      const { owner, binding } = await account(req);
      return store.preferences(owner, binding.accountId, chatId(req));
    }),
  );
  router.patch(
    '/accounts/:accountId/chats/:chatId/preferences',
    handle(async (req) => {
      const input = preferenceInputSchema.safeParse(req.body);
      if (!input.success || Object.keys(req.query).length)
        throw new FoundationError('WHATSAPP_PREFERENCES_INVALID');
      const company = await companyPreferences(req, input.data);
      if (company) return company;
      const { owner, binding } = await account(req);
      return store.preferences(
        owner,
        binding.accountId,
        chatId(req),
        input.data,
        async (client) => {
          const current = await options.context(req, client);
          if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
            throw new FoundationError('SESSION_INVALID');
          const currentBinding = await resolveOwnedBinding(owner, binding.accountId, client);
          if (
            currentBinding.tenantId !== binding.tenantId ||
            currentBinding.riverUserId !== binding.riverUserId ||
            currentBinding.storePath !== binding.storePath
          )
            throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          await options.authorizeWrite(req, owner, client);
        },
      );
    }),
  );
  router.get(
    '/accounts/:accountId/chats/:chatId/timeline',
    handle(async (req) => {
      const company = await companyAccess(req);
      const chat = chatId(req);
      if (company)
        return readWhatsAppTimeline(
          options.pool,
          {
            kind: 'company',
            tenantId: company.scope.tenantId,
            lineId: company.scope.lineId,
            generation: company.scope.identityGeneration,
            userId: company.owner.riverUserId,
            adminRead: company.companyAdminRead === true,
          },
          chat,
          cursor(req),
        );
      const { owner, binding } = await account(req);
      const page = await readWhatsAppTimeline(
        options.pool,
        {
          kind: 'personal',
          tenantId: owner.tenantId,
          userId: owner.riverUserId,
          accountId: binding.accountId,
        },
        chat,
        cursor(req),
      );
      const originals = page.items.flatMap((item) =>
        item.kind === 'message' ? [item.message] : [],
      );
      const names = await store.currentMessageNames(owner, binding.accountId, originals, binding);
      let index = 0;
      return {
        ...page,
        items: page.items.map((item) =>
          item.kind === 'message' ? { ...item, message: names[index++] } : item,
        ),
      };
    }),
  );
  router.get(
    '/accounts/:accountId/chats/:chatId/messages',
    handle(async (req) => {
      const queryStart = req.originalUrl.indexOf('?');
      const params = new URLSearchParams(
        queryStart === -1 ? '' : req.originalUrl.slice(queryStart + 1),
      );
      const allowed = new Set(['cursor', 'search', 'type', 'senderId', 'after', 'before']);
      const seen = new Set<string>();
      const query: WhatsAppMessageQuery = {};
      for (const [key, value] of params) {
        if (!allowed.has(key) || seen.has(key))
          throw new FoundationError('WHATSAPP_MESSAGE_QUERY_INVALID');
        seen.add(key);
        if (key !== 'cursor') Object.assign(query, { [key]: value });
      }
      const filters = normalizeWhatsAppMessageQuery(query);
      const company = await companyAccess(req);
      if (company)
        return options.companyLines!.readMessages(
          company.scope,
          {
            platformUserId: company.owner.riverUserId,
            ...(company.companyAdminRead ? { companyAdminAuthorized: true as const } : {}),
          },
          chatId(req),
          cursor(req),
          filters,
        );
      const { owner, binding } = await account(req);
      return store.messages(owner, binding.accountId, chatId(req), cursor(req), filters, binding);
    }),
  );
  router.get(
    '/accounts/:accountId/chats/:chatId/group',
    handle(async (req) => {
      const { binding } = await account(req);
      return readWhatsAppGroup(store, binding, chatId(req));
    }),
  );
  router.get(
    '/accounts/:accountId/chats/:chatId/messages/:messageId',
    handle(async (req) => {
      const messageId = z.string().min(1).max(512).safeParse(req.params.messageId);
      if (!messageId.success) throw new FoundationError('WHATSAPP_MESSAGE_NOT_FOUND');
      const company = await companyAccess(req);
      if (company)
        return options.companyLines!.readMessage(
          company.scope,
          {
            platformUserId: company.owner.riverUserId,
            ...(company.companyAdminRead ? { companyAdminAuthorized: true as const } : {}),
          },
          chatId(req),
          messageId.data,
        );
      const { owner, binding } = await account(req);
      return store.message(owner, binding.accountId, chatId(req), messageId.data, binding);
    }),
  );
  router.patch(
    '/accounts/:accountId/settings',
    handle(async (req) => {
      const input = settingsSchema.safeParse(req.body);
      if (!input.success) throw new FoundationError('WHATSAPP_SETTINGS_INVALID');
      const { owner, binding } = await account(req);
      return store.settings(
        owner,
        binding.accountId,
        input.data.settings,
        input.data.expectedRevision,
        (client) => options.authorizeWrite(req, owner, client),
      );
    }),
  );
  router.post(
    '/accounts/:accountId/avatars',
    handle(async (req) => {
      const input = z
        .object({ chatIds: z.array(z.string().min(1).max(256)).min(1).max(50) })
        .strict()
        .refine(({ chatIds }) => new Set(chatIds).size === chatIds.length)
        .safeParse(req.body);
      if (!input.success || Object.keys(req.query).length || !options.avatars)
        throw new FoundationError('WHATSAPP_AVATAR_INPUT_INVALID');
      const { owner, binding } = await account(req);
      if (input.data.chatIds.some((id) => id !== id.trim() || id.includes('\0')))
        throw new FoundationError('WHATSAPP_AVATAR_INPUT_INVALID');
      const sourcePath = canonicalWhatsAppSource(binding);
      const verifyAvatarSource = async () => {
        const currentSourcePath = canonicalWhatsAppSource(binding);
        await store.verifySource(owner, binding.accountId, currentSourcePath);
        if (currentSourcePath !== sourcePath)
          throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
      };
      await store.verifySource(owner, binding.accountId, sourcePath);
      const captured = await store.capturedChatIds(owner, binding.accountId, input.data.chatIds);
      const contactCandidates = input.data.chatIds.filter((id) => !captured.has(id));
      await verifyAvatarSource();
      const contacts = readWhatsAppContactIds(sourcePath, contactCandidates);
      const allowed = new Set([...captured, ...contacts]);
      const readableIds = input.data.chatIds.filter((id) => allowed.has(id));
      let readable: Awaited<ReturnType<typeof readWhatsAppAvatars>> = [];
      if (readableIds.length > 0) {
        await verifyAvatarSource();
        // Use the resolved directory so a later change to a configured symlink
        // cannot redirect wacli to a different account while this request runs.
        readable = await readWhatsAppAvatars(
          options.avatars,
          { ...binding, storePath: dirname(sourcePath) },
          readableIds,
        );
        await verifyAvatarSource();
      }
      const byId = new Map(readable.map((item) => [item.chatId, item]));
      return {
        items: input.data.chatIds.map(
          (chatId) =>
            byId.get(chatId) ?? {
              chatId,
              errorCode: 'WHATSAPP_AVATAR_CONTACT_UNAVAILABLE' as const,
            },
        ),
      };
    }),
  );
  router.post(
    '/accounts/:accountId/sync',
    handle(async (req) => {
      if (!z.object({}).strict().safeParse(req.body).success)
        throw new FoundationError('WHATSAPP_SYNC_INPUT_INVALID');
      const company = await companyAccess(req);
      if (company) {
        return options.companyLines!.sync(company.owner, company.scope, async (client) => {
          const current = await options.context(req, client);
          if (
            current.tenantId !== company.owner.tenantId ||
            current.riverUserId !== company.owner.riverUserId
          )
            throw new FoundationError('SESSION_INVALID');
          await options.authorizeWrite(req, company.owner, client);
        });
      }
      const { owner, binding } = await account(req);
      return captureWhatsAppSource({
        pool: options.pool,
        store,
        binding,
        includeReplyText: (await options.includeReplyText?.()) === true,
        reportCallSourceError: (code) => {
          try {
            options.reportFailure(code);
          } catch {
            process.emitWarning('WhatsApp call diagnostics unavailable', {
              code: 'WHATSAPP_DIAGNOSTICS_FAILED',
            });
          }
        },
        captureCallBatch: (calls, client) =>
          saveWhatsAppCalls(
            client,
            {
              kind: 'personal',
              tenantId: owner.tenantId,
              userId: owner.riverUserId,
              accountId: binding.accountId,
            },
            calls,
          ),
        saveCallAvailability: (available, client) =>
          saveWhatsAppCallAvailability(
            client,
            {
              kind: 'personal',
              tenantId: owner.tenantId,
              userId: owner.riverUserId,
              accountId: binding.accountId,
            },
            available,
          ),
        authorize: async (client) => {
          const current = await options.context(req, client);
          if (current.tenantId !== owner.tenantId || current.riverUserId !== owner.riverUserId)
            throw new FoundationError('SESSION_INVALID');
          await options.authorizeWrite(req, owner, client);
          await options.assertLegacySourceWritable?.(req, owner, binding.accountId, client);
        },
      });
    }),
  );
  return router;
}
