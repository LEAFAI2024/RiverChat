import { z } from 'zod';
import { toJsonSchema } from '@librechat/agents';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CapabilityDescriptor, CapabilityResolutionContext } from '../capabilities/catalog';
import type { MatterClientCall } from './client';
import type { MatterContext } from './context';
import { FoundationError } from '../foundation/types';

export interface MatterCapabilityRegistration {
  readonly id: string;
  readonly revision: number;
  readonly source: string;
  readonly authorization: { readonly feature: string; readonly permissions: readonly string[] };
  readonly schema: {
    readonly jsonSchema: Record<string, unknown>;
    parse(value: unknown): unknown;
  };
  resolve(context: {
    readonly groupId: string;
    readonly authorization?: CapabilityResolutionContext;
  }): Promise<
    Omit<CapabilityDescriptor, 'id' | 'revision' | 'source' | 'parameters' | 'authorization'>
  >;
  invoke(context: { readonly groupId: string }, input: unknown): Promise<unknown>;
}

const scopeSchema = z.enum(['project', 'personal']);
type MatterScope = z.infer<typeof scopeSchema>;
const idSchema = z.string().uuid();
const listFields = { cursor: idSchema.optional() };
const readFields = { matterId: idSchema };
const createFields = {
  requestId: idSchema.describe(
    'A new UUID for this intentional create. Reuse the same UUID only when retrying that exact create.',
  ),
  title: z.string().trim().min(1).max(255),
  summary: z.string().max(8000).optional(),
  intentSummary: z.string().max(255).optional(),
};
const updateFields = {
  matterId: idSchema,
  expectedVersion: z.number().int().positive(),
  title: z.string().trim().min(1).max(255).optional(),
  summary: z.string().max(8000).nullable().optional(),
  status: z.enum(['open', 'closed']).optional(),
};
const listSchema = z.object({ scope: scopeSchema, ...listFields }).strict();
const readSchema = z.object({ scope: scopeSchema, ...readFields }).strict();
const createSchema = z.object({ scope: scopeSchema, ...createFields }).strict();
const hasUpdateFields = (input: {
  title?: string;
  summary?: string | null;
  status?: 'open' | 'closed';
}) => input.title !== undefined || input.summary !== undefined || input.status !== undefined;
const updateSchema = z
  .object({ scope: scopeSchema, ...updateFields })
  .strict()
  .refine(hasUpdateFields);

function operationSchemaForScope(
  operation: 'list' | 'read' | 'create' | 'update',
  scope: MatterScope,
) {
  if (operation === 'list') return z.object({ scope: z.literal(scope), ...listFields }).strict();
  if (operation === 'read') return z.object({ scope: z.literal(scope), ...readFields }).strict();
  if (operation === 'create')
    return z.object({ scope: z.literal(scope), ...createFields }).strict();
  if (operation === 'update')
    return z
      .object({ scope: z.literal(scope), ...updateFields })
      .strict()
      .refine(hasUpdateFields);
  throw new FoundationError('MATTER_CAPABILITY_NOT_AVAILABLE');
}
const listResultSchema = z
  .object({
    items: z
      .array(
        z
          .object({
            id: idSchema,
            displayNumber: z
              .string()
              .regex(/^M-[0-9]{6,}$/)
              .optional(),
            title: z.string(),
            status: z.enum(['open', 'closed']),
            version: z.number().int().positive(),
            metaScore: z.number().int().min(1).max(5).nullable().optional(),
            importanceScore: z.number().int().min(1).max(5).nullable().optional(),
          })
          .strict(),
      )
      .max(100),
    nextCursor: idSchema.nullable(),
    total: z.number().int().nonnegative(),
    open: z.number().int().nonnegative(),
  })
  .strict()
  .refine(({ open, total }) => open <= total);
