import { z } from 'zod';
import { createHash, randomUUID } from 'node:crypto';
import { capabilityExecutionScopeSchema } from 'librechat-data-provider';
import type { CapabilityExecutionScope } from 'librechat-data-provider';
import type { Connection } from 'mongoose';
import { SYSTEM_TENANT_ID, tenantStorage } from '~/config/tenantContext';

const id = z
  .string()
  .min(1)
  .max(256)
  .refine((value) => value.trim() === value && !/\p{Cc}/u.test(value));
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const uid = z
  .string()
  .regex(/^[1-9]\d{0,9}$/)
  .refine((value) => Number(value) <= 0xffffffff);
const bindingSchema = capabilityExecutionScopeSchema.extend({
  sessionId: digest,
  projectId: id.nullable(),
  mailboxId: id,
  mailboxRevision: z.number().int().positive(),
  workId: id,
  operationId: id,
  attemptId: id,
  toolCallId: id,
  argumentsDigest: digest,
  operation: z.enum(['search', 'read']),
});
const outcomeSchema = z.strictObject({
  responseSha256: digest,
  folder: id,
  uidValidity: uid,
  uids: z
    .array(uid)
    .max(50)
    .refine((values) => new Set(values).size === values.length),
});

export type PrivateEmailReadEvidenceBinding = CapabilityExecutionScope & {
  sessionId: string;
  projectId: string | null;
  mailboxId: string;
  mailboxRevision: number;
  workId: string;
  operationId: string;
  attemptId: string;
  toolCallId: string;
  argumentsDigest: string;
  operation: 'search' | 'read';
};
export type PrivateEmailReadOutcome = {
  folder: string;
  uidValidity: string;
  uids: string[];
  responseSha256: string;
};
type Record = {
  _id: string;
  bindingDigest: string;
  evidenceRef: string;
  outcome: PrivateEmailReadOutcome;
  rawEvidenceRef?: string;
};

const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex');

/** Persists validated source outcomes and completion reported by the actual handler owner. */
export function createPrivateEmailReadEvidence(
  connection: Connection,
  authorizeRead: (binding: Readonly<PrivateEmailReadEvidenceBinding>) => Promise<boolean>,
) {
  async function resolve(input: PrivateEmailReadEvidenceBinding) {
    const parsed = bindingSchema.safeParse(input);
    if (!parsed.success) return null;
    const binding = parsed.data;
    const context = tenantStorage.getStore();
    if (
      binding.tenantId === SYSTEM_TENANT_ID ||
      context?.tenantId !== binding.tenantId ||
      context.userId !== binding.userId
    )
      return null;
    const key = hash([binding.tenantId, binding.workId, binding.operationId, binding.attemptId]);
    const bindingDigest = hash([
      key,
      binding.userId,
      binding.runId,
      binding.conversationId,
      binding.projectId,
      binding.nativeDataScope.kind,
      binding.nativeDataScope.kind === 'tenant' ? binding.nativeDataScope.tenantId : null,
      binding.sessionId,
      binding.mailboxId,
      binding.mailboxRevision,
      binding.toolCallId,
      binding.argumentsDigest,
      binding.operation,
    ]);
    if ((await authorizeRead(binding)) !== true) return null;
    if (!connection.db) throw new Error('EMAIL_READ_EVIDENCE_UNAVAILABLE');
    return {
      records: connection.db.collection<Record>('private_email_read_evidence'),
      key,
      bindingDigest,
      binding,
    };
  }

  return {
    async recordOutcome(
      input: PrivateEmailReadEvidenceBinding,
      value: PrivateEmailReadOutcome,
    ): Promise<string | null> {
      const outcome = outcomeSchema.safeParse(value);
      if (!outcome.success || (input.operation === 'read' && outcome.data.uids.length === 0))
        throw new Error('EMAIL_READ_EVIDENCE_OUTCOME_INVALID');
      const context = await resolve(input);
      if (!context) return null;
      const { records, key, bindingDigest } = context;
      const evidenceRef = 'private-email-read:v1:' + randomUUID();
      try {
        await records.insertOne(
          { _id: key, bindingDigest, evidenceRef, outcome: outcome.data },
          { writeConcern: { w: 'majority' } },
        );
        return evidenceRef;
      } catch (error) {
        if (!(error instanceof Error) || !('code' in error) || error.code !== 11000) throw error;
      }
      const existing = await records.findOne(
        { _id: key, bindingDigest },
        { readPreference: 'primary' },
      );
      if (!existing || hash(existing.outcome) !== hash(outcome.data))
        throw new Error('EMAIL_READ_EVIDENCE_CONFLICT');
      return existing.evidenceRef;
    },

    async readOutcome(
      input: PrivateEmailReadEvidenceBinding,
      evidenceRef: string,
    ): Promise<PrivateEmailReadOutcome | null> {
      if (!/^private-email-read:v1:[a-f0-9-]{36}$/.test(evidenceRef)) return null;
      const context = await resolve(input);
      if (!context) return null;
      const row = await context.records.findOne(
        { _id: context.key, bindingDigest: context.bindingDigest, evidenceRef },
        { readPreference: 'primary' },
      );
      if (!row || (await authorizeRead(context.binding)) !== true) return null;
      const outcome = outcomeSchema.safeParse(row.outcome);
      return outcome.success ? outcome.data : null;
    },

    /** Call only after the actual native handler settles and its outcome has been recorded. */
    async recordRawCompletion(
      input: PrivateEmailReadEvidenceBinding,
      outcomeEvidenceRef: string,
    ): Promise<string | null> {
      if (!/^private-email-read:v1:[a-f0-9-]{36}$/.test(outcomeEvidenceRef)) return null;
      const context = await resolve(input);
      if (!context) return null;
      const { records, key, bindingDigest, binding } = context;
      const match = {
        _id: key,
        bindingDigest,
        evidenceRef: outcomeEvidenceRef,
        'outcome.responseSha256': { $regex: /^[a-f0-9]{64}$/ },
      };
      await records.updateOne(
        { ...match, rawEvidenceRef: { $exists: false } },
        { $set: { rawEvidenceRef: 'private-email-read-raw:v1:' + randomUUID() } },
        { writeConcern: { w: 'majority' } },
      );
      const row = await records.findOne(match, {
        projection: { rawEvidenceRef: 1 },
        readPreference: 'primary',
        readConcern: { level: 'majority' },
      });
      return row?.rawEvidenceRef && (await authorizeRead(binding)) === true
        ? row.rawEvidenceRef
        : null;
    },

    async resolveRawCompletion(
      input: PrivateEmailReadEvidenceBinding,
      rawEvidenceRef: string,
    ): Promise<{ outcomeEvidenceRef: string } | null> {
      if (!/^private-email-read-raw:v1:[a-f0-9-]{36}$/.test(rawEvidenceRef)) return null;
      const context = await resolve(input);
      if (!context) return null;
      const row = await context.records.findOne(
        {
          _id: context.key,
          bindingDigest: context.bindingDigest,
          rawEvidenceRef,
          'outcome.responseSha256': { $regex: /^[a-f0-9]{64}$/ },
        },
        {
          projection: { evidenceRef: 1 },
          readPreference: 'primary',
          readConcern: { level: 'majority' },
        },
      );
      if (!row || (await authorizeRead(context.binding)) !== true) return null;
      return { outcomeEvidenceRef: row.evidenceRef };
    },
  };
}
