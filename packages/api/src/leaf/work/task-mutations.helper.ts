import { z } from 'zod';
import type { AuthContext, ScopeRequest } from '../foundation/types';
import type { AccessPayload } from '../foundation/permissions';
import type { GroupState } from '../foundation/service';
import { LeafTaskMutationService } from './task-mutations';
import { hasPermission } from '../foundation/permissions';
import { FoundationError } from '../foundation/types';
import { LeafRemoteClient } from '../mcp/tools';

export const owner: AuthContext = {
  tenantId: 'tenant',
  riverUserId: 'river-user',
  leafUserId: '42',
  sessionId: 'session',
};

export function harness() {
  const access: AccessPayload = {
    user_id: '42',
    group_id: '764',
    return_mode: 'disabled_only',
    packages: [
      {
        package_id: '1',
        package_code: 'PKG_PMS',
        package_name: 'PMS',
        roles: [{ id: '1', role_code: 'TEST_ROLE', role_name: 'Fixture role' }],
        modules: [
          { id: '1', code: 'MODULE__PMS', name: 'PMS', actions: { disabled: '' }, submodules: [] },
        ],
      },
    ],
  };
  const group: GroupState = {
    groupId: '764',
    name: 'Fixture',
    roles: [],
    state: 'FRESH',
    lastError: null,
    snapshot: {
      payload: access,
      version: 'v1',
      payloadHash: 'fixture',
      capturedAt: new Date().toISOString(),
    },
  };
  const createScope = jest.fn(async (_context: AuthContext, request: ScopeRequest) => {
    if (!hasPermission(access, request.permission)) throw new FoundationError('PERMISSION_DENIED');
    return {
      scopeId: 'fixture',
      type: request.type,
      groupIds: request.groupIds,
      snapshotVersions: [{ groupId: '764', version: 'v1' }],
      expiresAt: new Date().toISOString(),
    };
  });
  const refresh = jest.fn(async () => ({
    success: true,
    requestId: 'fixture',
    reason: 'high-risk' as const,
    groups: [{ groupId: '764', success: true, version: 'v1' }],
  }));
  const context = jest.fn(async () => owner);
  const refreshSnapshot = jest.fn(async () => true);
  const sent: Array<{ name: string; arguments: Record<string, unknown> }> = [];
  let sourceGroup = 764;
  let resultText = '{"ok":true,"updated_rows":1}';
  const fetchSource = Object.assign(
    async (_url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
      const request = z
        .object({
          id: z.string(),
          params: z.object({ name: z.string(), arguments: z.record(z.unknown()) }),
        })
        .parse(JSON.parse(String(init?.body)));
      sent.push(request.params);
      const text =
        request.params.name === 'get_ai_task_details'
          ? JSON.stringify({
              ai_tasks: { ai_tasks_id: 17, id_group: sourceGroup },
              subtasks: {
                items: [{ ai_subtasks_id: 21, ai_tasks_id: 17 }],
                total: 1,
                has_more: false,
                next_cursor: null,
              },
            })
          : resultText;
      return new Response(
        JSON.stringify({
          jsonrpc: '2.0',
          id: request.id,
          result: { content: [{ type: 'text', text }] },
        }),
      );
    },
    { preconnect: fetch.preconnect },
  );
  const remote = new LeafRemoteClient(
    'https://kpidashboard.leaf.com.my/pms/mcp/ai-tools',
    'https://doc.leaf.com.my/api/ai/sop/mcp',
    () => undefined,
    fetchSource,
  );
  const service = new LeafTaskMutationService(
    remote,
    { createScope, listGroups: async () => [group] },
    { refresh, context },
    refreshSnapshot,
  );
  return {
    service,
    createScope,
    refresh,
    context,
    refreshSnapshot,
    access,
    group,
    sent,
    setSourceGroup: (value: number) => {
      sourceGroup = value;
    },
    setResult: (value: string) => {
      resultText = value;
    },
  };
}
