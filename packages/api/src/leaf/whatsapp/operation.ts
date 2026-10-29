import type { PoolClient } from 'pg';
import type { WhatsAppBinding, WhatsAppOwner } from './types';
import { FoundationError } from '../foundation/types';

/** Server-created company access; never accepted from an HTTP payload. */
export interface WhatsAppOperationAccess {
  readonly actor: WhatsAppOwner;
  readonly lineId: string;
  readonly identityGeneration: number;
  /** Set only after the request's server-side company-admin authorization succeeds. */
  readonly companyAdminAuthorized?: true;
  /** GUI-only actor/generation reference; ledger primary keys retain the durable engine owner. */
  readonly gui?: true;
  readonly assertAccount: (client: PoolClient) => Promise<void>;
  readonly assertChat: (client: PoolClient, chatId: string) => Promise<void>;
  readonly messageSender: (
    client: PoolClient,
    chatId: string,
    messageId: string,
  ) => Promise<string | null>;
}

export interface WhatsAppResolvedOperation {
  readonly binding: WhatsAppBinding;
  readonly access?: WhatsAppOperationAccess;
}

export function operationOwner(
  binding: WhatsAppBinding,
  access?: WhatsAppOperationAccess,
): WhatsAppOwner {
  if (!access) return binding;
  if (
    access.actor.tenantId !== binding.tenantId ||
    !access.actor.riverUserId.trim() ||
    !access.lineId ||
    !Number.isSafeInteger(access.identityGeneration) ||
    access.identityGeneration < 1
  )
    throw new FoundationError('WHATSAPP_ACCOUNT_NOT_FOUND');
  return binding;
}

/** New GUI records bind the actor and Number generation without changing old ledger records. */
export function operationSource(
  binding: WhatsAppBinding,
  access?: WhatsAppOperationAccess,
): string {
  if (!access?.gui) return binding.storePath;
  operationOwner(binding, access);
  return JSON.stringify([
    'company-gui-v1',
    binding.storePath,
    binding.riverUserId,
    access.lineId,
    access.identityGeneration,
    access.actor.riverUserId,
  ]);
}

export function sameOperationAccess(
  first?: WhatsAppOperationAccess,
  second?: WhatsAppOperationAccess,
): boolean {
  if (!first || !second) return first === second;
  return (
    first.actor.tenantId === second.actor.tenantId &&
    first.actor.riverUserId === second.actor.riverUserId &&
    first.lineId === second.lineId &&
    first.identityGeneration === second.identityGeneration &&
    first.companyAdminAuthorized === second.companyAdminAuthorized &&
    first.gui === second.gui
  );
}
