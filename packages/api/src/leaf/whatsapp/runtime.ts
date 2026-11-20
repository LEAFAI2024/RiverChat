import { Pool } from 'pg';
import { Router } from 'express';
import type { PoolClient } from 'pg';
import type { WhatsAppCompanyLineDataScope } from '../whatsapp-company-lines/line-data';
import type { WhatsAppUploadTypeDetector } from './uploadSecurity';
import type { WhatsAppOwner, WhatsAppBinding } from './types';
import type { WhatsAppHttpOptions } from './http';
import { parseWacliPhoneIdentityObservation } from '../whatsapp-company-lines/providerIdentity';
import { assertLegacyWhatsAppSourceWritable } from '../whatsapp-company-lines/migration-store';
import { bootstrapWhatsAppCompanyLineSchema } from '../whatsapp-company-lines/postgres';
import { WhatsAppCompanyLineDataStore } from '../whatsapp-company-lines/line-data';
import { WhatsAppCompanyLineStore } from '../whatsapp-company-lines/store';
import { parseWhatsAppBindings, ownedWhatsAppBinding } from './bindings';
import { createWhatsAppConnectionRouter } from './connectionHttp';
import { createWhatsAppSummaryRouter } from './summaryHttp';
import { createWhatsAppSendProvider } from './sendProvider';
import { createWhatsAppUploadRouter } from './uploadHttp';
import { createOpenAISummaryModel } from './summaryModel';
import { createWhatsAppMediaRouter } from './mediaHttp';
import { WhatsAppSummaryWorker } from './summaryWorker';
import { createWhatsAppSendRouter } from './sendHttp';
import { closeWhatsAppSourceReaders } from './source';
import { FoundationError } from '../foundation/types';
import { WhatsAppConnections } from './connection';
import { captureWhatsAppSource } from './capture';
import { WhatsAppSummaryStore } from './summary';
import { createWhatsAppRouter } from './http';
import { WhatsAppUploads } from './uploads';
import { WhatsAppStore } from './store';

interface WhatsAppRuntimeOptions extends Omit<WhatsAppHttpOptions, 'bindings'> {
  env: NodeJS.ProcessEnv;
  detectUploadType?: WhatsAppUploadTypeDetector;
  findNativeUser: (id: string) => Promise<{ provider: string; idOnTheSource?: string } | null>;
}

/** Background consent is account-local; PMS Group permissions do not grant phone access. */
export async function authorizeWhatsAppBackground(
  pool: Pick<Pool, 'query'> | PoolClient,
  owner: WhatsAppOwner,
  findNativeUser: WhatsAppRuntimeOptions['findNativeUser'],
): Promise<void> {
  const identity = await pool.query<{ leaf_user_id: string }>(
    `SELECT b.leaf_user_id FROM leaf_foundation.login_bindings b
     JOIN leaf_foundation.identities i ON i.tenant_id=b.tenant_id
       AND i.river_user_id=b.river_user_id AND i.leaf_user_id=b.leaf_user_id
     WHERE b.tenant_id=$1 AND b.river_user_id=$2`,
    [owner.tenantId, owner.riverUserId],
  );
  if (identity.rows.length !== 1) throw new FoundationError('WHATSAPP_OWNER_UNAVAILABLE');
  const native = await findNativeUser(owner.riverUserId);
  if (
    !native ||
    native.provider !== 'leaf' ||
    native.idOnTheSource !== identity.rows[0].leaf_user_id
  )
    throw new FoundationError('WHATSAPP_OWNER_UNAVAILABLE');
}

/**
 * Receiving is authorized by the active, verified company phone identity, not the employee
 * who paired it. A handover therefore does not stop retention when the line is unassigned.
 */
