import type { MatterAssistantPort } from './assistantTools';
import type { MatterContext } from './context';
import {
  detailMatterCandidate,
  paginateMatterItems,
  type projectMatterCandidates,
} from './candidates';
import { FoundationError } from '../foundation/types';

type Scope = 'personal' | 'project';
type Action = 'read' | 'create' | 'update';
type VisibleCandidates = Awaited<ReturnType<typeof projectMatterCandidates>>;

function sameContext(left: MatterContext, right: MatterContext): boolean {
  return (
    left.owner.tenantId === right.owner.tenantId &&
    left.owner.riverUserId === right.owner.riverUserId &&
    left.owner.leafUserId === right.owner.leafUserId &&
    left.owner.sessionId === right.owner.sessionId &&
    left.scope.type === right.scope.type &&
    left.scope.id === right.scope.id &&
    (left.scope.type !== 'community' ||
      (right.scope.type === 'community' &&
        left.scope.sourceInstance === right.scope.sourceInstance))
  );
}

/** Request-bound Matter adapter that exposes only source-verified log candidates to agents. */
export function createMatterAssistantRuntimePort(input: {
  authorize(action: Action, scope: Scope): Promise<void>;
  resolve(scope: Scope): Promise<MatterContext>;
  call: MatterAssistantPort['call'];
  projectCandidates(context: MatterContext): Promise<VisibleCandidates>;
}): MatterAssistantPort {
  const list = async (scope: Scope, cursor?: string) => {
    await input.authorize('read', scope);
    const context = await input.resolve(scope);
    const visible = await input.projectCandidates(context);
    const current = await input.resolve(scope);
    await input.authorize('read', scope);
    if (!sameContext(context, current)) throw new FoundationError('MATTER_PROJECT_CONTEXT_CHANGED');
    const latest = await input.projectCandidates(current);
    if (JSON.stringify(latest) !== JSON.stringify(visible))
      throw new FoundationError('MATTER_SOURCE_ACCESS_CHANGED');
    return { status: 200, body: paginateMatterItems([], visible, cursor) };
  };

  const read = async (scope: Scope, matterId: string) => {
    await input.authorize('read', scope);
    const context = await input.resolve(scope);
    const visible = await input.projectCandidates(context);
    const candidate = visible.find(({ item }) => item.id === matterId);
    const current = await input.resolve(scope);
    await input.authorize('read', scope);
    if (!sameContext(context, current)) throw new FoundationError('MATTER_PROJECT_CONTEXT_CHANGED');
    const latest = await input.projectCandidates(current);
    if (JSON.stringify(latest) !== JSON.stringify(visible))
      throw new FoundationError('MATTER_SOURCE_ACCESS_CHANGED');
    if (!candidate) return { status: 404, body: { error_code: 'MATTER_NOT_FOUND' } };
    const detail = detailMatterCandidate(visible, matterId);
    if (!detail) throw new FoundationError('MATTER_SOURCE_ACCESS_CHANGED');
    return {
      status: 200,
      body: {
        ...detail,
        metaScore: candidate.metaScore,
        importanceScore: candidate.importanceScore,
      },
    };
  };

  return {
    authorize: input.authorize,
    resolve: input.resolve,
    call: input.call,
    list,
    read,
  };
}
