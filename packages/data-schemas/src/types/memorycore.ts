/** Trusted caller identity; deploymentId must be the configured memory.tencent.serviceId. */
export interface MemoryCoreOwner {
  userId: string;
  tenantId?: string;
  deploymentId: string;
}

export interface MemoryCoreOwnerRecord extends MemoryCoreOwner {
  generation: string;
  namespace: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryCoreCaptureRefs {
  conversationId: string;
  userMessageId: string;
  responseMessageId: string;
}

export interface MemoryCoreCaptureRecord extends MemoryCoreOwner, MemoryCoreCaptureRefs {
  id: string;
  generation: string;
  contentHash: string;
  idempotencyKey: string;
  state: 'pending' | 'claimed' | 'delivered' | 'failed';
  attempts: number;
  leaseToken?: string;
  leaseExpiresAt?: Date;
  retryAt?: Date;
  errorCode?: string;
  createdAt: Date;
  updatedAt: Date;
}

export interface MemoryCoreCaptureSources extends MemoryCoreCaptureRefs {
  contentHash: string;
  messages: {
    messageId: string;
    role: 'user' | 'assistant';
    text: string;
    createdAt: Date;
    updatedAt: Date;
  }[];
}

export type MemoryCoreCaptureOutcome =
  | { state: 'delivered' }
  | { state: 'failed'; errorCode: string; retryAt?: Date };

export type MemoryCoreSourceInput = MemoryCoreCaptureRefs & {
  owner: MemoryCoreOwner;
  generation: string;
  expectedContentHash?: string;
};

export type MemoryCoreSourceValidation =
  | { ok: true; sources: MemoryCoreCaptureSources }
  | {
      ok: false;
      code:
        | 'STALE_GENERATION'
        | 'SOURCE_UNAVAILABLE'
        | 'SOURCE_PROTECTED'
        | 'SOURCE_VERSION_MISMATCH';
    };

export type MemoryCoreScopeValidation =
  | { ok: true }
  | {
      ok: false;
      code:
        | 'STALE_GENERATION'
        | 'SOURCE_VALIDATION_LIMIT_EXCEEDED'
        | 'SOURCE_UNAVAILABLE'
        | 'SOURCE_PROTECTED'
        | 'SOURCE_VERSION_MISMATCH';
    };

export interface MemoryCoreMethods {
  validateMemoryCoreScope(input: {
    owner: MemoryCoreOwner;
    generation: string;
    maxRecords: number;
  }): Promise<MemoryCoreScopeValidation>;
  /** Server-only enumeration; callers reload user/role/consent before processing. */
  listMemoryCorePendingOwners(input: {
    deploymentId: string;
    limit: number;
    afterId?: string;
  }): Promise<(MemoryCoreOwnerRecord & { id: string })[]>;
  getOrCreateMemoryCoreOwner(owner: MemoryCoreOwner): Promise<MemoryCoreOwnerRecord>;
  isMemoryCoreGenerationCurrent(input: {
    owner: MemoryCoreOwner;
    generation: string;
  }): Promise<boolean>;
  /** False also means source validation exceeded the caller's explicit scan bound. */
  isMemoryCoreScopeCurrent(input: {
    owner: MemoryCoreOwner;
    generation: string;
    maxRecords: number;
  }): Promise<boolean>;
  rotateMemoryCoreGeneration(input: {
    owner: MemoryCoreOwner;
    expectedGeneration: string;
  }): Promise<MemoryCoreOwnerRecord | null>;
  enqueueMemoryCoreCapture(
    input: Omit<MemoryCoreSourceInput, 'expectedContentHash'>,
  ): Promise<MemoryCoreCaptureRecord | null>;
  claimMemoryCoreCapture(input: {
    owner: MemoryCoreOwner;
    generation: string;
    leaseMs: number;
    maxAttempts: number;
  }): Promise<MemoryCoreCaptureRecord | null>;
  settleMemoryCoreCapture(input: {
    owner: MemoryCoreOwner;
    generation: string;
    captureId: string;
    leaseToken: string;
    outcome: MemoryCoreCaptureOutcome;
  }): Promise<boolean>;
  getMemoryCoreCaptureSources(
    input: MemoryCoreSourceInput,
  ): Promise<MemoryCoreCaptureSources | null>;
  validateMemoryCoreCaptureSources(
    input: MemoryCoreSourceInput,
  ): Promise<MemoryCoreSourceValidation>;
  listMemoryCoreCaptures(input: {
    owner: MemoryCoreOwner;
    generation: string;
    limit: number;
    afterId?: string;
  }): Promise<MemoryCoreCaptureRecord[]>;
}
