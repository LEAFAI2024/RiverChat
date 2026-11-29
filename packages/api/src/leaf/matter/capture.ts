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
    const observation = record.observation;
    const storedPolicy = record.policy;
    if (!observation || !storedPolicy) throw new Error('MATTER_OBSERVATION_UNAVAILABLE');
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
      observation,
      targetProjectId: record.target === 'project' ? record.sourceProjectId : undefined,
      ...rows,
    };
    const body = prepareMatterCapture(input);
    const captureDigest = createHash('sha256').update(JSON.stringify(body)).digest('hex');
    if (
      record.state === 'ready' &&
      (record.sourceRevision !== body.source.revision || record.captureDigest !== captureDigest)
    )
      throw new Error('MATTER_SOURCE_CHANGED');
    await deps.markReady({
      tenantId: record.tenantId,
      actorId: record.actorId,
      pendingId: record.pendingId,
      sourceRevision: body.source.revision,
      captureDigest,
    });
    const again = await deps.authorize(req, record);
    if (JSON.stringify(again) !== JSON.stringify(context))
      throw new Error('MATTER_CONTEXT_CHANGED');
    const current = prepareMatterCapture({
      ...input,
      observation,
      ...(await deps.readRows(record)),
    });
    if (JSON.stringify(current) !== JSON.stringify(body)) throw new Error('MATTER_SOURCE_CHANGED');
    const result = await deps.call({ method: 'CAPTURE', context: again, body });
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
    await deps.complete({
      tenantId: record.tenantId,
      actorId: record.actorId,
      pendingId: record.pendingId,
      sourceRevision: body.source.revision,
    });
  };
}