const detailResultSchema = z
  .object({
    id: idSchema,
    displayNumber: z
      .string()
      .regex(/^M-[0-9]{6,}$/)
      .optional(),
    title: z.string(),
    status: z.enum(['open', 'closed']),
    version: z.number().int().positive(),
    origin: z.enum(['manual', 'ai', 'ai_inferred']).optional(),
    summary: z.string().nullable(),
    intentSummary: z.string().nullable(),
    metaScore: z.number().int().min(1).max(5).nullable().optional(),
    importanceScore: z.number().int().min(1).max(5).nullable().optional(),
    timeline: z.array(
      z
        .object({
          id: idSchema,
          type: z.enum(['matter_created', 'observation_recorded']),
          sequence: z.number().int().positive(),
          occurredAt: z.string().datetime(),
          intentSummary: z.string().nullable().optional(),
          metaScore: z.number().int().min(1).max(5).nullable().optional(),
          importanceScore: z.number().int().min(1).max(5).nullable().optional(),
          sourceKinds: z.array(z.string()).optional(),
        })
        .strict(),
    ),
    sourceRef: z.string().nullable().optional(),
  })
  .transform(({ sourceRef: _sourceRef, ...detail }) => detail);

const createResultSchema = z
  .object({ matterId: idSchema, version: z.number().int().positive() })
  .strict();
const updateResultSchema = z.object({ version: z.number().int().positive() }).strict();

export type MatterAssistantPort = {
  authorize: (action: 'read' | 'create' | 'update', scope: 'project' | 'personal') => Promise<void>;
  resolve: (scope: 'project' | 'personal') => Promise<MatterContext>;
  call: (request: MatterClientCall) => Promise<{ status: number; body: unknown }>;
  list: (
    scope: 'project' | 'personal',
    cursor?: string,
  ) => Promise<{ status: number; body: unknown }>;
  read: (
    scope: 'project' | 'personal',
    matterId: string,
  ) => Promise<{ status: number; body: unknown }>;
};

export const matterCapabilityIds = {
  personal: {
    list: 'rc.matter.personal-record.list',
    read: 'rc.matter.personal-record.read',
    create: 'rc.matter.personal-record.create',
    update: 'rc.matter.personal-record.update',
  },
  project: {
    list: 'rc.matter.project-record.list',
    read: 'rc.matter.project-record.read',
    create: 'rc.matter.project-record.create',
    update: 'rc.matter.project-record.update',
  },
} as const;

function resultError(code: string) {
  return { isError: true, content: [{ type: 'text' as const, text: code }] };
}

