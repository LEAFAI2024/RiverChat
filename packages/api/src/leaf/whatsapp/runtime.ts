import { Pool } from 'pg';
import { Router } from 'express';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  WhatsAppAccessStore,
  WhatsAppAccessError,
  companyCapturedAccess,
  assertWhatsAppEngineSource,
  WhatsAppCompanyPolicyStore,
  WhatsAppEnrollmentStore,
  WhatsAppRegistryStore,
  saveWhatsAppCalls,
  saveWhatsAppCallAvailability,
} from '@librechat/data-schemas';
import type { WhatsAppCompanySetup, WhatsAppSyncResponse } from 'librechat-data-provider';
import type { PoolClient } from 'pg';
import type { WhatsAppCompanyLineDataScope } from '../whatsapp-company-lines/line-data';
import type { WhatsAppOperationAccess, WhatsAppResolvedOperation } from './operation';
import type { WhatsAppCompanyLineSummary } from '../whatsapp-company-lines/store';
import type { WhatsAppUploadTypeDetector } from './uploadSecurity';
import type { AssignedCompanyLineAction } from './assignedSend';
import type { WhatsAppOwner, WhatsAppBinding } from './types';
import type { WhatsAppSendProvider } from './sendProvider';
import type { WhatsAppHttpOptions } from './http';
import {
  parseWacliPhoneIdentityObservation,
  confirmWhatsAppPhoneIdentity,
} from '../whatsapp-company-lines/providerIdentity';
import { parseWhatsAppBindings, ownedWhatsAppBinding, canonicalWhatsAppSource } from './bindings';
import { assertLegacyWhatsAppSourceWritable } from '../whatsapp-company-lines/migration-store';
import { bootstrapWhatsAppCompanyLineSchema } from '../whatsapp-company-lines/postgres';
import { WhatsAppCompanyLineDataStore } from '../whatsapp-company-lines/line-data';
import { WhatsAppCompanyLineStore } from '../whatsapp-company-lines/store';
import { defaultReceiverStaleThresholdMs } from './connectionProcess';
import { createWhatsAppConnectionRouter } from './connectionHttp';
import type { WhatsAppStatusDiagnostic } from './connectionHttp';
import { createAssignedCompanyLineSender } from './assignedSend';
import { createWhatsAppSummaryRouter } from './summaryHttp';
import { createWhatsAppSendProvider } from './sendProvider';
import { WhatsAppCompanySummaries } from './companySummary';
import { createWhatsAppReviewRouter } from './reviewHttp';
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
import { WhatsAppManualSend } from './send';
import { WhatsAppStore } from './store';

function reportFailureSafely(reportFailure: (code: string) => void, code: string): void {
  try {
    reportFailure(code);
  } catch {
    process.emitWarning(
      JSON.stringify({ event: 'leaf_failure_reporter_failed', failureCode: code }),
      {
        code: 'LEAF_FAILURE_REPORTER_FAILED',
      },
    );
  }
}

interface WhatsAppRuntimeOptions extends Omit<WhatsAppHttpOptions, 'bindings'> {
  env: NodeJS.ProcessEnv;
  reportWhatsAppStatus?: (event: WhatsAppStatusDiagnostic) => void;
  getRuntimeConfig?: () => Promise<{
    config?: { leafWhatsApp?: { receiverStaleThresholdMs?: number; captureReplyText?: boolean } };
  }>;
  detectUploadType?: WhatsAppUploadTypeDetector;
  findNativeUser: (id: string) => Promise<{ provider: string; idOnTheSource?: string } | null>;
  canPairCompanyUser?: (owner: WhatsAppOwner) => Promise<boolean>;
  /** Server-injected external transport; production defaults to the configured native provider. */
  sendProvider?: WhatsAppSendProvider;
  /** Server-owned mode; enabled only when native CRS approval is configured. */
  isGovernedAiEnabled?: () => Promise<boolean>;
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
  authorizeCompanyLine: (lineId: string, client: PoolClient) => Promise<void>,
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
  await authorizeCompanyLine(current[0].line_id, client);
}

export async function captureWhatsAppRuntimeSource({
  pool,
  store,
  companyLineStore,
  companyDataStore,
  binding,
  authorize,
  assertPersonalSourceWritable,
  includeReplyText = false,
  reportCallSourceError,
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
  includeReplyText?: boolean;
  reportCallSourceError?: (code: string) => void;
}): Promise<WhatsAppSyncResponse> {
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
    return captureWhatsAppSource({
      pool,
      store,
      binding,
      authorize: authorizePersonal,
      sourceScopeKey: JSON.stringify([binding.tenantId, binding.riverUserId, binding.accountId]),
      skipUnchanged: true,
      includeReplyText,
      reportCallSourceError,
      saveCallAvailability: (available, client) =>
        saveWhatsAppCallAvailability(
          client,
          {
            kind: 'personal',
            tenantId: binding.tenantId,
            userId: binding.riverUserId,
            accountId: binding.accountId,
          },
          available,
        ),
      captureCallBatch: async (calls, captureClient) => {
        const cutoff = await store.captureCutoff(binding, binding.accountId, captureClient);
        await saveWhatsAppCalls(
          captureClient,
          {
            kind: 'personal',
            tenantId: binding.tenantId,
            userId: binding.riverUserId,
            accountId: binding.accountId,
          },
          cutoff === null ? calls : calls.filter((call) => call.timestamp * 1000 >= cutoff),
        );
      },
    });
  }

  const scope = await companyLineStore.resolveActiveProviderAccount(
    binding.tenantId,
    binding.accountId,
  );
  if (!scope) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
  const { tenantId, riverUserId, accountId, label, storePath, timeZone } = binding;
  await store.ensureClaimedSource(
    { tenantId, riverUserId, accountId, label, storePath, timeZone },
    authorize,
  );
  return captureWhatsAppSource({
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
    includeReplyText,
    reportCallSourceError,
    saveCallAvailability: (available, client) =>
      saveWhatsAppCallAvailability(
        client,
        {
          kind: 'company',
          tenantId: scope.tenantId,
          lineId: scope.lineId,
          generation: scope.identityGeneration,
          providerAccountReference: scope.providerAccountReference,
        },
        available,
      ),
    captureCallBatch: (calls, captureClient) =>
      saveWhatsAppCalls(
        captureClient,
        {
          kind: 'company',
          tenantId: scope.tenantId,
          lineId: scope.lineId,
          generation: scope.identityGeneration,
          providerAccountReference: scope.providerAccountReference,
        },
        calls,
      ),
  });
}

