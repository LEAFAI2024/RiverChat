import { createHash } from 'node:crypto';
import { requireVerifiedIdentityForData } from './domain';
import type { IdentifiedWhatsAppCompanyLine } from './types';
import { WhatsAppCompanyLineError } from './types';

export type WhatsAppCompanyLineAnalysisSourceKind = 'message' | 'active_matter';
export type WhatsAppCompanyLineAnalysisOperation = 'upsert' | 'remove';

export interface WhatsAppCompanyLineAnalysisWorkInput {
  readonly line: IdentifiedWhatsAppCompanyLine;
  readonly pipelineId: string;
  readonly sourceKind: WhatsAppCompanyLineAnalysisSourceKind;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly operation: WhatsAppCompanyLineAnalysisOperation;
  readonly sourceObservedAt: string;
}

export interface WhatsAppCompanyLineAnalysisWorkItem {
  readonly workItemId: string;
  readonly tenantId: string;
  readonly lineId: string;
  readonly identityGeneration: number;
  readonly pipelineId: string;
  readonly sourceKind: WhatsAppCompanyLineAnalysisSourceKind;
  readonly sourceId: string;
  readonly sourceRevision: string;
  readonly operation: WhatsAppCompanyLineAnalysisOperation;
  readonly sourceObservedAt: string;
}

const opaqueIdentifier = (value: unknown, maxLength = 512): value is string =>
  typeof value === 'string' &&
  value.length > 0 &&
  value.length <= maxLength &&
  value.trim() === value &&
  !hasControlCharacter(value);

function hasControlCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

const canonicalTimestamp = (value: unknown): value is string =>
  typeof value === 'string' &&
  Number.isFinite(Date.parse(value)) &&
  new Date(Date.parse(value)).toISOString() === value;

/**
 * Creates an idempotency key for source metadata only. Message bodies, contact labels, and
 * assignee IDs are deliberately not part of this contract or its key.
 */
export function createWhatsAppCompanyLineAnalysisWorkItem(
  input: WhatsAppCompanyLineAnalysisWorkInput,
): WhatsAppCompanyLineAnalysisWorkItem {
  if (!input || typeof input !== 'object' || !input.line || typeof input.line !== 'object') {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
  }
  requireVerifiedIdentityForData(input.line);
  if (
    !opaqueIdentifier(input.pipelineId, 128) ||
    (input.sourceKind !== 'message' && input.sourceKind !== 'active_matter') ||
    !opaqueIdentifier(input.sourceId, 1024) ||
    !opaqueIdentifier(input.sourceRevision, 256) ||
    (input.operation !== 'upsert' && input.operation !== 'remove') ||
    !canonicalTimestamp(input.sourceObservedAt)
  ) {
    throw new WhatsAppCompanyLineError('ANALYSIS_WORK_INVALID');
  }
  const identityKey = JSON.stringify([
    'leaf-whatsapp-company-line-analysis-work',
    1,
    input.line.tenantId,
    input.line.lineId,
    input.line.identityGeneration,
    input.pipelineId,
    input.sourceKind,
    input.sourceId,
    input.sourceRevision,
    input.operation,
  ]);
  const workItemId = createHash('sha256').update(identityKey, 'utf8').digest('hex');
  return {
    workItemId,
    tenantId: input.line.tenantId,
    lineId: input.line.lineId,
    identityGeneration: input.line.identityGeneration,
    pipelineId: input.pipelineId,
    sourceKind: input.sourceKind,
    sourceId: input.sourceId,
    sourceRevision: input.sourceRevision,
    operation: input.operation,
    sourceObservedAt: input.sourceObservedAt,
  };
}