export async function authorizeWhatsAppCompanyLineBackground(
  client: PoolClient,
  binding: WhatsAppBinding,
  authorizeInitialPairing: () => Promise<void>,
): Promise<void> {
  const result = await client.query<{
    line_id: string;
    generation: number;
    lifecycle: string;
    verified_at: string | null;
    verified_by_user_id: string | null;
    verification_reference: string | null;
  }>(
    `SELECT line_id,generation,lifecycle,
       to_char(verified_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS verified_at,
       verified_by_user_id,verification_reference
     FROM leaf_whatsapp_company.identity_generations
     WHERE tenant_id=$1 AND provider_account_reference=$2
     ORDER BY generation DESC LIMIT 2`,
    [binding.tenantId, binding.accountId],
  );
  if (result.rows.length === 0) {
    await authorizeInitialPairing();
    return;
  }
  const current = result.rows.filter((row) => ['active', 'disconnected'].includes(row.lifecycle));
  if (current.length !== 1 || current[0].lifecycle !== 'active')
    throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
  if (
    !current[0].verified_at ||
    !current[0].verified_by_user_id ||
    !current[0].verification_reference
  )
    throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
}

export async function captureWhatsAppRuntimeSource({
  pool,
  store,
  companyLineStore,
  companyDataStore,
  binding,
  authorize,
  assertPersonalSourceWritable,
}: {
  pool: Pool;
  store: WhatsAppStore;
  companyLineStore: Pick<
    WhatsAppCompanyLineStore,
    'isCompanyProviderAccountReference' | 'resolveActiveProviderAccount'
  >;
  companyDataStore: Pick<
    WhatsAppCompanyLineDataStore,
    'beginSourceScan' | 'capture' | 'finishSourceScan'
  >;
  binding: WhatsAppBinding;
  authorize: (client: PoolClient) => Promise<void>;
  assertPersonalSourceWritable: (binding: WhatsAppBinding, client: PoolClient) => Promise<void>;
}): Promise<void> {
  const client = await pool.connect();
  let companyAccount: boolean;
  try {
    await authorize(client);
    companyAccount = await companyLineStore.isCompanyProviderAccountReference(
      binding.tenantId,
      binding.accountId,
      client,
    );
  } finally {
    client.release();
  }

  if (!companyAccount) {
    const authorizePersonal = async (captureClient: PoolClient) => {
      await authorize(captureClient);
      if (
        await companyLineStore.isCompanyProviderAccountReference(
          binding.tenantId,
          binding.accountId,
          captureClient,
        )
      ) {
        throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
      }
      await assertPersonalSourceWritable(binding, captureClient);
    };
    await captureWhatsAppSource({
      pool,
      store,
      binding,
      authorize: authorizePersonal,
      sourceScopeKey: JSON.stringify([binding.tenantId, binding.riverUserId, binding.accountId]),
      skipUnchanged: true,
    });
    return;
  }

  const scope = await companyLineStore.resolveActiveProviderAccount(
    binding.tenantId,
    binding.accountId,
  );
  if (!scope) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
  await captureWhatsAppSource({
    pool,
    binding,
    authorize,
    sourceScopeKey: JSON.stringify([scope.tenantId, scope.lineId, scope.identityGeneration]),
    beginCaptureScan: (sourceScanId, captureClient) =>
      companyDataStore.beginSourceScan(scope, sourceScanId, authorize, captureClient),
    captureBatch: (batch, captureClient, sourceScanId) =>
      companyDataStore.capture(scope, batch, sourceScanId, authorize, captureClient),
    finishCaptureScan: (sourceScanId, captureClient) =>
      companyDataStore.finishSourceScan(scope, sourceScanId, authorize, captureClient),
    skipUnchanged: true,
  });
}