export function createWhatsAppRuntime(options: WhatsAppRuntimeOptions) {
  const router = Router();
  const store = new WhatsAppStore(options.pool);
  const companyLineStore = new WhatsAppCompanyLineStore(options.pool);
  const companyAccessStore = new WhatsAppAccessStore(options.pool);
  const companyPolicyStore = new WhatsAppCompanyPolicyStore(options.pool);
  const companyEnrollmentStore = new WhatsAppEnrollmentStore(options.pool);
  const companyRegistryStore = new WhatsAppRegistryStore(options.pool);
  const companyDataStore = new WhatsAppCompanyLineDataStore(options.pool);
  const summaryStore = new WhatsAppSummaryStore(options.pool);
  const operatorBindings = () => parseWhatsAppBindings(options.env.LEAF_WHATSAPP_BINDINGS);
  const enabled = options.env.LEAF_WHATSAPP_CONNECTIONS_ENABLED === 'true';
  const includeReplyText = async () =>
    (await options.getRuntimeConfig?.())?.config?.leafWhatsApp?.captureReplyText === true;
  const required = (key: string): string => {
    const value = options.env[key];
    if (!value || value.trim() !== value) throw new FoundationError(`MISSING_${key}`);
    return value;
  };
  const authorizeBackground = async (binding: WhatsAppBinding, client: PoolClient) => {
    const enrollment = await companyEnrollmentStore.byAccount(
      binding.tenantId,
      binding.accountId,
      client,
    );
    if (enrollment) {
      const access = await companyRegistryStore.getConnectionAccess(
        binding.tenantId,
        enrollment.lineId,
        client,
      );
      if (access.numberType === 'private') {
        if (!access.holderUserId || access.holderUserId !== binding.riverUserId) {
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        }
        await authorizeWhatsAppBackground(client, binding, options.findNativeUser);
        return;
      }
      if (access.numberType !== 'company') throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    }
    if (enrollment?.lifecycle === 'pending_verification') {
      const policy = await companyPolicyStore.get(binding.tenantId, enrollment.lineId, client);
      if (!policy?.receivingEnabled)
        throw new FoundationError('WHATSAPP_COMPANY_RECEIVING_DISABLED');
      return;
    }
    await authorizeWhatsAppCompanyLineBackground(
      client,
      binding,
      async () => {
        if (
          await companyLineStore.isCompanyProviderAccountReference(
            binding.tenantId,
            binding.accountId,
            client,
          )
        )
          throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
        await authorizeWhatsAppBackground(client, binding, options.findNativeUser);
      },
      async (lineId, currentClient) => {
        const policy = await companyPolicyStore.get(binding.tenantId, lineId, currentClient);
        if (!policy?.receivingEnabled) {
          throw new FoundationError('WHATSAPP_COMPANY_RECEIVING_DISABLED');
        }
      },
    );
  };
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
  const resolveCompanyOrPersonalBinding = async (
    owner: WhatsAppOwner,
    id: string,
    client?: PoolClient,
  ) => {
    const [registrationLines, companyLines, enrollment] = await Promise.all([
      companyLineStore.listAssignedRegistrationLines(owner.tenantId, owner.riverUserId, client),
      companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId, client),
      companyEnrollmentStore.byAccount(owner.tenantId, id, client),
    ]);
    const accessRows = await companyRegistryStore.listConnectionAccess(
      owner.tenantId,
      registrationLines.map(({ line }) => line.lineId),
      client,
    );
    const accessByLine = new Map(accessRows.map((access) => [access.lineId, access]));
    const matches = registrationLines.filter(
      ({ line }) =>
        (line.phoneIdentity?.evidence.providerAccountReference === id ||
          (enrollment?.lineId === line.lineId &&
            enrollment.generation === line.identityGeneration)) &&
        ['pending_verification', 'active', 'disconnected'].includes(line.lifecycle),
    );
    if (matches.length > 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const registeredLine = matches[0];
    if (registeredLine) {
      const access = accessByLine.get(registeredLine.line.lineId);
      if (!access || access.holderUserId !== owner.riverUserId)
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const candidates = (await resolveBindings(client)).filter(
        (binding) => binding.tenantId === owner.tenantId && binding.accountId === id,
      );
      if (candidates.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      if (access.numberType === 'private') {
        return {
          ...candidates[0],
          riverUserId: owner.riverUserId,
          label: registeredLine.displayName ?? candidates[0].label,
          privateLine: true as const,
        };
      }
      if (
        access.numberType !== 'company' ||
        !companyLines.some(({ line }) => line.lineId === registeredLine.line.lineId)
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        ...candidates[0],
        riverUserId: owner.riverUserId,
        label: registeredLine.displayName ?? candidates[0].label,
        companyLine: true as const,
      };
    }
    if (await companyLineStore.isRegisteredProviderAccountReference(owner.tenantId, id, client))
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return ownedWhatsAppBinding(await resolveBindings(client), owner, id);
  };
  const resolveBinding = (owner: WhatsAppOwner, id: string, client?: PoolClient) =>
    resolveCompanyOrPersonalBinding(owner, id, client);
  const resolveSendOperation = async (
    actor: WhatsAppOwner,
    id: string,
    _write: boolean,
    client?: PoolClient,
  ): Promise<WhatsAppResolvedOperation> => {
    const resolved = await resolveBinding(actor, id, client);
    if (!resolved.companyLine) return { binding: resolved };
    const assigned = await companyLineStore.listDirectAssignedLines(
      actor.tenantId,
      actor.riverUserId,
      client,
    );
    const matches = assigned.filter(
      ({ line }) =>
        line.lifecycle === 'active' && line.phoneIdentity?.evidence.providerAccountReference === id,
    );
    const candidates = (await resolveBindings(client)).filter(
      (binding) => binding.tenantId === actor.tenantId && binding.accountId === id,
    );
    if (matches.length !== 1 || candidates.length !== 1) {
      throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    }
    const binding = Object.freeze({ ...candidates[0], companyLine: true as const });
    const line = matches[0].line;
    const scope = {
      tenantId: actor.tenantId,
      lineId: line.lineId,
      identityGeneration: line.identityGeneration,
      providerAccountReference: id,
    };
    const assertSource = (connection: PoolClient) =>
      assertWhatsAppEngineSource(connection, {
        tenantId: binding.tenantId,
        storageOwnerId: binding.riverUserId,
        accountId: binding.accountId,
        sourceAccountReference: binding.storePath,
        canonicalSourceReference: canonicalWhatsAppSource(binding),
      });
    const access: WhatsAppOperationAccess = {
      actor,
      lineId: line.lineId,
      identityGeneration: line.identityGeneration,
      gui: true,
      async assertAccount(connection) {
        const current = await resolveSendOperation(actor, id, true, connection);
        if (
          current.binding.riverUserId !== binding.riverUserId ||
          current.binding.storePath !== binding.storePath ||
          current.access?.lineId !== line.lineId ||
          current.access.identityGeneration !== line.identityGeneration
        ) {
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        }
        await assertSource(connection);
      },
      async assertChat(connection, chatId) {
        await assertSource(connection);
        try {
          await companyCapturedAccess(
            connection,
            scope,
            actor.riverUserId,
            chatId,
            undefined,
            false,
            true,
          );
        } catch (error) {
          if (error instanceof WhatsAppAccessError && error.code === 'WHATSAPP_ACCESS_DENIED') {
            throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
          }
          throw error;
        }
      },
      async messageSender(connection, chatId, messageId) {
        await assertSource(connection);
        return companyCapturedAccess(
          connection,
          scope,
          actor.riverUserId,
          chatId,
          messageId,
          false,
          true,
        );
      },
    };
    return { binding, access: Object.freeze(access) };
  };
  const resolvePairingBinding = (owner: WhatsAppOwner, id: string, client?: PoolClient) =>
    resolveCompanyOrPersonalBinding(owner, id, client);
  const resolveRecoveryBinding = async (
    bindings: readonly WhatsAppBinding[],
    persisted: WhatsAppBinding,
  ): Promise<WhatsAppBinding> => {
    const matches = bindings.filter(
      (binding) =>
        binding.tenantId === persisted.tenantId && binding.accountId === persisted.accountId,
    );
    if (matches.length !== 1) throw new FoundationError('WHATSAPP_BINDING_CONFLICT');
    const enrollment = await companyEnrollmentStore.byAccount(
      persisted.tenantId,
      persisted.accountId,
    );
    if (!enrollment) return ownedWhatsAppBinding(bindings, persisted, persisted.accountId);
    const client = await options.pool.connect();
    let access: Awaited<ReturnType<WhatsAppRegistryStore['getConnectionAccess']>>;
    try {
      access = await companyRegistryStore.getConnectionAccess(
        enrollment.tenantId,
        enrollment.lineId,
        client,
      );
    } finally {
      client.release();
    }
    if (access.numberType === 'private') {
      if (!access.holderUserId) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        ...matches[0],
        riverUserId: access.holderUserId,
        privateLine: true as const,
      };
    }
    if (access.numberType !== 'company') throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return { ...matches[0], companyLine: true as const };
  };
  const canPairCompanyAccount = async (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => {
    if (!(await options.canPairCompanyUser?.(owner))) return false;
    const [projectLineIds, enrollment, lines] = await Promise.all([
      companyAccessStore.projectMemberLineIds(owner.tenantId, owner.riverUserId, client),
      companyEnrollmentStore.byAccount(owner.tenantId, accountId, client),
      companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId, client),
    ]);
    const line = lines.find(
      ({ line }) =>
        line.phoneIdentity?.evidence.providerAccountReference === accountId ||
        enrollment?.lineId === line.lineId,
    )?.line;
    if (!line || !projectLineIds.includes(line.lineId)) return false;
    const policy = await companyPolicyStore.get(owner.tenantId, line.lineId, client);
    return policy?.receivingEnabled === true;
  };
  const numberAccessForAccount = async (
    owner: WhatsAppOwner,
    accountId: string,
    suppliedClient?: PoolClient,
  ) => {
    const enrollment = await companyEnrollmentStore.byAccount(
      owner.tenantId,
      accountId,
      suppliedClient,
    );
    if (!enrollment) return null;
    const client = suppliedClient ?? (await options.pool.connect());
    try {
      return await companyRegistryStore.getConnectionAccess(
        enrollment.tenantId,
        enrollment.lineId,
        client,
      );
    } finally {
      if (!suppliedClient) client.release();
    }
  };
  const isPrivateAccount = async (owner: WhatsAppOwner, accountId: string) =>
    (await numberAccessForAccount(owner, accountId))?.numberType === 'private';
  const canPairPrivateAccount = async (
    owner: WhatsAppOwner,
    accountId: string,
    client?: PoolClient,
  ) => {
    if (!(await options.canPairCompanyUser?.(owner))) return false;
    const access = await numberAccessForAccount(owner, accountId, client);
    return access?.numberType === 'private' && access.holderUserId === owner.riverUserId;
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
  const startupStage = async <T>(code: string, run: () => Promise<T> | T): Promise<T> => {
    try {
      return await run();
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
  const connectionConfig = enabled
    ? {
        executablePath: required('LEAF_WHATSAPP_EXECUTABLE_PATH'),
        executableSha256: required('LEAF_WHATSAPP_EXECUTABLE_SHA256'),
        storeRoot: required('LEAF_WHATSAPP_STORE_ROOT'),
        maxReceivers: Number(required('LEAF_WHATSAPP_MAX_RECEIVERS')),
        receiverStaleThresholdMs: defaultReceiverStaleThresholdMs,
      }
    : undefined;
  receiverPool?.on('error', () => options.reportFailure('WHATSAPP_RECEIVER_POOL_FAILED'));
  const connections: WhatsAppConnections | undefined = enabled
    ? new WhatsAppConnections({
        pool: options.pool,
        receiverPool: receiverPool!,
        config: connectionConfig!,
        operatorBindings,
        resolveBinding,
        resolvePairingBinding,
        resolveRecoveryBinding,
        authorizeBackground,
        verifyConnectedIdentity: async (binding) => {
          const enrollment = await companyEnrollmentStore.byAccount(
            binding.tenantId,
            binding.accountId,
          );
          if (!enrollment) return;
          const output = await connections!.readProviderAuthStatus(
            binding.tenantId,
            binding.accountId,
          );
          const observedAt = new Date().toISOString();
          const observation = parseWacliPhoneIdentityObservation(output, {
            providerAccountReference: binding.accountId,
            observedAt,
          });
          const evidence = confirmWhatsAppPhoneIdentity(observation, {
            tenantId: enrollment.tenantId,
            lineId: enrollment.lineId,
            identityGeneration: enrollment.generation,
            confirmedPhoneNumber: enrollment.expectedPhoneNumber,
            confirmedByUserId: enrollment.enrolledByUserId,
            verificationReference: `admin-enrollment:${enrollment.auditId}`,
            verifiedAt: observedAt,
          });
          if (enrollment.lifecycle === 'pending_verification')
            await companyLineStore.verifyIdentity(
              { tenantId: enrollment.tenantId, lineId: enrollment.lineId },
              evidence,
            );
          if (enrollment.lifecycle === 'disconnected')
            await companyLineStore.reconnectLine(
              { tenantId: enrollment.tenantId, lineId: enrollment.lineId },
              evidence,
            );
        },
        capture: async (binding, authorize) => {
          return captureWhatsAppRuntimeSource({
            pool: options.pool,
            store,
            companyLineStore,
            companyDataStore,
            binding,
            authorize,
            includeReplyText: await includeReplyText(),
            reportCallSourceError: (code) => reportFailureSafely(options.reportFailure, code),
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
  const sendProvider = connections
    ? (options.sendProvider ??
      createWhatsAppSendProvider({
        executablePath: required('LEAF_WHATSAPP_EXECUTABLE_PATH'),
        executableSha256: required('LEAF_WHATSAPP_EXECUTABLE_SHA256'),
        voiceEncoder,
      }))
    : undefined;
  const sendService = sendProvider
    ? new WhatsAppManualSend(options.pool, sendProvider, uploads)
    : undefined;
  let sendBootstrap: Promise<void> | undefined;
  const initializeSend = async (): Promise<void> => {
    if (!sendService) throw new FoundationError('WHATSAPP_CONNECTIONS_DISABLED');
    if (!sendBootstrap)
      sendBootstrap = sendService.bootstrap().catch((error) => {
        sendBootstrap = undefined;
        throw error;
      });
    await sendBootstrap;
  };
  const sendAssigned =
    sendService && connections
      ? createAssignedCompanyLineSender({
          pool: options.pool,
          service: sendService,
          uploads,
          initialize: initializeSend,
          resolveBindings: (client) => resolveBindings(client),
          groupLineIds: (actor, groupId, client) =>
            companyAccessStore.projectMemberLineIdsForGroup(
              actor.tenantId,
              actor.riverUserId,
              groupId,
              client,
            ),
          assignedLines: (actor, client) =>
            companyLineStore.listAssignedLines(actor.tenantId, actor.riverUserId, client),
          resolvePrivateBinding: async (actor, accountId, client) => {
            const access = await numberAccessForAccount(actor, accountId, client);
            if (access?.numberType !== 'private') return undefined;
            const binding = await resolveCompanyOrPersonalBinding(actor, accountId, client);
            if (!binding.privateLine || binding.riverUserId !== actor.riverUserId)
              throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            return binding;
          },
          receivingEnabled: async (tenantId, lineId, client) => {
            const policy = await companyPolicyStore.get(tenantId, lineId, client);
            if (!policy) throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
            return policy.receivingEnabled;
          },
          // Readiness authorizes the real holder; provider/ledger retain the original engine storage owner.
          assertReady: (binding, actor) =>
            connections.assertReady({ ...binding, riverUserId: actor.riverUserId }),
        })
      : undefined;
  const initialMode = async (binding: WhatsAppBinding): Promise<'off' | 'draft'> =>
    connections && (await connections.isRegistered(binding, binding.accountId)) ? 'off' : 'draft';
  const preferredAccount = async (owner: WhatsAppOwner) => connections?.preferredAccount(owner);
  const listVisibleCompanyLines = async (
    owner: WhatsAppOwner,
    companyAdminRead: boolean,
    client?: PoolClient,
  ): Promise<WhatsAppCompanyLineSummary[]> => {
    if (companyAdminRead) return companyLineStore.listLines(owner.tenantId, client);
    const projectLineIds = await companyAccessStore.projectMemberLineIds(
      owner.tenantId,
      owner.riverUserId,
      client,
    );
    if (projectLineIds.length === 0) return [];
    return companyLineStore.listLinesByIds(owner.tenantId, projectLineIds, client);
  };
  const listAssistantAssignedCompanyLines = async (
    owner: WhatsAppOwner,
    groupId: string,
  ): Promise<WhatsAppCompanyLineSummary[]> => {
    if (!/^[1-9][0-9]*$/.test(groupId)) throw new FoundationError('GROUP_NOT_AUTHORIZED');
    const [groupLineIds, assignedLines] = await Promise.all([
      companyAccessStore.projectMemberLineIdsForGroup(owner.tenantId, owner.riverUserId, groupId),
      companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId),
    ]);
    const groupLineIdSet = new Set(groupLineIds);
    const assignedLineIds = assignedLines
      .map(({ line }) => line.lineId)
      .filter((lineId) => groupLineIdSet.has(lineId));
    if (assignedLineIds.length === 0) return [];
    const assigned = await companyLineStore.listLinesByIds(owner.tenantId, assignedLineIds);
    const current = assigned.filter(({ line }) =>
      ['active', 'disconnected'].includes(line.lifecycle),
    );
    const policies = await Promise.all(
      current.map(({ line }) => companyPolicyStore.get(owner.tenantId, line.lineId)),
    );
    return current.filter(({ line }, index) => {
      if (!line.phoneIdentity) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
      const policy = policies[index];
      if (!policy) throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
      return policy.receivingEnabled;
    });
  };
  const resolveAssistantCompanyLineScope = async (
    owner: WhatsAppOwner,
    groupId: string,
    accountId: string,
  ): Promise<WhatsAppCompanyLineDataScope> => {
    const matches = (await listAssistantAssignedCompanyLines(owner, groupId)).filter(
      ({ line }) => line.phoneIdentity?.evidence.providerAccountReference === accountId,
    );
    if (matches.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    const line = matches[0].line;
    if (!line.phoneIdentity) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
    return {
      tenantId: line.tenantId,
      lineId: line.lineId,
      identityGeneration: line.identityGeneration,
      providerAccountReference: line.phoneIdentity.evidence.providerAccountReference,
    };
  };
  const companyLines: NonNullable<WhatsAppHttpOptions['companyLines']> = {
    async sync(owner, scope, authorizeRequest) {
      const binding = await resolveBinding(owner, scope.providerAccountReference);
      const authorize = async (client: PoolClient) => {
        await authorizeRequest(client);
        const [active, assigned, projectLineIds, policy] = await Promise.all([
          resolveBinding(owner, binding.accountId, client),
          companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId, client),
          companyAccessStore.projectMemberLineIds(owner.tenantId, owner.riverUserId, client),
          companyPolicyStore.get(owner.tenantId, scope.lineId, client),
        ]);
        const line = assigned.find(
          ({ line }: WhatsAppCompanyLineSummary) => line.lineId === scope.lineId,
        )?.line;
        if (
          !binding.companyLine ||
          !active.companyLine ||
          active.storePath !== binding.storePath ||
          active.accountId !== binding.accountId ||
          active.tenantId !== owner.tenantId ||
          active.riverUserId !== owner.riverUserId ||
          !projectLineIds.includes(scope.lineId) ||
          line?.lifecycle !== 'active' ||
          line.identityGeneration !== scope.identityGeneration ||
          line.phoneIdentity?.evidence.providerAccountReference !== scope.providerAccountReference
        )
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        if (!policy) throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
        if (!policy.receivingEnabled)
          throw new FoundationError('WHATSAPP_COMPANY_RECEIVING_DISABLED');
      };
      return captureWhatsAppRuntimeSource({
        pool: options.pool,
        store,
        companyLineStore,
        companyDataStore,
        binding,
        authorize,
        includeReplyText: await includeReplyText(),
        reportCallSourceError: (code) => reportFailureSafely(options.reportFailure, code),
        assertPersonalSourceWritable: async () => {
          throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
        },
      });
    },
    async listAccounts(owner: WhatsAppOwner, companyAdminRead: boolean) {
      const [visibleLines, assignedLines, directRegistrations] = await Promise.all([
        listVisibleCompanyLines(owner, companyAdminRead),
        companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId),
        companyLineStore.listAssignedRegistrationLines(owner.tenantId, owner.riverUserId),
      ]);
      const assignedLineIds = new Set(assignedLines.map(({ line }) => line.lineId));
      const [visibleAccess, directAccess] = await Promise.all([
        companyRegistryStore.listConnectionAccess(
          owner.tenantId,
          visibleLines.map(({ line }) => line.lineId),
        ),
        companyRegistryStore.listConnectionAccess(
          owner.tenantId,
          directRegistrations.map(({ line }) => line.lineId),
        ),
      ]);
      const visibleNumberTypes = new Map(
        visibleAccess.map((access) => [access.lineId, access.numberType]),
      );
      const directAccessByLine = new Map(directAccess.map((access) => [access.lineId, access]));
      const currentLines = visibleLines.filter(
        ({ line }) =>
          visibleNumberTypes.get(line.lineId) === 'company' &&
          ['active', 'disconnected'].includes(line.lifecycle),
      );
      const policies = await Promise.all(
        currentLines.map(({ line }) => companyPolicyStore.get(line.tenantId, line.lineId)),
      );
      const companyAccounts = currentLines.map(({ line, displayName }, index) => {
        if (!line.phoneIdentity) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
        const policy = policies[index];
        if (!policy) throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
        return {
          id: line.phoneIdentity.evidence.providerAccountReference,
          label: displayName ?? line.phoneIdentity.e164PhoneNumber,
          kind: 'company' as const,
          phoneNumber: line.phoneIdentity.e164PhoneNumber,
          assignedToCurrentUser: assignedLineIds.has(line.lineId),
          receivingEnabled: policy.receivingEnabled,
          settings: {
            mode: 'off' as const,
            dailySummaryEnabled: policy.dailySummaryEnabled,
            voiceTranscriptionEnabled: false,
            summaryTime: '22:00' as const,
            timeZone: policy.timeZone,
          },
          revision: policy.revision,
        };
      });
      const privateLines = directRegistrations.filter(({ line }) => {
        const access = directAccessByLine.get(line.lineId);
        return (
          access?.numberType === 'private' &&
          access.holderUserId === owner.riverUserId &&
          ['active', 'disconnected'].includes(line.lifecycle) &&
          line.phoneIdentity !== undefined
        );
      });
      if (privateLines.length === 0) return companyAccounts;
      const privateAccountLabels = new Map(
        await Promise.all(
          privateLines.map(async ({ line }) => {
            const accountId = line.phoneIdentity!.evidence.providerAccountReference;
            const binding = await resolveCompanyOrPersonalBinding(owner, accountId);
            if (!binding.privateLine) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
            await store.ensureAccount(binding, await initialMode(binding));
            return [accountId, binding.label] as const;
          }),
        ),
      );
      const personalAccounts = (await store.accounts(owner)).flatMap((account) => {
        const label = privateAccountLabels.get(account.id);
        return account.kind === 'personal' && label !== undefined
          ? [{ ...account, label, assignedToCurrentUser: true as const }]
          : [];
      });
      return [...personalAccounts, ...companyAccounts];
    },
    listProviderAccountReferences: (tenantId: string) =>
      companyLineStore.listRegisteredProviderAccountReferences(tenantId),
    isCompanyAccount: (owner: WhatsAppOwner, accountId: string) =>
      companyLineStore.isCompanyProviderAccountReference(owner.tenantId, accountId),
    async resolveReadScope(
      owner: WhatsAppOwner,
      accountId: string,
      companyAdminRead: boolean,
      client?: PoolClient,
    ) {
      const visibleLines = await listVisibleCompanyLines(owner, companyAdminRead, client);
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
    readMessage: (scope, access, chatId, messageId) =>
      companyDataStore.readMessage(scope, access, chatId, messageId),
    listContacts: (scope, access, options) => companyDataStore.listContacts(scope, access, options),
  };
  const resolveMediaBinding = async (
    actor: WhatsAppOwner,
    accountId: string,
    companyAdminRead: boolean,
    client?: PoolClient,
  ): Promise<{ binding: WhatsAppBinding; scope?: WhatsAppCompanyLineDataScope }> => {
    const isCompanyAccount = await companyLineStore.isCompanyProviderAccountReference(
      actor.tenantId,
      accountId,
      client,
    );
    if (!isCompanyAccount) {
      const resolved = await resolveBinding(actor, accountId, client);
      if (!resolved.companyLine) return { binding: resolved };
    }
    const [scope, bindings] = await Promise.all([
      companyLines.resolveReadScope(actor, accountId, companyAdminRead, client),
      resolveBindings(client),
    ]);
    const candidates = bindings.filter(
      (binding) => binding.tenantId === actor.tenantId && binding.accountId === accountId,
    );
    if (!scope || candidates.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
    return {
      binding: Object.freeze({ ...candidates[0], companyLine: true as const }),
      scope,
    };
  };
  const resolveMediaOperation = async (
    actor: WhatsAppOwner,
    accountId: string,
    _write: boolean,
    client?: PoolClient,
    companyAdminRead = false,
  ): Promise<WhatsAppResolvedOperation> => {
    const resolved = await resolveMediaBinding(actor, accountId, companyAdminRead, client);
    if (!resolved.scope) return { binding: resolved.binding };
    const { binding, scope } = resolved;
    const assertSource = (connection: PoolClient) =>
      assertWhatsAppEngineSource(connection, {
        tenantId: binding.tenantId,
        storageOwnerId: binding.riverUserId,
        accountId: binding.accountId,
        sourceAccountReference: binding.storePath,
        canonicalSourceReference: canonicalWhatsAppSource(binding),
      });
    const access: WhatsAppOperationAccess = {
      actor,
      lineId: scope.lineId,
      identityGeneration: scope.identityGeneration,
      ...(companyAdminRead ? { companyAdminAuthorized: true as const } : {}),
      gui: true,
      async assertAccount(connection) {
        const current = await resolveMediaBinding(actor, accountId, companyAdminRead, connection);
        if (
          !current.scope ||
          current.binding.riverUserId !== binding.riverUserId ||
          current.binding.storePath !== binding.storePath ||
          current.scope.lineId !== scope.lineId ||
          current.scope.identityGeneration !== scope.identityGeneration ||
          current.scope.providerAccountReference !== scope.providerAccountReference
        )
          throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
        await assertSource(connection);
      },
      async assertChat(connection, chatId) {
        await assertSource(connection);
        try {
          await companyCapturedAccess(
            connection,
            scope,
            actor.riverUserId,
            chatId,
            undefined,
            companyAdminRead,
          );
        } catch (error) {
          if (error instanceof WhatsAppAccessError && error.code === 'WHATSAPP_ACCESS_DENIED')
            throw new FoundationError('WHATSAPP_CHAT_NOT_FOUND');
          throw error;
        }
      },
      async messageSender(connection, chatId, messageId) {
        await assertSource(connection);
        return companyCapturedAccess(
          connection,
          scope,
          actor.riverUserId,
          chatId,
          messageId,
          companyAdminRead,
        );
      },
    };
    return { binding, access: Object.freeze(access) };
  };
  const model = () => createOpenAISummaryModel(options.env.OPENAI_API_KEY);
  const readCompanySetup = async (owner: WhatsAppOwner): Promise<WhatsAppCompanySetup> => {
    const [assignedCompanyLines, assignedRegistrations, enrollments, pairRole] = await Promise.all([
      companyLineStore.listAssignedLines(owner.tenantId, owner.riverUserId),
      companyLineStore.listAssignedRegistrationLines(owner.tenantId, owner.riverUserId),
      companyEnrollmentStore.list(owner.tenantId),
      options.canPairCompanyUser?.(owner) ?? Promise.resolve(false),
    ]);
    const [companyAccess, registeredAccess] = await Promise.all([
      companyRegistryStore.listConnectionAccess(
        owner.tenantId,
        assignedCompanyLines.map(({ line }) => line.lineId),
      ),
      companyRegistryStore.listConnectionAccess(
        owner.tenantId,
        assignedRegistrations.map(({ line }) => line.lineId),
      ),
    ]);
    const companyLineIds = new Set(
      companyAccess
        .filter(({ numberType }) => numberType === 'company')
        .map(({ lineId }) => lineId),
    );
    const registrationAccess = new Map(registeredAccess.map((access) => [access.lineId, access]));
    const numberTypesByLine = new Map(
      [...companyAccess, ...registeredAccess].map(({ lineId, numberType }) => [lineId, numberType]),
    );
    const linesToShow = [
      ...assignedCompanyLines.filter(({ line }) => companyLineIds.has(line.lineId)),
      ...assignedRegistrations.filter(({ line }) => {
        const access = registrationAccess.get(line.lineId);
        return access?.numberType === 'private' && access.holderUserId === owner.riverUserId;
      }),
    ];
    const lines: WhatsAppCompanySetup['lines'] = [];
    const policies = await Promise.all(
      linesToShow.map(({ line }) =>
        companyLineIds.has(line.lineId)
          ? companyPolicyStore.get(owner.tenantId, line.lineId)
          : Promise.resolve(null),
      ),
    );
    for (const [index, { line }] of linesToShow.entries()) {
      const access = registrationAccess.get(line.lineId);
      const numberType = numberTypesByLine.get(line.lineId);
      if (!numberType) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const enrollment = enrollments.find(
        (entry) => entry.lineId === line.lineId && entry.generation === line.identityGeneration,
      );
      const phoneNumber = line.phoneIdentity?.e164PhoneNumber ?? enrollment?.expectedPhoneNumber;
      const accountId =
        line.phoneIdentity?.evidence.providerAccountReference ?? enrollment?.accountId;
      if (!phoneNumber || !accountId) continue;
      const policy = policies[index];
      lines.push({
        lineId: line.lineId,
        accountId,
        phoneNumber,
        numberType,
        identity: line.lifecycle === 'pending_verification' ? 'pending' : 'verified',
        canPair:
          pairRole &&
          (numberType === 'private'
            ? access?.holderUserId === owner.riverUserId
            : policy?.receivingEnabled === true),
        policy,
      });
    }
    return { lines };
  };
  const reconcileCompanyReceivers = async () => {
    if (!connections) return;
    for (const account of await companyPolicyStore.receivingAccounts()) {
      try {
        await connections.resumeCompanyReceiver(account.tenantId, account.accountId);
      } catch (error) {
        options.reportFailure(
          error instanceof FoundationError ? error.code : 'WHATSAPP_COMPANY_RECEIVER_FAILED',
        );
      }
    }
  };
  const companySummaries = new WhatsAppCompanySummaries({
    pool: options.pool,
    policies: companyPolicyStore,
    model,
    reportFailure: options.reportFailure,
  });
  const worker = new WhatsAppSummaryWorker({
    store: summaryStore,
    model,
    resolveBinding: (account, client) => resolveBinding(account, account.accountId, client),
    authorizeScheduled: authorizeLegacyBackground,
    reportFailure: options.reportFailure,
    beforeTick: async (now) => {
      await reconcileCompanyReceivers();
      await companySummaries.tick(now, () => closing);
    },
  });
  router.get('/features', options.requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      await options.context(req);
      res.json({
        connections: enabled,
        dailySummary: true,
        manualSend: enabled,
        aiReplyMode: (await options.isGovernedAiEnabled?.()) === true ? 'native' : 'legacy',
      });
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
  router.get('/setup', options.requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      if (Object.keys(req.query).length)
        throw new FoundationError('WHATSAPP_CONNECTION_INPUT_INVALID');
      const owner = await options.context(req);
      res.json(await readCompanySetup(owner));
    } catch (error) {
      const code = error instanceof FoundationError ? error.code : 'WHATSAPP_REQUEST_FAILED';
      options.reportFailure(code);
      let status = 503;
      if (code === 'SESSION_INVALID') status = 401;
      if (code === 'WHATSAPP_CONNECTION_INPUT_INVALID') status = 400;
      res.status(status).json({ success: false, error_code: code, write_allowed: false });
    }
  });
  router.use(
    createWhatsAppReviewRouter({
      ...options,
      resolveBinding,
      resolveOperation: resolveSendOperation,
    }),
  );
  if (connections) {
    if (!uploads) throw new FoundationError('WHATSAPP_UPLOAD_CONFIG_INVALID');
    router.use(
      createWhatsAppUploadRouter({
        ...options,
        resolveBinding,
        resolveOperation: resolveSendOperation,
        uploads,
      }),
    );
    router.use(
      createWhatsAppMediaRouter({
        ...options,
        resolveBinding,
        resolveOperation: resolveMediaOperation,
        withMediaDownload: (binding, authorize, run, resolveAuthorizedBinding) =>
          connections.withMediaDownload(binding, authorize, run, resolveAuthorizedBinding),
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
        isCompanyAccount: (owner, accountId) =>
          companyLineStore.isCompanyProviderAccountReference(owner.tenantId, accountId),
        isPrivateAccount,
        canPairCompanyAccount,
        canPairPrivateAccount,
      }),
    );
    router.use(
      createWhatsAppSendRouter({
        ...options,
        assertLegacySourceWritable,
        resolveBinding,
        resolveOperation: resolveSendOperation,
        uploads,
        service: sendService,
        initialize: initializeSend,
        assertReady: (binding, _actor, access) =>
          connections.assertReady(binding, undefined, access),
        withForward: (binding, authorize, run) => connections.withForward(binding, authorize, run),
        withDelete: (binding, authorize, run) => connections.withForward(binding, authorize, run),
        provider: sendProvider!,
      }),
    );
  }
  router.use(
    createWhatsAppSummaryRouter({
      ...options,
      resolveBinding,
      model,
      companySummaries: {
        async list(owner, id, client, cursor) {
          const scope = await companyLines.resolveReadScope(owner, id, false);
          if (!scope) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          return companySummaries.list(scope, owner.riverUserId, false, client, cursor);
        },
        async settings(owner, id, client) {
          const scope = await companyLines.resolveReadScope(owner, id, false);
          if (!scope) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
          return companySummaries.settings(scope, client);
        },
      },
    }),
  );
  router.use(
    createWhatsAppRouter({
      ...options,
      // Runtime ownership comes exclusively from the live resolver, not a startup snapshot.
      bindings: undefined,
      resolveBindings,
      resolveBinding,
      initialMode,
      preferredAccount,
      companyLines,
      assertLegacySourceWritable,
      includeReplyText,
      capabilities: {
        dailySummary: true,
        manualSend: enabled,
        mediaRetrieval: enabled,
      },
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
  let startupRetryTimer: ReturnType<typeof setTimeout> | undefined;
  let resolveStartupRetry: (() => void) | undefined;
  let startupRetryCount = 0;
  let receiverConfigLoaded = false;

  const waitForStartupRetry = (): Promise<void> =>
    new Promise((resolve) => {
      resolveStartupRetry = resolve;
      const delay = Math.min(1000 * 2 ** Math.min(startupRetryCount - 1, 5), 30000);
      startupRetryTimer = setTimeout(() => {
        startupRetryTimer = undefined;
        resolveStartupRetry = undefined;
        resolve();
      }, delay);
    });

  const reportStartupFailure = (error: unknown): void => {
    const code =
      error instanceof FoundationError &&
      /^WHATSAPP_STARTUP_(CONFIG|SCHEMA|STORE|SUMMARY|UPLOADS|WORKER)_FAILED$/.test(error.code)
        ? error.code
        : 'WHATSAPP_STARTUP_FAILED';
    reportFailureSafely(options.reportFailure, code);
  };
  return {
    router,
    async sendAssignedCompanyLineAction(input: AssignedCompanyLineAction) {
      if (!sendAssigned || options.env.LEAF_WHATSAPP_COMPANY_LINES_ENABLED !== 'true')
        throw new FoundationError('WHATSAPP_CONNECTIONS_DISABLED');
      return sendAssigned(input);
    },
    resolveBindings,
    listEnrollments: (tenantId: string) => companyEnrollmentStore.list(tenantId),
    async enrollCompanyLine(input: {
      context: { tenantId: string; actorUserId: string };
      lineId: string;
      phoneNumber: string;
      expectedAccountId: string | null;
      timeZone?: string;
      reason: string;
    }) {
      if (!connections) throw new FoundationError('WHATSAPP_CONNECTIONS_DISABLED');
      const [line, policy, number] = await Promise.all([
        companyLineStore.getLine(input.context.tenantId, input.lineId),
        companyPolicyStore.get(input.context.tenantId, input.lineId),
        companyRegistryStore.getNumberType(input.context.tenantId, input.lineId),
      ]);
      if (!line) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      if (!number.hasActiveUser)
        throw new FoundationError('WHATSAPP_COMPANY_LINE_ADMIN_ASSIGNMENT_REQUIRED');
      if (number.numberType === 'company' && !policy)
        throw new FoundationError('WHATSAPP_COMPANY_POLICY_REQUIRED');
      if (number.numberType === 'private' && !input.timeZone)
        throw new FoundationError('WHATSAPP_REGISTRATION_TIME_ZONE_REQUIRED');
      await connections.prepareCompanyEnrollment();
      const accountId = randomUUID();
      return companyEnrollmentStore.enroll({
        tenantId: input.context.tenantId,
        lineId: input.lineId,
        accountId,
        expectedAccountId: input.expectedAccountId,
        expectedPhoneNumber: input.phoneNumber,
        actorUserId: input.context.actorUserId,
        auditId: randomUUID(),
        reason: input.reason,
        label: line.displayName ?? input.phoneNumber,
        storePath: join(required('LEAF_WHATSAPP_STORE_ROOT'), accountId),
        timeZone: number.numberType === 'company' ? policy!.timeZone : input.timeZone!,
      });
    },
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
    async readAssignedCompanyLineAccounts(owner: WhatsAppOwner, groupId: string) {
      return (await listAssistantAssignedCompanyLines(owner, groupId)).map(
        ({ line, displayName }) => {
          if (!line.phoneIdentity) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
          return {
            id: line.phoneIdentity.evidence.providerAccountReference,
            label: displayName ?? line.phoneIdentity.e164PhoneNumber,
          };
        },
      );
    },
    async readAssignedCompanyLineChats(
      owner: WhatsAppOwner,
      groupId: string,
      accountId: string,
      search?: string,
      cursor?: string,
    ) {
      const scope = await resolveAssistantCompanyLineScope(owner, groupId, accountId);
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
      groupId: string,
      accountId: string,
      chatId: string | undefined,
      query: { search?: string; after?: string; before?: string },
      cursor?: string,
    ) {
      const scope = await resolveAssistantCompanyLineScope(owner, groupId, accountId);
      return {
        accountId,
        ...(chatId === undefined ? { coverage: 'captured_only' as const } : { chatId }),
        page: await companyDataStore.readMessages(
          scope,
          { platformUserId: owner.riverUserId },
          chatId,
          cursor,
          query,
        ),
      };
    },
    async readPrivateAssistantAccounts(owner: WhatsAppOwner) {
      const registrations = await companyLineStore.listAssignedRegistrationLines(
        owner.tenantId,
        owner.riverUserId,
      );
      const access = await companyRegistryStore.listConnectionAccess(
        owner.tenantId,
        registrations.map(({ line }) => line.lineId),
      );
      const privateLineIds = new Set(
        access
          .filter(
            (line) => line.numberType === 'private' && line.holderUserId === owner.riverUserId,
          )
          .map((line) => line.lineId),
      );
      return registrations.flatMap(({ line, displayName }) =>
        privateLineIds.has(line.lineId) && line.lifecycle === 'active' && line.phoneIdentity
          ? [
              {
                id: line.phoneIdentity.evidence.providerAccountReference,
                label: displayName ?? line.phoneIdentity.e164PhoneNumber,
                kind: 'private' as const,
              },
            ]
          : [],
      );
    },
    async readPrivateAssistantChats(
      owner: WhatsAppOwner,
      accountId: string,
      search?: string,
      cursor?: string,
    ) {
      if (!(await isPrivateAccount(owner, accountId))) return null;
      const binding = await resolveBinding(owner, accountId);
      if (!binding.privateLine) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return {
        accountId,
        page: await store.chats(owner, accountId, cursor, search, 'all', 'newest', binding),
      };
    },
    async readPrivateAssistantMessages(
      owner: WhatsAppOwner,
      accountId: string,
      chatId: string | undefined,
      query: { search?: string; after?: string; before?: string },
      cursor?: string,
    ) {
      if (!(await isPrivateAccount(owner, accountId))) return null;
      const binding = await resolveBinding(owner, accountId);
      if (!binding.privateLine) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      if (!chatId) throw new FoundationError('WHATSAPP_READ_INPUT_INVALID');
      return {
        accountId,
        chatId,
        page: await store.messages(owner, accountId, chatId, cursor, query, binding),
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
          while (!closing) {
            try {
              if (connections && connectionConfig && !receiverConfigLoaded) {
                const runtimeConfig = await startupStage(
                  'WHATSAPP_STARTUP_CONFIG_FAILED',
                  () => options.getRuntimeConfig?.() ?? Promise.resolve(undefined),
                );
                connectionConfig.receiverStaleThresholdMs =
                  runtimeConfig?.config?.leafWhatsApp?.receiverStaleThresholdMs ??
                  defaultReceiverStaleThresholdMs;
                receiverConfigLoaded = true;
              }
              await startupStage('WHATSAPP_STARTUP_SCHEMA_FAILED', () =>
                bootstrapWhatsAppCompanyLineSchema(options.pool),
              );
              if (closing) return;
              await startupStage('WHATSAPP_STARTUP_STORE_FAILED', () => store.bootstrap());
              if (closing) return;
              await startupStage('WHATSAPP_STARTUP_SUMMARY_FAILED', () => summaryStore.bootstrap());
              if (closing) return;
              await startupStage('WHATSAPP_STARTUP_UPLOADS_FAILED', () => uploads?.bootstrap());
              if (closing) return;
              await startupStage('WHATSAPP_STARTUP_CONNECTIONS_FAILED', () =>
                connections?.prepareCompanyEnrollment(),
              );
              if (closing) return;
              await startupStage('WHATSAPP_STARTUP_WORKER_FAILED', () => worker.start());
              break;
            } catch (error) {
              if (closing) return;
              reportStartupFailure(error);
              startupRetryCount += 1;
              await waitForStartupRetry();
            }
          }
          if (!closing) {
            void connections
              ?.recover()
              .catch(() =>
                reportFailureSafely(options.reportFailure, 'WHATSAPP_RECOVERY_PASS_FAILED'),
              );
            void reconcileCompanyReceivers().catch(() =>
              reportFailureSafely(
                options.reportFailure,
                'WHATSAPP_COMPANY_RECEIVER_RECONCILE_FAILED',
              ),
            );
          }
        })();
      return startup;
    },
    stop() {
      closing = true;
      if (startupRetryTimer) clearTimeout(startupRetryTimer);
      startupRetryTimer = undefined;
      resolveStartupRetry?.();
      resolveStartupRetry = undefined;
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
