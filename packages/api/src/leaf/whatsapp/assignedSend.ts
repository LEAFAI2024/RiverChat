import type { WhatsAppSendResult } from 'librechat-data-provider';
import type { Pool, PoolClient } from 'pg';
import type { WhatsAppCompanyLine } from '../whatsapp-company-lines/types';
import type { WhatsAppOwner, WhatsAppBinding } from './types';
import type { WhatsAppSendAudit } from './sendAudit';
import type { WhatsAppManualSend } from './send';
import { FoundationError } from '../foundation/types';

export interface AssignedCompanyLineAction {
  actor: WhatsAppOwner;
  groupId: string;
  accountId: string;
  chatId: string;
  text: string;
  clientRequestId: string;
  audit: WhatsAppSendAudit;
  /** Re-check the authenticated actor's current bridge, role and exact Group write authority. */
  authorizeWrite: (client: PoolClient) => Promise<void>;
}

interface AssignedSendDependencies {
  pool: Pool;
  service: WhatsAppManualSend;
  initialize: () => Promise<void>;
  resolveBindings: (client: PoolClient) => Promise<WhatsAppBinding[]>;
  groupLineIds: (actor: WhatsAppOwner, groupId: string, client: PoolClient) => Promise<string[]>;
  assignedLines: (
    actor: WhatsAppOwner,
    client: PoolClient,
  ) => Promise<readonly { line: WhatsAppCompanyLine }[]>;
  receivingEnabled: (tenantId: string, lineId: string, client: PoolClient) => Promise<boolean>;
  assertReady: (binding: WhatsAppBinding, actor: WhatsAppOwner) => Promise<void>;
}
interface Assignment {
  lineId: string;
  generation: number;
  binding: WhatsAppBinding;
}
/** `sent` is the native engine acceptance receipt, not recipient delivery or read confirmation. */
export type AssignedCompanyLineSender = (
  input: AssignedCompanyLineAction,
) => Promise<WhatsAppSendResult>;

/** Authenticated actor authority is independent of the engine account's durable storage owner. */
export function createAssignedCompanyLineSender(
  options: AssignedSendDependencies,
): AssignedCompanyLineSender {
  return async (input) => {
    const actor = Object.freeze({
      tenantId: input.actor.tenantId,
      riverUserId: input.actor.riverUserId,
    });
    const { groupId, accountId, chatId, text, clientRequestId, audit, authorizeWrite } = input;
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      ![actor.tenantId, actor.riverUserId].every(
        (value) =>
          typeof value === 'string' &&
          value.length > 0 &&
          value === value.trim() &&
          !value.includes('\0'),
      ) ||
      typeof authorizeWrite !== 'function' ||
      typeof audit?.onFence !== 'function' ||
      typeof audit?.onOutcome !== 'function'
    )
      throw new FoundationError('WHATSAPP_SEND_AUTHORIZATION_FAILED');
    let original: Assignment | undefined;
    const resolve = async (client: PoolClient): Promise<Assignment> => {
      await authorizeWrite(client);
      // These reads share the sender's transaction client; pg does not support concurrent queries on it.
      const groupLines = await options.groupLineIds(actor, groupId, client);
      const assigned = await options.assignedLines(actor, client);
      const bindings = await options.resolveBindings(client);
      const allowed = new Set(groupLines);
      const matches = assigned.filter(
        ({ line }) =>
          line.tenantId === actor.tenantId &&
          allowed.has(line.lineId) &&
          line.lifecycle === 'active' &&
          line.phoneIdentity?.evidence.providerAccountReference === accountId,
      );
      if (matches.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const line = matches[0].line;
      if (!line.phoneIdentity) throw new FoundationError('WHATSAPP_COMPANY_LINE_UNVERIFIED');
      if (!(await options.receivingEnabled(actor.tenantId, line.lineId, client)))
        throw new FoundationError('WHATSAPP_COMPANY_RECEIVING_DISABLED');
      const candidates = bindings.filter(
        (binding) => binding.tenantId === actor.tenantId && binding.accountId === accountId,
      );
      if (candidates.length !== 1) throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      const found = {
        lineId: line.lineId,
        generation: line.identityGeneration,
        binding: { ...candidates[0] },
      };
      if (
        original &&
        (original.lineId !== found.lineId ||
          original.generation !== found.generation ||
          original.binding.riverUserId !== found.binding.riverUserId ||
          original.binding.storePath !== found.binding.storePath)
      )
        throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
      return found;
    };
    const current = async (): Promise<Assignment> => {
      const client = await options.pool.connect();
      try {
        return await resolve(client);
      } finally {
        client.release();
      }
    };
    original = await current();
    await options.initialize();
    return options.service.send(
      original.binding,
      { clientRequestId, chatId, text },
      async (client) => {
        await resolve(client);
      },
      async (binding) => {
        await current();
        await options.assertReady(binding, actor);
      },
      audit,
    );
  };
}