export function createWhatsAppRuntime(options: WhatsAppRuntimeOptions) {
  const router = Router();
  const store = new WhatsAppStore(options.pool);
  const companyLineStore = new WhatsAppCompanyLineStore(options.pool);
  const companyDataStore = new WhatsAppCompanyLineDataStore(options.pool);
  const summaryStore = new WhatsAppSummaryStore(options.pool);
  const operatorBindings = () => parseWhatsAppBindings(options.env.LEAF_WHATSAPP_BINDINGS);
  const enabled = options.env.LEAF_WHATSAPP_CONNECTIONS_ENABLED === 'true';
  const required = (key: string): string => {
    const value = options.env[key];
    if (!value || value.trim() !== value) throw new FoundationError(`MISSING_${key}`);
    return value;
  };
  const authorizeBackground = (binding: WhatsAppBinding, client: PoolClient) =>
    authorizeWhatsAppCompanyLineBackground(client, binding, () =>
      authorizeWhatsAppBackground(client, binding, options.findNativeUser),
    );
  const authorizeLegacyBackground = (owner: WhatsAppOwner, client: PoolClient) =>
    authorizeWhatsAppBackground(client, owner, options.findNativeUser);
  const assertLegacySourceWritable = async (
    req: Parameters<NonNullable<WhatsAppHttpOptions['assertLegacySourceWritable']>>[0],
    owner: WhatsAppOwner,
    accountId: string,
    client: PoolClient,
  ) => {
    if (options.env.LEAF_WHATSAPP_COMPANY_LINES_ENABLED !== 'true') return;
    if (await companyLineStore.isCompanyProviderAccountReference(owner.tenantId, accountId, client))
      return;
    await assertLegacyWhatsAppSourceWritable(client, {
      tenantId: owner.tenantId,
      riverUserId: owner.riverUserId,
      accountId,
    });
  };
  const resolveBindings = async (client?: PoolClient) =>
    connections ? connections.resolveBindings(client) : operatorBindings();
  const resolveBinding = async (owner: WhatsAppOwner, id: string, client?: PoolClient) => {
    const companyLines = await companyLineStore.listAssignedLines(
      owner.tenantId,
      owner.riverUserId,
      client,
    );
    const matches = companyLines.filter(
      ({ line }) =>
        line.phoneIdentity?.evidence.providerAccountReference === id &&
        ['active', 'disconnected'].includes(line.lifecycle),
    );
    if (matches.length > 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const companyLine = matches[0];
    if (companyLine) {
      const candidates = (await resolveBindings(client)).filter(
        (binding) => binding.tenantId === owner.tenantId && binding.accountId === id,
      );
      if (candidates.length !== 1 || !companyLine.line.phoneIdentity)
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        ...candidates[0],
        riverUserId: owner.riverUserId,
        label: companyLine.displayName ?? candidates[0].label,
        companyLine: true as const,
      };
    }
    if (await companyLineStore.isCompanyProviderAccountReference(owner.tenantId, id, client))
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return ownedWhatsAppBinding(await resolveBindings(client), owner, id);
  };
  if (enabled && typeof options.detectUploadType !== 'function')
    throw new FoundationError('WHATSAPP_UPLOAD_CONFIG_INVALID');
  const voiceEncoder =
    enabled &&
    (options.env.LEAF_WHATSAPP_VOICE_ENCODER_PATH !== undefined ||
      options.env.LEAF_WHATSAPP_VOICE_ENCODER_SHA256 !== undefined)
      ? {
          executablePath: required('LEAF_WHATSAPP_VOICE_ENCODER_PATH'),
          executableSha256: required('LEAF_WHATSAPP_VOICE_ENCODER_SHA256'),
        }
      : undefined;
  const uploads =
    enabled && options.detectUploadType
      ? new WhatsAppUploads(
          options.pool,
          required('LEAF_WHATSAPP_UPLOAD_ROOT'),
          options.detectUploadType,
        )
      : undefined;
  const startupStage = async (code: string, run: () => Promise<void> | void): Promise<void> => {
    try {
      await run();
    } catch {
      throw new FoundationError(code);
    }
  };
  const receiverPool = enabled
    ? new Pool({
        ...options.pool.options,
        max: Number(required('LEAF_WHATSAPP_MAX_RECEIVERS')),
        connectionTimeoutMillis: 5000,
        allowExitOnIdle: true,
      })
    : undefined;
  receiverPool?.on('error', () => options.reportFailure('WHATSAPP_RECEIVER_POOL_FAILED'));
  const connections = enabled
    ? new WhatsAppConnections({
        pool: options.pool,
        receiverPool: receiverPool!,
        config: {
          executablePath: required('LEAF_WHATSAPP_EXECUTABLE_PATH'),
          executableSha256: required('LEAF_WHATSAPP_EXECUTABLE_SHA256'),
          storeRoot: required('LEAF_WHATSAPP_STORE_ROOT'),
          maxReceivers: Number(required('LEAF_WHATSAPP_MAX_RECEIVERS')),
        },
        operatorBindings,
        resolveBinding,
        authorizeBackground,
        capture: async (binding, authorize) => {
          await captureWhatsAppRuntimeSource({
            pool: options.pool,
            store,
            companyLineStore,
            companyDataStore,
            binding,
            authorize,
            assertPersonalSourceWritable: async (personalBinding, client) => {
              if (options.env.LEAF_WHATSAPP_COMPANY_LINES_ENABLED === 'true') {
                await assertLegacyWhatsAppSourceWritable(client, {
                  tenantId: personalBinding.tenantId,
                  riverUserId: personalBinding.riverUserId,
                  accountId: personalBinding.accountId,
                });
              }
            },
          });
        },
        reportFailure: options.reportFailure,
      })
    : undefined;
  const initialMode = async (binding: WhatsAppBinding): Promise<'off' | 'draft'> =>
    connections && (await connections.isRegistered(binding, binding.accountId)) ? 'off' : 'draft';
  const preferredAccount = async (owner: WhatsAppOwner) => connections?.preferredAccount(owner);
  const companyLines: NonNullable<WhatsAppHttpOptions['companyLines']> = {
    async listAccounts(owner: WhatsAppOwner, companyAdminRead: boolean) {
      const [visibleLines, assignedLines] = await Promise.all([
        companyAdminRead
          ? companyLineStore.listLines(owner.tenantId)
          : companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId),
        companyAdminRead
          ? companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId)
          : Promise.resolve(undefined),
      ]);
      const assignedLineIds = new Set(
        (assignedLines ?? visibleLines).map(({ line }) => line.lineId),
      );
      return visibleLines
        .filter(({ line }) => ['active', 'disconnected'].includes(line.lifecycle))
        .map(({ line, displayName }) => {
          if (!line.phoneIdentity) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
          return {
            id: line.phoneIdentity.evidence.providerAccountReference,
            label: displayName ?? line.phoneIdentity.e164PhoneNumber,
            kind: 'company' as const,
            phoneNumber: line.phoneIdentity.e164PhoneNumber,
            assignedToCurrentUser: assignedLineIds.has(line.lineId),
            settings: {
              mode: 'off' as const,
              dailySummaryEnabled: false,
              voiceTranscriptionEnabled: false,
              summaryTime: '22:00' as const,
              timeZone: 'UTC',
            },
            revision: 0,
          };
        });
    },
    listProviderAccountReferences: (tenantId: string) =>
      companyLineStore.listCompanyProviderAccountReferences(tenantId),
    isCompanyAccount: (owner: WhatsAppOwner, accountId: string) =>
      companyLineStore.isCompanyProviderAccountReference(owner.tenantId, accountId),
    async resolveReadScope(owner: WhatsAppOwner, accountId: string, companyAdminRead: boolean) {
      const visibleLines = companyAdminRead
        ? await companyLineStore.listLines(owner.tenantId)
        : await companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId);
      const matches = visibleLines.filter(
        ({ line }) =>
          line.phoneIdentity?.evidence.providerAccountReference === accountId &&
          ['active', 'disconnected'].includes(line.lifecycle),
      );
      if (matches.length > 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const line = matches[0]?.line;
      if (!line?.phoneIdentity) return null;
      const scope: WhatsAppCompanyLineDataScope = {
        tenantId: line.tenantId,
        lineId: line.lineId,
        identityGeneration: line.identityGeneration,
        providerAccountReference: line.phoneIdentity.evidence.providerAccountReference,
      };
      return scope;
    },
    listChats: (scope: WhatsAppCompanyLineDataScope, access, options) =>
      companyDataStore.listChats(scope, access, options),
    readChat: (scope: WhatsAppCompanyLineDataScope, access, chatId) =>
      companyDataStore.readChat(scope, access, chatId),
    readMessages: (scope: WhatsAppCompanyLineDataScope, access, chatId, cursor, query) =>
      companyDataStore.readMessages(scope, access, chatId, cursor, query),
    listContacts: (scope, access, options) => companyDataStore.listContacts(scope, access, options),
  };
  const model = () => createOpenAISummaryModel(options.env.OPENAI_API_KEY);
  const worker = new WhatsAppSummaryWorker({
    store: summaryStore,
    model,
    resolveBinding: (account, client) => resolveBinding(account, account.accountId, client),
    authorizeScheduled: authorizeLegacyBackground,
    reportFailure: options.reportFailure,
  });
  router.get('/features', options.requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await options.context(req);
      res.json({ connections: enabled, dailySummary: true, manualSend: enabled });
    } catch (error) {
      const code = error instanceof FoundationError ? error.code : 'WHATSAPP_REQUEST_FAILED';
      options.reportFailure(code);
      res.status(code === 'SESSION_INVALID' ? 401 : 503).json({
        success: false,
        error_code: code,
        write_allowed: false,
      });
    }
  });
  if (connections) {
    if (!uploads) throw new FoundationError('WHATSAPP_UPLOAD_CONFIG_INVALID');
    router.use(createWhatsAppUploadRouter({ ...options, resolveBinding, uploads }));
    router.use(
      createWhatsAppMediaRouter({
        ...options,
        resolveBinding,
        withMediaDownload: (binding, authorize, run) =>
          connections.withMediaDownload(binding, authorize, run),
        config: {
          executablePath: required('LEAF_WHATSAPP_EXECUTABLE_PATH'),
          executableSha256: required('LEAF_WHATSAPP_EXECUTABLE_SHA256'),
        },
      }),
    );
    router.use(
      createWhatsAppConnectionRouter({
        ...options,
        connections,
        allowPersonalAccountCreation: options.env.LEAF_WHATSAPP_COMPANY_LINES_ENABLED !== 'true',
      }),
    );
    router.use(
      createWhatsAppSendRouter({
        ...options,
        assertLegacySourceWritable,
        resolveBinding,
        uploads,
        assertReady: (binding) => connections.assertReady(binding),
        withForward: (binding, authorize, run) => connections.withForward(binding, authorize, run),
        provider: createWhatsAppSendProvider({
          executablePath: required('LEAF_WHATSAPP_EXECUTABLE_PATH'),
          executableSha256: required('LEAF_WHATSAPP_EXECUTABLE_SHA256'),
          voiceEncoder,
        }),
      }),
    );
  }
  router.use(createWhatsAppSummaryRouter({ ...options, resolveBinding, model }));
  router.use(
    createWhatsAppRouter({
      ...options,
      // Runtime ownership comes exclusively from the live resolver, not a startup snapshot.
      bindings: undefined,
      resolveBindings,
      initialMode,
      preferredAccount,
      companyLines,
      assertLegacySourceWritable,
      capabilities: { dailySummary: true, manualSend: enabled, mediaRetrieval: enabled },
      ...(enabled
        ? {
            avatars: {
              executablePath: required('LEAF_WHATSAPP_EXECUTABLE_PATH'),
              executableSha256: required('LEAF_WHATSAPP_EXECUTABLE_SHA256'),
            },
          }
        : {}),
    }),
  );
  let closing = false;
  let startup: Promise<void> | undefined;
  let shutdown: Promise<void> | undefined;
  return {
    router,
    resolveBindings,
    async readAccounts(owner: WhatsAppOwner) {
      const activeIds = new Set(
        (await resolveBindings())
          .filter(
            (binding) =>
              binding.tenantId === owner.tenantId && binding.riverUserId === owner.riverUserId,
          )
          .map((binding) => binding.accountId),
      );
      const accounts = await store.accounts(owner);
      return accounts
        .filter((account) => activeIds.has(account.id))
        .map((account) => ({ id: account.id, label: account.label }));
    },
    async readAssignedCompanyLineAccounts(owner: WhatsAppOwner) {
      return (await companyLines.listAccounts(owner, false)).map(({ id, label }) => ({
        id,
        label,
      }));
    },
    async readAssignedCompanyLineChats(
      owner: WhatsAppOwner,
      accountId: string,
      search?: string,
      cursor?: string,
    ) {
      const scope = await companyLines.resolveReadScope(owner, accountId, false);
      if (!scope) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        accountId,
        page: await companyLines.listChats(
          scope,
          { platformUserId: owner.riverUserId },
          { search, cursor },
        ),
      };
    },
    async readAssignedCompanyLineMessages(
      owner: WhatsAppOwner,
      accountId: string,
      chatId: string,
      query: { search?: string; after?: string; before?: string },
      cursor?: string,
    ) {
      const scope = await companyLines.resolveReadScope(owner, accountId, false);
      if (!scope) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        accountId,
        chatId,
        page: await companyLines.readMessages(
          scope,
          { platformUserId: owner.riverUserId },
          chatId,
          cursor,
          query,
        ),
      };
    },
    async listProviderAccounts(tenantId: string) {
      if (!connections) throw new FoundationError('WHATSAPP_CONNECTIONS_DISABLED');
      return connections.listProviderAccounts(tenantId);
    },
    async observeProviderAccountPhone(tenantId: string, accountId: string) {
      if (!connections) throw new FoundationError('WHATSAPP_CONNECTIONS_DISABLED');
      const output = await connections.readProviderAuthStatus(tenantId, accountId);
      return parseWacliPhoneIdentityObservation(output, {
        providerAccountReference: accountId,
        observedAt: new Date().toISOString(),
      });
    },
    async readChats(owner: WhatsAppOwner, accountId: string, search?: string, cursor?: string) {
      const binding = await resolveBinding(owner, accountId);
      return store.chats(owner, accountId, cursor, search, 'all', 'newest', binding);
    },
    async readMessages(
      owner: WhatsAppOwner,
      accountId: string,
      chatId: string,
      query: { search?: string; after?: string; before?: string },
      cursor?: string,
    ) {
      const binding = await resolveBinding(owner, accountId);
      return store.messages(owner, accountId, chatId, cursor, query, binding);
    },
    async assertTranscriptionEnabled(owner: WhatsAppOwner, accountId: string) {
      const binding = await resolveBinding(owner, accountId);
      await store.ensureAccount(binding, await initialMode(binding));
      const account = await store.account(owner, accountId);
      if (!account.settings.voiceTranscriptionEnabled)
        throw new FoundationError('WHATSAPP_TRANSCRIPTION_DISABLED');
    },
    async cancelPairing(owner: WhatsAppOwner) {
      await connections?.cancelPairing(owner);
    },
    start() {
      if (!startup)
        startup = (async () => {
          await startupStage('WHATSAPP_STARTUP_SCHEMA_FAILED', () =>
            bootstrapWhatsAppCompanyLineSchema(options.pool),
          );
          await startupStage('WHATSAPP_STARTUP_STORE_FAILED', () => store.bootstrap());
          await startupStage('WHATSAPP_STARTUP_SUMMARY_FAILED', () => summaryStore.bootstrap());
          await startupStage('WHATSAPP_STARTUP_UPLOADS_FAILED', () => uploads?.bootstrap());
          if (closing) return;
          await startupStage('WHATSAPP_STARTUP_WORKER_FAILED', () => worker.start());
          await startupStage('WHATSAPP_STARTUP_RECOVERY_FAILED', () => connections?.recover());
        })();
      return startup;
    },
    stop() {
      closing = true;
      if (!shutdown)
        shutdown = (async () => {
          const initialization = await Promise.allSettled([startup]);
          const results = await Promise.allSettled([worker.stop(), connections?.shutdown()]);
          closeWhatsAppSourceReaders();
          await receiverPool?.end();
          if ([...initialization, ...results].some((result) => result.status === 'rejected'))
            throw new FoundationError('WHATSAPP_SHUTDOWN_FAILED');
        })();
      return shutdown;
    },
  };
}
