import type { ActionPolicy, PrivateEmailDraftPreview } from 'librechat-data-provider';
import type { Request } from 'express';
import type { CrsFactors } from '../../actionGovernance/crs';
import type { ManualDraftScope } from './draftManualSend';
import type { PrivateEmailRiskContent } from './sendRisk';
import type { PrivateDraftContents } from './draftParse';
import { createScopedEmailCrsAssessor } from './sendCrs';

/** Assess verified edited MIME with the same Project CRS policy as normal AI sends. */
export function createManualDraftCrsAssessor(deps: {
  resolveGroup: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
  ) => Promise<string | null>;
  readPolicies: (scope: ManualDraftScope, groupId: string) => Promise<ActionPolicy[]>;
  classify: (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    content: PrivateEmailRiskContent,
    request?: Request,
  ) => Promise<{ factors?: CrsFactors; quotation: 'yes' | 'no' | 'unknown' }>;
}) {
  return async (
    scope: ManualDraftScope,
    draft: PrivateEmailDraftPreview,
    contents: PrivateDraftContents,
    request?: Request,
  ) => {
    const content = {
      tenantId: scope.tenantId,
      action: 'send' as const,
      to: contents.to,
      cc: contents.cc,
      bcc: [],
      subject: contents.subject,
      text: contents.text,
      attachments: contents.attachments.map(({ filename, contentType, content: bytes }) => ({
        filename,
        contentType,
        size: bytes.length,
      })),
    };
    return createScopedEmailCrsAssessor<typeof content>({
      resolveProjectGroup: () => deps.resolveGroup(scope, draft),
      readPolicies: (_tenant, groupId) => deps.readPolicies(scope, groupId),
      assessContent: (current) => deps.classify(scope, draft, current, request),
    })(content);
  };
}
