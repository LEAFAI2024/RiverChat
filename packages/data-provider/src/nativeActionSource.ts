/** Server-owned Mongo scope. A LEAF business tenant is not a substitute for nativeTenantId. */
export interface OwnedNativeUserInstructionInput {
  userId: string;
  conversationId: string;
  instructionMessageId: string;
  nativeTenantId?: string;
}

export type NativeActionSourceScope =
  { kind: 'unscoped'; tenantId: null } | { kind: 'tenant'; tenantId: string };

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