function contextMatches(left: MatterContext, right: MatterContext): boolean {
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

/** Register bounded Matter operations on a per-tool-call MCP server. Identity always comes from the authenticated host port. */
export function registerMatterAssistantMcp(
  server: McpServer,
  port: MatterAssistantPort,
  allowed: { read: boolean; create: boolean; update: boolean },
): void {
  if (!allowed.read) return;
  server.registerTool(
    'matter_list',
    {
      description:
        'List saved Matter records in the requested authorized scope. Results include a cursor when another page exists.',
      inputSchema: listSchema,
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ scope, cursor }) => {
      try {
        await port.authorize('read', scope);
        const response = await port.list(scope, cursor);
        if (response.status !== 200)
          return resultError(
            response.status === 403 ? 'MATTER_ACCESS_DENIED' : 'MATTER_READ_FAILED',
          );
        const page = listResultSchema.safeParse(response.body);
        if (!page.success) return resultError('MATTER_RESPONSE_INVALID');
        return { content: [{ type: 'text', text: JSON.stringify(page.data) }] };
      } catch (error) {
        return resultError(
          error instanceof FoundationError && error.code === 'LEAF_FEATURE_DENIED'
            ? 'MATTER_ACCESS_DENIED'
            : 'MATTER_READ_FAILED',
        );
      }
    },
  );

  server.registerTool(
    'matter_read',
    {
      description:
        'Read one saved Matter and its observation timeline, including source-backed summaries and scores. Observation evidence and scores are read-only.',
      inputSchema: readSchema,
      annotations: { readOnlyHint: true, destructiveHint: false },
    },
    async ({ scope, matterId }) => {
      try {
        await port.authorize('read', scope);
        const response = await port.read(scope, matterId);
        if (response.status !== 200)
          return resultError(response.status === 403 ? 'MATTER_ACCESS_DENIED' : 'MATTER_NOT_FOUND');
        const detail = detailResultSchema.safeParse(response.body);
        if (!detail.success) return resultError('MATTER_RESPONSE_INVALID');
        return { content: [{ type: 'text', text: JSON.stringify(detail.data) }] };
      } catch (error) {
        return resultError(
          error instanceof FoundationError && error.code === 'LEAF_FEATURE_DENIED'
            ? 'MATTER_ACCESS_DENIED'
            : 'MATTER_READ_FAILED',
        );
      }
    },
  );

  if (allowed.create)
    server.registerTool(
      'matter_create',
      {
        description:
          'Create a user-authored Matter with a unique requestId. Do not invent source references or scores; this creates a manual Matter, not a verified log observation.',
        inputSchema: createSchema,
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      async ({ scope, requestId, title, summary, intentSummary }) => {
        try {
          await port.authorize('create', scope);
          await port.authorize('read', scope);
          const context = await port.resolve(scope);
          const response = await port.call({
            method: 'POST',
            context,
            idempotencyKey: requestId,
            body: {
              title,
              ...(summary !== undefined ? { summary } : {}),
              ...(intentSummary !== undefined ? { intentSummary } : {}),
            },
          });
          const current = await port.resolve(scope);
          await port.authorize('create', scope);
          await port.authorize('read', scope);
          if (!contextMatches(context, current)) return resultError('MATTER_CONTEXT_CHANGED');
          if (response.status !== 200)
            return resultError(
              response.status === 403 ? 'MATTER_ACCESS_DENIED' : 'MATTER_CREATE_FAILED',
            );
          const created = createResultSchema.safeParse(response.body);
          if (!created.success) return resultError('MATTER_RESPONSE_INVALID');
          return { content: [{ type: 'text', text: JSON.stringify(created.data) }] };
        } catch (error) {
          return resultError(
            error instanceof FoundationError && error.code === 'LEAF_FEATURE_DENIED'
              ? 'MATTER_ACCESS_DENIED'
              : 'MATTER_CREATE_FAILED',
          );
        }
      },
    );

  if (allowed.update)
    server.registerTool(
      'matter_update',
      {
        description:
          'Edit an authorized Matter title, summary, or open/closed status. Read it first and pass its current version; retry a version conflict by reading again. This cannot edit observations, source evidence, or scores.',
        inputSchema: updateSchema,
        annotations: { readOnlyHint: false, destructiveHint: false },
      },
      async ({ scope, matterId, ...patch }) => {
        try {
          await port.authorize('update', scope);
          await port.authorize('read', scope);
          const context = await port.resolve(scope);
          const response = await port.call({ method: 'PATCH', context, matterId, body: patch });
          const current = await port.resolve(scope);
          await port.authorize('update', scope);
          await port.authorize('read', scope);
          if (!contextMatches(context, current)) return resultError('MATTER_CONTEXT_CHANGED');
          if (response.status === 409) return resultError('MATTER_VERSION_CONFLICT');
          if (response.status !== 200)
            return resultError(
              response.status === 403 ? 'MATTER_ACCESS_DENIED' : 'MATTER_UPDATE_FAILED',
            );
          const updated = updateResultSchema.safeParse(response.body);
          if (!updated.success) return resultError('MATTER_RESPONSE_INVALID');
          return { content: [{ type: 'text', text: JSON.stringify(updated.data) }] };
        } catch (error) {
          return resultError(
            error instanceof FoundationError && error.code === 'LEAF_FEATURE_DENIED'
              ? 'MATTER_ACCESS_DENIED'
              : 'MATTER_UPDATE_FAILED',
          );
        }
      },
    );
}

async function invokeMatterMcp(
  port: MatterAssistantPort,
  allowed: { read: boolean; create: boolean; update: boolean },
  toolName: 'matter_list' | 'matter_read' | 'matter_create' | 'matter_update',
  input: unknown,
): Promise<unknown> {
  let server: McpServer | undefined;
  let client: Client | undefined;
  try {
    server = new McpServer({ name: 'riverchat-matter', version: '1.0.0' });
    registerMatterAssistantMcp(server, port, allowed);
    client = new Client({ name: 'riverchat-capability-hub', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const response = await client.callTool({
      name: toolName,
      arguments: input as Record<string, unknown>,
    });
    const content = z
      .array(z.object({ type: z.literal('text'), text: z.string() }).passthrough())
      .safeParse(response.content);
    if (!content.success) throw new FoundationError('MATTER_RESPONSE_INVALID');
    const text = content.data.map((entry) => entry.text).join('\n');
    if (response.isError) {
      const code = /^[A-Z][A-Z0-9_]{2,79}$/.test(text) ? text : 'MATTER_OPERATION_FAILED';
      throw new FoundationError(code);
    }
    try {
      return JSON.parse(text) as unknown;
    } catch {
      throw new FoundationError('MATTER_RESPONSE_INVALID');
    }
  } catch (error) {
    if (error instanceof FoundationError) throw error;
    throw new FoundationError('MATTER_OPERATION_FAILED');
  } finally {
    await Promise.allSettled([
      ...(client ? [client.close()] : []),
      ...(server ? [server.close()] : []),
    ]);
  }
}

/** Build executable Hub records from the same Zod schemas as the source MCP tools. */
export function createMatterCapabilityRegistrations(
  port: MatterAssistantPort,
  allowed: { read: boolean; create: boolean; update: boolean },
): MatterCapabilityRegistration[] {
  if (!allowed.read) return [];
  const operations = [
    {
      action: 'read' as const,
      operation: 'list' as const,
      name: 'matter_list' as const,
      description: 'List saved Matters. Continue with the returned cursor.',
    },
    {
      action: 'read' as const,
      operation: 'read' as const,
      name: 'matter_read' as const,
      description:
        'Read one saved Matter and its source-backed observation timeline and scores. Evidence and scores are read-only.',
    },
    ...(allowed.create
      ? [
          {
            action: 'create' as const,
            operation: 'create' as const,
            name: 'matter_create' as const,
            description:
              'Create a user-authored Matter with a unique requestId. Do not invent source references or scores.',
          },
        ]
      : []),
    ...(allowed.update
      ? [
          {
            action: 'update' as const,
            operation: 'update' as const,
            name: 'matter_update' as const,
            description:
              'Edit an authorized Matter title, summary, or status using its current version. Observation evidence and scores cannot be changed.',
          },
        ]
      : []),
  ];
  const scopeDefinitions = (['personal', 'project'] as const).flatMap((scope) =>
    operations.map((operation) => ({
      ...operation,
      id: matterCapabilityIds[scope][operation.operation],
      scope,
      schema: operationSchemaForScope(operation.operation, scope),
    })),
  );
  return scopeDefinitions.map((definition) => ({
    id: definition.id,
    revision: 1,
    source: 'riverchat_matter',
    authorization: {
      feature: 'LEAF_MATTER',
      permissions:
        definition.action === 'read' ? ['READ'] : [definition.action.toUpperCase(), 'READ'],
    },
    schema: {
      jsonSchema: toJsonSchema(definition.schema),
      parse: (value) => definition.schema.parse(value),
    },
    resolve: async () => {
      await port.authorize(definition.action, definition.scope);
      return {
        tool: 'leaf_capability_invoke',
        description: definition.description,
        implementations: [
          {
            sourceKind: 'local' as const,
            runtime: 'riverchat_matter_mcp',
            toolName: definition.name,
          },
        ],
      };
    },
    invoke: (_context, input) => {
      const parsed = definition.schema.safeParse(input);
      if (!parsed.success) throw new FoundationError('MATTER_INPUT_INVALID');
      return invokeMatterMcp(port, allowed, definition.name, parsed.data);
    },
  }));
}
