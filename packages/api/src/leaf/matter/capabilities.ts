import { PermissionTypes, Permissions } from 'librechat-data-provider';
import type { CapabilityDescriptor, CapabilityResolver } from '../capabilities/catalog';
import { matterIntentCaptureCapabilityId } from '../capabilities/catalog';
import { MATTER_SIGNAL_TOOL } from './signal';

export interface MatterIntentSignalIssue {
  title: string;
  intentSummary: string;
}

/** Trusted request-local host callback; the source model cannot supply its own call ID. */
export type MatterSignalExecutionProof = (
  issues: readonly MatterIntentSignalIssue[],
  callId: string,
) => Promise<void>;

const parameters: Record<string, unknown> = {
  type: 'object',
  properties: {
    issues: {
      type: 'array',
      maxItems: 100,
      items: {
        type: 'object',
        properties: {
          title: { type: 'string', minLength: 1, maxLength: 255 },
          intentSummary: { type: 'string', minLength: 1, maxLength: 255 },
        },
        required: ['title', 'intentSummary'],
        additionalProperties: false,
      },
    },
  },
  required: ['issues'],
  additionalProperties: false,
};

export interface MatterIntentCapabilityAuthorization {
  /** Revalidates the authenticated conversation's exact single Project and live PMS access. */
  authorizeSourceProject(groupId: string): Promise<void>;
}

/**
 * Describes the same-turn Matter intent signal in the request-owned Capability Hub.
 * The model tool only records a signal in its turn; a separate trusted host capture persists it.
 */
export function createMatterIntentCapabilityResolver(
  authorization: MatterIntentCapabilityAuthorization,
): CapabilityResolver {
  return async (groupId) => {
    await authorization.authorizeSourceProject(groupId);
    const descriptor: CapabilityDescriptor = {
      id: matterIntentCaptureCapabilityId,
      revision: 1,
      source: 'riverchat_matter',
      description:
        'Call exactly once on every eligible primary-agent turn. Include each distinct actionable Matter, or an empty issues array when there is no new intent. This records only a signal; it does not create or update a Matter. The trusted host may persist it only after the conversation messages are saved and authorization is rechecked.',
      tool: MATTER_SIGNAL_TOOL,
      parameters,
      authorization: {
        feature: PermissionTypes.LEAF_MATTER,
        permissions: [Permissions.READ, Permissions.USE],
      },
      implementations: [
        { sourceKind: 'local', runtime: 'riverchat_agent', toolName: MATTER_SIGNAL_TOOL },
      ],
    };
    return descriptor;
  };
}
