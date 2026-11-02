/** Server-owned Mongo scope. A LEAF business tenant is not a substitute for nativeTenantId. */
export interface OwnedNativeUserInstructionInput {
  userId: string;
  conversationId: string;
  instructionMessageId: string;
  nativeTenantId?: string;
}

export type NativeActionSourceScope =
  | { kind: 'unscoped'; tenantId: null }
  | { kind: 'tenant'; tenantId: string };

export type OwnedNativeUserInstructionResult =
  | {
      ok: true;
      instruction: { messageId: string; text: string; createdAt: string };
      nativeScope: NativeActionSourceScope;
    }
  | {
      ok: false;
      error: { code: 'SOURCE_NOT_FOUND' | 'SOURCE_INCOMPLETE' | 'SOURCE_CHAIN_INVALID' };
    };

export interface OwnedNativeUserInstructionReader {
  resolveOwnedNativeUserInstruction(
    input: OwnedNativeUserInstructionInput,
  ): Promise<OwnedNativeUserInstructionResult>;
}

/** A lookup ID only; the source reader must prove message membership and file ownership. */
export interface OwnedNativeInstructionImageInput extends OwnedNativeUserInstructionInput {
  fileId: string;
}
export type OwnedNativeInstructionImageResult =
  | {
      ok: true;
      image: { fileId: string; mimeType: string };
      /** Server-only storage metadata; never expose this result to the model or client. */
      storage: { source: string; filepath: string; storageKey?: string; storageRegion?: string };
      nativeScope: NativeActionSourceScope;
    }
  | {
      ok: false;
      error: {
        code:
          | 'SOURCE_NOT_FOUND'
          | 'SOURCE_INCOMPLETE'
          | 'SOURCE_CHAIN_INVALID'
          | 'SOURCE_IMAGE_NOT_FOUND'
          | 'SOURCE_IMAGE_INVALID';
      };
    };
export interface OwnedNativeInstructionImageReader {
  resolveOwnedNativeInstructionImage(
    input: OwnedNativeInstructionImageInput,
  ): Promise<OwnedNativeInstructionImageResult>;
}
