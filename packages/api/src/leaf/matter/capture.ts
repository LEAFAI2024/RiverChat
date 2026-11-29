import { createHash } from 'node:crypto';
import type { Request } from 'express';
import type { MatterObservation } from './observation';
import type { MatterClientCall } from './client';
import type { MatterContext } from './context';
import { prepareMatterCapture } from './source';

export type MatterPending = {
  pendingId: string;
  tenantId: string;
  actorId: string;
  conversationId: string;
  sourceMessageId: string;
  responseMessageId: string;
  sourceInstance: string;
  sourceProjectId: string;
  target: 'personal' | 'project';
  policy?: { minimumScore: number; segmentIdleTimeoutHours?: number };
  observations?: Extract<MatterObservation, { kind: 'intent' }>[];
  observation?: Extract<MatterObservation, { kind: 'intent' }>;
  state: 'awaiting' | 'ready' | 'completed' | 'failed';
  sourceRevision?: string;
  captureDigest?: string;
};

type SourceInput = Parameters<typeof prepareMatterCapture>[0]['source'];
type ResponseInput = Parameters<typeof prepareMatterCapture>[0]['response'];
type MatterCaptureRuntime = (req: Request, record: MatterPending) => Promise<void>;

/** All dependencies are server-side and must check the active session and source binding. */
export function createMatterCaptureRuntime(deps: {
  authorize(req: Request, record: MatterPending): Promise<MatterContext>;
  readRows(record: MatterPending): Promise<{ source: SourceInput; response: ResponseInput }>;
  markReady(input: {
    tenantId: string;
    actorId: string;
    pendingId: string;
    sourceRevision: string;
    captureDigest: string;
  }): Promise<void>;
  complete(input: {
    tenantId: string;
    actorId: string;
    pendingId: string;
    sourceRevision: string;
  }): Promise<void>;
  call(input: MatterClientCall): Promise<{ status: number; body: unknown }>;
}): MatterCaptureRuntime {
  return async (req: Request, record: MatterPending): Promise<void> => {
    if (record.state === 'completed') return;
    if (record.state === 'failed') throw new Error('MATTER_OBSERVATION_INVALID');
    const observations = record.observations?.length ? record.observations : [];
    if (observations.length === 0 && record.observation) observations.push(record.observation);
    const storedPolicy = record.policy;
    if (observations.length === 0 || !storedPolicy)
      throw new Error('MATTER_OBSERVATION_UNAVAILABLE');
    const policy = {
      minimumScore: storedPolicy.minimumScore,
      segmentIdleTimeoutHours: storedPolicy.segmentIdleTimeoutHours ?? 24,
    };
    const context = await deps.authorize(req, record);
    if (
      context.owner.tenantId !== record.tenantId ||
      context.owner.riverUserId !== record.actorId ||
      (record.target === 'personal' &&
        (context.scope.type !== 'personal' || context.scope.id !== record.actorId)) ||
      (record.target === 'project' &&
        (context.scope.type !== 'community' ||
          context.scope.id !== record.sourceProjectId ||
          context.scope.sourceInstance !== record.sourceInstance))
    )
      throw new Error('MATTER_CONTEXT_INVALID');
    const rows = await deps.readRows(record);
    const input = {
      ...record,
      policy,
      targetProjectId: record.target === 'project' ? record.sourceProjectId : undefined,
      ...rows,
    };
    const bodies = observations.map((observation) =>
      prepareMatterCapture({ ...input, observation }),
    );
    const captureDigest = createHash('sha256').update(JSON.stringify(bodies)).digest('hex');
    if (
      record.state === 'ready' &&
      (record.sourceRevision !== bodies[0].source.revision ||
        record.captureDigest !== captureDigest)
    )
      throw new Error('MATTER_SOURCE_CHANGED');
    await deps.markReady({
      tenantId: record.tenantId,
      actorId: record.actorId,
      pendingId: record.pendingId,
      sourceRevision: bodies[0].source.revision,
      captureDigest,
    });
    const again = await deps.authorize(req, record);
    if (JSON.stringify(again) !== JSON.stringify(context))
      throw new Error('MATTER_CONTEXT_CHANGED');
    const currentRows = await deps.readRows(record);
    const currentBodies = observations.map((observation) =>
      prepareMatterCapture({ ...input, observation, ...currentRows }),
    );
    if (JSON.stringify(currentBodies) !== JSON.stringify(bodies))
      throw new Error('MATTER_SOURCE_CHANGED');
    for (const [index, body] of bodies.entries()) {
      let activeContext = again;
      if (index > 0) {
        activeContext = await deps.authorize(req, record);
        if (JSON.stringify(activeContext) !== JSON.stringify(context))
          throw new Error('MATTER_CONTEXT_CHANGED');
      }
      const result = await deps.call({ method: 'CAPTURE', context: activeContext, body });
      const response = result.body;
      if (
        result.status !== 200 ||
        !response ||
        typeof response !== 'object' ||
        !('matterIds' in response) ||
        !Array.isArray(response.matterIds) ||
        response.matterIds.length !== 1 ||
        response.matterIds.some(
          (id) =>
            typeof id !== 'string' ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u.test(id),
        )
      )
        throw new Error('MATTER_CAPTURE_FAILED');
    }
    await deps.complete({
      tenantId: record.tenantId,
      actorId: record.actorId,
      pendingId: record.pendingId,
      sourceRevision: bodies[0].source.revision,
    });
  };
}
