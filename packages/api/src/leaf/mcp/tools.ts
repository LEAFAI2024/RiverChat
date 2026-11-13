import Ajv from 'ajv';
import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { DynamicStructuredTool } from '@librechat/agents/langchain/tools';
import type { JsonSchemaType } from '@librechat/data-schemas';
import type { AnySchema } from 'ajv';
import type {
  LeafFeature,
  LeafFeatureAction,
  LeafFeatureAuthorizer,
} from '../features/permissions';
import type { AuthContext, PermissionRequest } from '../foundation/types';
import { LeafWorkOrderMcpReader } from '../work/work-order-mcp-reader';
import { convertJsonSchemaToZod } from '../../mcp/zod';
import { FoundationError } from '../foundation/types';
import wikiCatalog from './wiki.json';
import pmsCatalog from './pms.json';

const validator = new Ajv({ strict: false, coerceTypes: false, useDefaults: false });
const bridgeOnlyArguments: Readonly<Record<string, readonly string[]>> = {
  update_ai_subtask: ['parent_ai_tasks_id'],
};

function pmsRpcInputSchema(name: string, schema: AnySchema): AnySchema {
  const bridgeOnly = bridgeOnlyArguments[name];
  if (!bridgeOnly) return schema;
  if (typeof schema !== 'object' || schema === null) return schema;
  const excluded = new Set(bridgeOnly);
  return {
    ...schema,
    properties: Object.fromEntries(
      Object.entries(schema.properties ?? {}).filter(
        ([field]: [string, unknown]) => !excluded.has(field),
      ),
    ),
    ...(schema.required
      ? { required: schema.required.filter((field: string) => !excluded.has(field)) }
      : {}),
  };
}

const officialValidators = new Map(
  [...pmsCatalog, ...wikiCatalog].map((entry) => [
    entry.name,
    validator.compile(pmsRpcInputSchema(entry.name, entry.inputSchema)),
  ]),
);

const groupId = z
  .string()
  .regex(/^[1-9]\d*$/)
  .refine((id) => Number.isSafeInteger(Number(id)));
const argumentsSchema: z.ZodRecord<z.ZodString, z.ZodUnknown> = z.record(z.string(), z.unknown());
const wikiFormLookupLimit = 500;
const wikiLibraryArtifactLimit = 100;
const wikiFormFieldTextLimit = 500;
const libraryArtifactTool = 'sop_smartio_list_library_artifacts';
const unavailableWikiTools = new Set([
  'sop_list_errors',
  'sop_get_error',
  'sop_resolve_error',
  'sop_smartio_crop_to_form',
]);

const hiddenAssistantArgumentPaths: Readonly<Record<string, readonly (readonly string[])[]>> = {
  create_category: [['category', 'id_group']],
  update_category: [['category', 'id_group']],
  assign_work_order_assignees: [['by_id_user']],
  create_facility_booking: [['id_user']],
  create_work_order: [['ai_subtasks_id']],
  sop_smartio_submit_form: [
    ['user_id'],
    ['user_email'],
    ['email'],
    ['sub_group_id'],
    ['artifact_id'],
  ],
};

interface MutableJsonSchema {
  properties?: Record<string, MutableJsonSchema>;
  required?: string[];
  [key: string]: unknown;
}

function withoutAssistantFields(
  remote: string,
  inputSchema: unknown,
): JsonSchemaType & Record<string, unknown> {
  const schema = structuredClone(inputSchema) as MutableJsonSchema;
  const paths = [
    [remote.startsWith('sop_') ? 'group_id' : 'id_group'],
    ...(hiddenAssistantArgumentPaths[remote] ?? []),
  ];

  for (const path of paths) {
    let parent = schema;
    for (const segment of path.slice(0, -1)) {
      const child = parent.properties?.[segment];
      if (!child) break;
      parent = child;
    }
    const field = path[path.length - 1];
    if (!field || !parent.properties || !(field in parent.properties)) continue;
    delete parent.properties[field];
    if (parent.required) {
      parent.required = parent.required.filter((required) => required !== field);
      if (parent.required.length === 0) delete parent.required;
    }
  }

  return schema as JsonSchemaType & Record<string, unknown>;
}

function makeAssistantArgumentsStrict(remote: string, schema: z.ZodType): z.ZodType {
  if (!(schema instanceof z.ZodObject)) return schema;

  let strictSchema = schema.strict();
  for (const path of hiddenAssistantArgumentPaths[remote] ?? []) {
    if (path.length !== 2) continue;
    const [parentName, fieldName] = path;
    const wrappers: Array<'optional' | 'nullable'> = [];
    let parent: z.ZodType = strictSchema.shape[parentName];
    while (parent instanceof z.ZodOptional || parent instanceof z.ZodNullable) {
      if (parent instanceof z.ZodOptional) {
        wrappers.push('optional');
        parent = parent.unwrap();
      } else {
        wrappers.push('nullable');
        parent = parent.unwrap();
      }
    }
    if (!(parent instanceof z.ZodObject)) continue;
    const withoutServerField =
      fieldName in parent.shape ? parent.omit({ [fieldName]: true }) : parent;
    let nested: z.ZodType = withoutServerField.strict();
    for (const wrapper of wrappers.reverse()) {
      nested = wrapper === 'optional' ? nested.optional() : nested.nullable();
    }
    strictSchema = strictSchema.extend({ [parentName]: nested });
  }
  return strictSchema;
}

function sourceGroupId(value: unknown): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) return undefined;
    return String(value);
  }
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return undefined;
  if (!Number.isSafeInteger(Number(value))) return undefined;
  return value;
}

function authenticatedPmsUserId(value: string): number {
  if (!/^\d+$/.test(value)) throw new FoundationError('MCP_AUTHENTICATED_USER_INVALID');
  const userId = Number(value);
  if (!Number.isSafeInteger(userId) || userId <= 0)
    throw new FoundationError('MCP_AUTHENTICATED_USER_INVALID');
  return userId;
}

function rejectAssistantOwnedFields(remote: string, value: unknown): void {
  const parsed = argumentsSchema.safeParse(value);
  if (!parsed.success) return;
  const args = parsed.data;
  const hasField = (value: unknown, field: string): boolean =>
    value != null &&
    typeof value === 'object' &&
    Object.prototype.hasOwnProperty.call(value, field);

  if (
    (remote === 'create_category' || remote === 'update_category') &&
    hasField(args.category, 'id_group')
  )
    throw new FoundationError('GROUP_NOT_AUTHORIZED');
  if (remote === 'update_facility_booking') {
    if (hasField(args.booking, 'id_group')) throw new FoundationError('GROUP_NOT_AUTHORIZED');
    if (hasField(args.booking, 'id_user')) throw new FoundationError('MCP_ACTOR_MISMATCH');
  }
}

function sourceGroupScopeId(value: unknown): string | undefined {
  if (value === 0 || value === '0') return '0';
  return sourceGroupId(value);
}

function sourceOpaqueId(value: unknown): string | undefined {
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) return undefined;
    return String(value);
  }
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return undefined;
  return value;
}

function sourceTextId(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length === 0 || value.trim() !== value) return undefined;
  return value;
}

function sourceOptionalText(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string' || value.length > wikiFormFieldTextLimit)
    throw new FoundationError('WIKI_API_RESPONSE_INVALID');
  return value;
}

function sourceFormFields(value: unknown): Array<Record<string, unknown>> | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) throw new FoundationError('WIKI_API_RESPONSE_INVALID');
  return value.map((rawField) => {
    if (!rawField || typeof rawField !== 'object' || Array.isArray(rawField))
      throw new FoundationError('WIKI_API_RESPONSE_INVALID');
    const field = rawField as Record<string, unknown>;
    const name = sourceOptionalText(field.name ?? field.field_name ?? field.key);
    const label = sourceOptionalText(field.label ?? field.title ?? field.display_name);
    const type = sourceOptionalText(field.type ?? field.field_type ?? field.input_type);
    const description = sourceOptionalText(field.description ?? field.help_text);
    const required = field.required;
    if (required !== undefined && typeof required !== 'boolean')
      throw new FoundationError('WIKI_API_RESPONSE_INVALID');
    const rawOptions = field.options;
    let options: string[] | undefined;
    if (rawOptions !== undefined) {
      if (!Array.isArray(rawOptions)) throw new FoundationError('WIKI_API_RESPONSE_INVALID');
      options = rawOptions.map((option) => {
        let value: unknown = option;
        if (typeof option !== 'string') {
          value =
            option && typeof option === 'object' && !Array.isArray(option)
              ? ((option as Record<string, unknown>).label ??
                (option as Record<string, unknown>).name ??
                (option as Record<string, unknown>).value)
              : undefined;
        }
        if (typeof value !== 'string' || value.length > wikiFormFieldTextLimit)
          throw new FoundationError('WIKI_API_RESPONSE_INVALID');
        return value;
      });
    }
    if (!name && !label) throw new FoundationError('WIKI_API_RESPONSE_INVALID');
    return {
      ...(name !== undefined ? { name } : {}),
      ...(label !== undefined ? { label } : {}),
      ...(type !== undefined ? { type } : {}),
      ...(required !== undefined ? { required } : {}),
      ...(description !== undefined ? { description } : {}),
      ...(options !== undefined ? { options } : {}),
    };
  });
}

function sourceResponseFailure(isMutation: boolean, readCode: string): FoundationError {
  return new FoundationError(isMutation ? 'MCP_WRITE_OUTCOME_UNKNOWN' : readCode);
}

export interface RemoteInput {
  groupId: string;
  arguments: z.infer<typeof argumentsSchema>;
  verification?: { dateFrom: string; dateTo: string };
  pagination?: { offset: number };
}
const mutations = new Set([
  'update_ai_task',
  'update_ai_subtask',
  'create_category',
  'update_category',
  'create_work_order',
  'update_work_order',
  'assign_work_order_assignees',
  'create_facility_booking',
  'update_facility_booking',
]);

/** Explicit role-action map for every official Wiki MCP tool. Unknown tools fail closed. */
export const wikiToolActions: Readonly<Record<string, LeafFeatureAction>> = {
  sop_list_tree: 'READ',
  sop_read_file: 'READ',
  sop_write_file: 'UPDATE',
  sop_create_file: 'CREATE',
  sop_create_folder: 'CREATE',
  sop_delete_file: 'DELETE',
  sop_list_masters: 'READ',
  sop_create_master: 'CREATE',
  sop_list_errors: 'READ',
  sop_get_error: 'READ',
  sop_get_manifest: 'READ',
  sop_changes_since: 'READ',
  sop_resolve_error: 'UPDATE',
  sop_smartio_crop_to_form: 'CREATE',
  sop_smartio_list_forms: 'READ',
  sop_smartio_get_form: 'READ',
  sop_smartio_submit_form: 'CREATE',
  sop_smartio_list_submissions: 'READ',
  sop_smartio_get_submission: 'READ',
  sop_smartio_list_tasks: 'READ',
  sop_smartio_get_task: 'READ',
  sop_smartio_update_form_layout: 'UPDATE',
  sop_smartio_complete_task: 'UPDATE',
};

const wikiMutationNames = new Set(
  Object.entries(wikiToolActions)
    .filter(([, action]) => action !== 'READ')
    .map(([name]) => name),
);

if (
  wikiCatalog.some((entry) => wikiToolActions[entry.name] === undefined) ||
  Object.keys(wikiToolActions).some((name) => !wikiCatalog.some((entry) => entry.name === name))
) {
  throw new FoundationError('WIKI_TOOL_PERMISSION_MAP_INCOMPLETE');
}

export async function authorizeWikiRemoteTool(
  authorize: LeafFeatureAuthorizer,
  remote: string,
): Promise<void> {
  const action = remote === libraryArtifactTool ? 'READ' : wikiToolActions[remote];
  if (!action) throw new FoundationError('WIKI_TOOL_FEATURE_POLICY_REQUIRED');
  await authorize('LEAF_WIKI' as LeafFeature, action);
}

export interface RemoteDefinition {
  name: string;
  remote: string;
  wiki: boolean;
  wikiAction?: LeafFeatureAction;
  mutation: boolean;
  description: string;
  schema: z.ZodType<RemoteInput, z.ZodTypeDef, unknown>;
  permission?: PermissionRequest;
}
export const remoteDefinitions: RemoteDefinition[] = [
  ...pmsCatalog.filter((entry) => entry.name !== 'get_ai_tasks'),
  ...wikiCatalog.filter((entry) => !unavailableWikiTools.has(entry.name)),
].map((entry) => {
  const wiki = entry.name.startsWith('sop_');
  const wikiAction = wiki ? wikiToolActions[entry.name] : undefined;
  const schema = convertJsonSchemaToZod(withoutAssistantFields(entry.name, entry.inputSchema));
  if (!schema) throw new FoundationError('MCP_SCHEMA_INVALID');
  let argumentsValidator = makeAssistantArgumentsStrict(entry.name, schema);
  if (entry.name === 'get_work_orders' && argumentsValidator instanceof z.ZodObject) {
    argumentsValidator = argumentsValidator.extend({
      cursor: z.string().min(1).max(4096).nullable().optional(),
    });
  }
  if (entry.name === 'update_ai_subtask' && argumentsValidator instanceof z.ZodObject) {
    argumentsValidator = argumentsValidator.extend({ parent_ai_tasks_id: z.string().min(1) });
  }
  return {
    name: wiki ? `leaf_${entry.name}` : `leaf_pms_${entry.name}`,
    remote: entry.name,
    wiki,
    mutation: wiki ? wikiMutationNames.has(entry.name) : mutations.has(entry.name),
    wikiAction,
    description: entry.description,
    schema: z
      .object({
        groupId,
        arguments: argumentsValidator.pipe(argumentsSchema),
        verification: z
          .object({ dateFrom: z.string().min(1), dateTo: z.string().min(1) })
          .strict()
          .optional(),
        pagination: z.object({ offset: z.number().int().nonnegative().safe() }).strict().optional(),
      })
      .strict(),
    permission: wiki
      ? undefined
      : ({
          moduleCode: entry.name.includes('facility_booking') ? 'MODULE__AMENITIES' : 'MODULE__PMS',
          capability: mutations.has(entry.name) ? 'execute' : 'read',
        } as PermissionRequest),
  };
});
const libraryArtifactSchema = z
  .object({
    groupId,
    arguments: z.object({}).strict(),
  })
  .strict();
remoteDefinitions.push({
  name: `leaf_${libraryArtifactTool}`,
  remote: libraryArtifactTool,
  wiki: true,
  wikiAction: 'READ',
  mutation: false,
  description:
    'List blank form templates visible in the current project. This reads the Wiki library, not submitted form records.',
  schema: libraryArtifactSchema as z.ZodType<RemoteInput, z.ZodTypeDef, unknown>,
});
export const remoteWriteNames: string[] = remoteDefinitions
  .filter((d) => d.mutation)
  .map((d) => d.name);
export type RemotePort = (name: string, input: RemoteInput) => Promise<unknown>;

export function createLeafRemoteTools(
  invoke: RemotePort,
  definitions: readonly RemoteDefinition[] = remoteDefinitions,
): DynamicStructuredTool<
  z.ZodType<RemoteInput, z.ZodTypeDef, unknown>,
  RemoteInput,
  unknown,
  string
>[] {
  return definitions.map(
    (definition) =>
      new DynamicStructuredTool<
        z.ZodType<RemoteInput, z.ZodTypeDef, unknown>,
        RemoteInput,
        unknown,
        string
      >({
        func: async (input) => {
          try {
            return JSON.stringify({
              success: true,
              data: await invoke(definition.name, input),
            });
          } catch (error) {
            const code = error instanceof FoundationError ? error.code : 'MCP_TOOL_FAILED';
            return JSON.stringify({
              success: false,
              ...(code === 'MCP_WRITE_OUTCOME_UNKNOWN' ? { write_outcome: 'unknown' } : {}),
              code,
            });
          }
        },
        name: definition.name,
        description: `${definition.description} Use the current authorized groupId. arguments follows the official schema. ${definition.mutation ? 'Changes real records; human approval and verified resource ownership are required.' : 'Read source data; do not infer complete totals from a server-limited response.'}`,
        schema: definition.schema,
      }),
  );
}

const resultSchema = z
  .object({
    isError: z.boolean().optional(),
    content: z.array(z.object({ type: z.literal('text'), text: z.string() })),
  })
  .passthrough();
type SourceResult = z.infer<typeof resultSchema>;

function rows(result: SourceResult): Array<z.infer<typeof argumentsSchema>> {
  const output: Array<z.infer<typeof argumentsSchema>> = [];
  for (const content of result.content) {
    const parsed: unknown = JSON.parse(content.text);
    const array = Array.isArray(parsed) ? parsed : [parsed];
    for (const row of array) output.push(argumentsSchema.parse(row));
  }
  return output;
}

function assertGroupFields(value: unknown, expected: string): boolean {
  if (!value || typeof value !== 'object') return false;
  let found = false;
  for (const [key, child] of Object.entries(value)) {
    if (key === 'id_group' || key === 'group_id') {
      const actualGroup = sourceGroupId(child);
      if (!actualGroup || actualGroup !== expected)
        throw new FoundationError('MCP_RESOURCE_SCOPE_MISMATCH');
      found = true;
    } else if (child && typeof child === 'object') {
      found = assertGroupFields(child, expected) || found;
    }
  }
  return found;
}

function assertWikiFormAccess(
  forms: Array<z.infer<typeof argumentsSchema>>,
  expectedGroup: string,
  expectedThreadId: string,
  expectedFormId: string,
  requireOwner: boolean,
): void {
  // list_forms has no pagination or completeness signal, so a capped result cannot prove uniqueness.
  if (forms.length >= wikiFormLookupLimit)
    throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
  if (
    !forms.every(
      (form) =>
        sourceTextId(form.thread_id) !== undefined && sourceTextId(form.form_id) !== undefined,
    )
  )
    throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
  const matches = forms.filter(
    (form) =>
      sourceTextId(form.thread_id) === expectedThreadId &&
      sourceTextId(form.form_id) === expectedFormId,
  );
  if (matches.length !== 1) throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');

  const form = matches[0];
  const ownerMatches = sourceGroupId(form.group_id) === expectedGroup;
  if (!ownerMatches)
    throw new FoundationError(
      requireOwner ? 'WIKI_FORM_OWNER_REQUIRED' : 'WIKI_RESOURCE_SCOPE_NOT_VERIFIED',
    );
  if (!forms.every((form) => sourceGroupId(form.group_id) === expectedGroup))
    throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
}

/** Server-owned endpoints and credentials; no model-controlled destination or retry of writes. */
export class LeafRemoteClient {
  constructor(
    private readonly pmsEndpoint: string | undefined,
    private readonly wikiEndpoint: string | undefined,
    private readonly wikiToken: () => string | undefined,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly wikiApiToken: () => string | undefined = () => undefined,
  ) {
    for (const [endpoint, path] of [
      [pmsEndpoint, '/pms/mcp/ai-tools'],
      [wikiEndpoint, '/api/ai/sop/mcp'],
    ]) {
      if (endpoint === undefined) continue;
      const url = new URL(endpoint);
      if (
        url.protocol !== 'https:' ||
        url.pathname !== path ||
        url.username ||
        url.password ||
        url.search ||
        url.hash
      )
        throw new FoundationError('INVALID_MCP_ENDPOINT');
    }
  }

  private endpoint(wiki: boolean): string {
    const endpoint = wiki ? this.wikiEndpoint : this.pmsEndpoint;
    if (!endpoint) throw new FoundationError('MCP_ENDPOINT_NOT_CONFIGURED');
    return endpoint;
  }

  private async rpc(
    wiki: boolean,
    name: string,
    args: RemoteInput['arguments'],
  ): Promise<SourceResult> {
    if (
      bridgeOnlyArguments[name]?.some((field) => Object.prototype.hasOwnProperty.call(args, field))
    )
      throw new FoundationError('MCP_ARGUMENTS_INVALID');
    const officialValidator = officialValidators.get(name);
    if (officialValidator && !officialValidator(args))
      throw new FoundationError('MCP_ARGUMENTS_INVALID');
    const token = wiki ? this.wikiToken() : undefined;
    if (wiki && !token) throw new FoundationError('WIKI_MCP_TOKEN_NOT_CONFIGURED');
    const id = randomUUID();
    const isMutation = mutations.has(name) || wikiMutationNames.has(name);
    let response: Response;
    try {
      response = await this.fetchImpl(this.endpoint(wiki), {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          ...(token ? { Authorization: `Bearer ${token}`, token } : {}),
        },
        body: JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'tools/call',
          params: { name, arguments: args },
        }),
      });
    } catch {
      throw new FoundationError(isMutation ? 'MCP_WRITE_OUTCOME_UNKNOWN' : 'MCP_TRANSPORT_FAILED');
    }
    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        throw sourceResponseFailure(
          isMutation,
          response.status === 401 ? 'MCP_AUTHENTICATION_FAILED' : 'MCP_HTTP_FAILED',
        );
      }
      throw sourceResponseFailure(
        isMutation,
        response.status === 401 ? 'MCP_AUTHENTICATION_FAILED' : 'MCP_HTTP_FAILED',
      );
    }
    if (!response.body) throw sourceResponseFailure(isMutation, 'MCP_RESPONSE_INVALID');
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      while (true) {
        const part = await reader.read().catch(() => {
          throw new FoundationError(
            isMutation ? 'MCP_WRITE_OUTCOME_UNKNOWN' : 'MCP_TRANSPORT_FAILED',
          );
        });
        if (part.done) break;
        bytes += part.value.byteLength;
        if (bytes > 1024 * 1024) {
          try {
            await reader.cancel();
          } catch {
            throw sourceResponseFailure(isMutation, 'MCP_RESPONSE_TOO_LARGE');
          }
          throw sourceResponseFailure(isMutation, 'MCP_RESPONSE_TOO_LARGE');
        }
        chunks.push(part.value);
      }
    } finally {
      reader.releaseLock();
    }
    const responseSchema = z.object({
      jsonrpc: z.literal('2.0'),
      id: z.string(),
      error: z.unknown().optional(),
      result: resultSchema.optional(),
    });
    let envelope: z.infer<typeof responseSchema>;
    try {
      envelope = responseSchema.parse(
        JSON.parse(new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks))),
      );
    } catch {
      throw sourceResponseFailure(isMutation, 'MCP_RESPONSE_INVALID');
    }
    if (envelope.id !== id || envelope.error || !envelope.result || envelope.result.isError)
      throw sourceResponseFailure(isMutation, 'MCP_SOURCE_FAILED');
    for (const part of envelope.result.content) {
      if (part.text.split(/\r?\n/).some((line) => /^\s*(Error|Failed|Unable)\b/i.test(line)))
        throw sourceResponseFailure(isMutation, 'MCP_SOURCE_FAILED');
      if (part.text.trim().startsWith('{')) {
        let parsed: z.infer<typeof argumentsSchema>;
        try {
          parsed = argumentsSchema.parse(JSON.parse(part.text));
        } catch {
          throw sourceResponseFailure(isMutation, 'MCP_RESPONSE_INVALID');
        }
        if (parsed.success === false || parsed.ok === false)
          throw sourceResponseFailure(isMutation, 'MCP_SOURCE_FAILED');
      }
    }
    return envelope.result;
  }

  private async assertWikiFormAccess(
    group: string,
    threadId: unknown,
    formId: unknown,
    requireOwner: boolean,
  ): Promise<void> {
    const exactThreadId = sourceTextId(threadId);
    const exactFormId = sourceTextId(formId);
    if (!exactThreadId || !exactFormId)
      throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    const forms = rows(
      await this.rpc(true, 'sop_smartio_list_forms', {
        group_id: group,
        limit: wikiFormLookupLimit,
      }),
    );
    assertWikiFormAccess(forms, group, exactThreadId, exactFormId, requireOwner);
  }

  private async listWikiGroupFormPairs(
    group: string,
  ): Promise<Map<string, { threadId: string; formId: string }>> {
    const forms = rows(
      await this.rpc(true, 'sop_smartio_list_forms', {
        group_id: group,
        limit: wikiFormLookupLimit,
      }),
    );
    if (
      forms.length >= wikiFormLookupLimit ||
      !forms.every(
        (form) =>
          sourceTextId(form.thread_id) !== undefined &&
          sourceTextId(form.form_id) !== undefined &&
          sourceGroupId(form.group_id) === group,
      )
    )
      throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
    const pairs = new Map<string, { threadId: string; formId: string }>();
    for (const form of forms) {
      const threadId = sourceTextId(form.thread_id);
      const formId = sourceTextId(form.form_id);
      if (!threadId || !formId) throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      const key = JSON.stringify([threadId, formId]);
      if (pairs.has(key)) throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      pairs.set(key, { threadId, formId });
    }
    return pairs;
  }

  private async listWikiLibraryArtifacts(group: string): Promise<unknown> {
    const token = this.wikiApiToken();
    if (!token) throw new FoundationError('WIKI_API_TOKEN_NOT_CONFIGURED');
    const endpoint = new URL('/api/ai/sop/smart-io/artifacts', this.endpoint(true));
    endpoint.searchParams.set('group_id', group);
    endpoint.searchParams.set('group_match', 'assigned_or_shared');
    endpoint.searchParams.set('limit', String(wikiLibraryArtifactLimit));
    let response: Response;
    try {
      response = await this.fetchImpl(endpoint, {
        method: 'GET',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: { Accept: 'application/json', Authorization: `Bearer ${token}` },
      });
    } catch {
      throw new FoundationError('WIKI_API_TRANSPORT_FAILED');
    }
    if (!response.ok) {
      try {
        await response.body?.cancel();
      } catch {
        throw new FoundationError('WIKI_API_REQUEST_FAILED');
      }
      throw new FoundationError(
        response.status === 401 ? 'WIKI_API_AUTHENTICATION_FAILED' : 'WIKI_API_REQUEST_FAILED',
      );
    }
    let body: unknown;
    try {
      if (!response.body) throw new Error('empty response');
      const reader = response.body.getReader();
      const chunks: Uint8Array[] = [];
      let bytes = 0;
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.byteLength;
          if (bytes > 1024 * 1024) {
            await reader.cancel();
            throw new Error('response too large');
          }
          chunks.push(part.value);
        }
      } finally {
        reader.releaseLock();
      }
      const text = new TextDecoder('utf8', { fatal: true }).decode(Buffer.concat(chunks));
      body = JSON.parse(text);
    } catch {
      throw new FoundationError('WIKI_API_RESPONSE_INVALID');
    }
    const envelope = z
      .object({
        ok: z.literal(true),
        status: z.number().optional(),
        artifacts: z.array(z.record(z.string(), z.unknown())),
      })
      .safeParse(body);
    if (!envelope.success) throw new FoundationError('WIKI_API_RESPONSE_INVALID');
    const artifacts = envelope.data.artifacts;
    const scoped = artifacts.filter((artifact) => {
      const ownerGroup = sourceGroupScopeId(artifact.group_id);
      const visibleTo = artifact.visible_to_groups;
      if (visibleTo !== undefined && !Array.isArray(visibleTo))
        throw new FoundationError('WIKI_API_RESPONSE_INVALID');
      const groups = (visibleTo ?? []).map(sourceGroupScopeId);
      if (groups.some((id) => id === undefined))
        throw new FoundationError('WIKI_API_RESPONSE_INVALID');
      return ownerGroup === group || groups.includes(group);
    });
    if (artifacts.length > wikiLibraryArtifactLimit || scoped.length !== artifacts.length)
      throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');

    return {
      sourceTool: libraryArtifactTool,
      groupId: group,
      observedAt: new Date().toISOString(),
      sourceCompleteness: 'unknown',
      result: scoped.map((artifact) => {
        const id = sourceOpaqueId(artifact.id ?? artifact.artifact_id);
        const name = sourceTextId(artifact.name ?? artifact.title);
        if (!id || !name) throw new FoundationError('WIKI_API_RESPONSE_INVALID');
        const fields = sourceFormFields(artifact.fields);
        return {
          id,
          name,
          ...(typeof artifact.description === 'string'
            ? { description: artifact.description }
            : {}),
          ...(typeof artifact.form_type === 'string' ? { formType: artifact.form_type } : {}),
          ...(fields ? { fieldCount: fields.length, fields } : {}),
          ...(sourceTextId(artifact.source_thread_id)
            ? { sourceThreadId: artifact.source_thread_id }
            : {}),
          ...(sourceTextId(artifact.source_form_id)
            ? { sourceFormId: artifact.source_form_id }
            : {}),
          ...(typeof artifact.updated_at === 'string' ? { updatedAt: artifact.updated_at } : {}),
          ...(typeof artifact.status === 'string' ? { status: artifact.status } : {}),
        };
      }),
    };
  }

  async call(name: string, input: RemoteInput, owner: AuthContext): Promise<unknown> {
    const definition = remoteDefinitions.find((item) => item.name === name);
    if (!definition) throw new FoundationError('MCP_TOOL_NOT_ALLOWED');
    this.endpoint(definition.wiki);
    rejectAssistantOwnedFields(definition.remote, input?.arguments);
    let parsed: RemoteInput;
    try {
      parsed = definition.schema.parse(input) as RemoteInput;
    } catch {
      throw new FoundationError('MCP_ARGUMENTS_INVALID');
    }
    const args = { ...parsed.arguments };
    const group = parsed.groupId;
    const leafUserId = owner.leafUserId;
    const remote = definition.remote;
    const authenticatedActorId =
      remote === 'create_facility_booking' || remote === 'assign_work_order_assignees'
        ? authenticatedPmsUserId(leafUserId)
        : undefined;
    if (remote === 'create_facility_booking') args.id_user = authenticatedActorId;
    let wikiTaskFormPairs: Map<string, { threadId: string; formId: string }> | undefined;
    if (remote === libraryArtifactTool) return this.listWikiLibraryArtifacts(group);
    if (definition.wiki) {
      if (!this.wikiToken()) throw new FoundationError('WIKI_MCP_TOKEN_NOT_CONFIGURED');
      if (['sop_list_errors', 'sop_get_error', 'sop_resolve_error'].includes(remote))
        throw new FoundationError('WIKI_GLOBAL_ADMIN_SCOPE_REQUIRED');
      if (remote === 'sop_smartio_crop_to_form')
        throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      const official = wikiCatalog.find((item) => item.name === remote);
      if (official && 'group_id' in official.inputSchema.properties) {
        if (args.group_id !== undefined && sourceGroupId(args.group_id) !== group)
          throw new FoundationError('GROUP_NOT_AUTHORIZED');
        const property = official.inputSchema.properties.group_id;
        if (!property) throw new FoundationError('MCP_SCHEMA_INVALID');
        args.group_id = property.type === 'string' ? group : Number(group);
      }
      if (remote === 'sop_write_file') {
        const yaml = typeof args.path === 'string' && /\.ya?ml$/i.test(args.path);
        if (yaml ? !argumentsSchema.safeParse(args.data).success : typeof args.data !== 'string')
          throw new FoundationError('MCP_ARGUMENTS_INVALID');
      }
      if (remote === 'sop_smartio_get_form') {
        await this.assertWikiFormAccess(group, args.thread_id, args.form_id, false);
      } else if (remote === 'sop_smartio_list_submissions') {
        const hasThreadId = args.thread_id !== undefined;
        const hasFormId = args.form_id !== undefined;
        if (hasThreadId !== hasFormId) throw new FoundationError('MCP_ARGUMENTS_INVALID');
        if (hasThreadId) {
          await this.assertWikiFormAccess(group, args.thread_id, args.form_id, false);
        }
      } else if (
        remote === 'sop_smartio_submit_form' ||
        remote === 'sop_smartio_update_form_layout'
      ) {
        await this.assertWikiFormAccess(group, args.thread_id, args.form_id, true);
        const verified = await this.rpc(true, 'sop_smartio_get_form', {
          thread_id: args.thread_id,
          form_id: args.form_id,
        });
        const resourceRows = rows(verified);
        if (
          resourceRows.length !== 1 ||
          sourceTextId(resourceRows[0].thread_id) !== sourceTextId(args.thread_id) ||
          sourceTextId(resourceRows[0].form_id) !== sourceTextId(args.form_id)
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
        if (remote === 'sop_smartio_submit_form') {
          const schema = argumentsSchema.safeParse(resourceRows[0].schema);
          if (!schema.success || schema.data.type !== 'object')
            throw new FoundationError('FORM_SCHEMA_NOT_VERIFIED');
          const validateForm = validator.compile(schema.data);
          if (!validateForm(args.data)) throw new FoundationError('FORM_DATA_INVALID');
        }
      } else if (remote === 'sop_smartio_get_task' || remote === 'sop_smartio_complete_task') {
        const verified = await this.rpc(true, 'sop_smartio_get_task', { task_id: args.task_id });
        const taskRows = rows(verified);
        if (
          taskRows.length !== 1 ||
          sourceOpaqueId(taskRows[0].task_id) !== sourceOpaqueId(args.task_id) ||
          !sourceTextId(taskRows[0].thread_id) ||
          !sourceTextId(taskRows[0].form_id)
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
        await this.assertWikiFormAccess(
          group,
          taskRows[0].thread_id,
          taskRows[0].form_id,
          remote === 'sop_smartio_complete_task',
        );
        if (remote === 'sop_smartio_get_task')
          return {
            sourceTool: remote,
            groupId: group,
            observedAt: new Date().toISOString(),
            result: verified,
          };
      } else if (remote === 'sop_smartio_list_tasks') {
        wikiTaskFormPairs = await this.listWikiGroupFormPairs(group);
        const threadId = args.thread_id === undefined ? undefined : sourceTextId(args.thread_id);
        const formId = args.form_id === undefined ? undefined : sourceTextId(args.form_id);
        if ((args.thread_id !== undefined && !threadId) || (args.form_id !== undefined && !formId))
          throw new FoundationError('MCP_ARGUMENTS_INVALID');
        const matchingPairs = [...wikiTaskFormPairs.values()];
        if (
          (threadId !== undefined && !matchingPairs.some((pair) => pair.threadId === threadId)) ||
          (formId !== undefined && !matchingPairs.some((pair) => pair.formId === formId)) ||
          (threadId !== undefined &&
            formId !== undefined &&
            !wikiTaskFormPairs.has(JSON.stringify([threadId, formId])))
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      } else if (!official || !('group_id' in official.inputSchema.properties)) {
        let preflight = 'sop_smartio_get_form';
        if (remote.includes('submission')) preflight = 'sop_smartio_get_submission';
        const verified = await this.rpc(true, preflight, {
          ...(args.thread_id !== undefined ? { thread_id: args.thread_id } : {}),
          ...(args.form_id !== undefined ? { form_id: args.form_id } : {}),
          ...(args.submission_id !== undefined ? { submission_id: args.submission_id } : {}),
          ...(args.task_id !== undefined ? { task_id: args.task_id } : {}),
        });
        const resourceRows = rows(verified);
        if (
          !resourceRows.every((row) => {
            const groupMatches = assertGroupFields(row, group);
            if (preflight === 'sop_smartio_get_task')
              return groupMatches && sourceOpaqueId(row.task_id) === sourceOpaqueId(args.task_id);
            if (preflight === 'sop_smartio_get_submission')
              return (
                groupMatches &&
                sourceTextId(row.thread_id) === sourceTextId(args.thread_id) &&
                sourceTextId(row.form_id) === sourceTextId(args.form_id) &&
                sourceOpaqueId(row.submission_id) === sourceOpaqueId(args.submission_id)
              );
            return (
              groupMatches &&
              sourceTextId(row.thread_id) === sourceTextId(args.thread_id) &&
              sourceTextId(row.form_id) === sourceTextId(args.form_id)
            );
          }) ||
          resourceRows.length === 0
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
        if (remote === 'sop_smartio_get_submission')
          await this.assertWikiFormAccess(group, args.thread_id, args.form_id, false);
      }
      if (remote === 'sop_smartio_submit_form') {
        if (args.user_id !== undefined && String(args.user_id) !== leafUserId)
          throw new FoundationError('MCP_ACTOR_MISMATCH');
        args.user_id = leafUserId;
        if (
          args.user_email !== undefined ||
          args.email !== undefined ||
          args.sub_group_id !== undefined ||
          args.artifact_id !== undefined
        )
          throw new FoundationError('FORM_ATTRIBUTION_NOT_VERIFIED');
      }
      const result = await this.rpc(true, remote, args);
      if (remote === 'sop_smartio_list_forms') {
        const formRows = rows(result);
        if (
          !formRows.every(
            (form) =>
              sourceTextId(form.thread_id) !== undefined &&
              sourceTextId(form.form_id) !== undefined &&
              sourceGroupId(form.group_id) === group,
          )
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      }
      if (remote === 'sop_smartio_list_tasks') {
        if (!wikiTaskFormPairs) throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
        const verifiedFormPairs = wikiTaskFormPairs;
        const taskRows = rows(result);
        const seenTaskIds = new Set<string>();
        if (
          !taskRows.every((task) => {
            const taskId = sourceOpaqueId(task.task_id);
            const threadId = sourceTextId(task.thread_id);
            const formId = sourceTextId(task.form_id);
            if (!taskId || !threadId || !formId || seenTaskIds.has(taskId)) return false;
            seenTaskIds.add(taskId);
            return true;
          })
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
        const scopedTasks = taskRows.filter((task) => {
          const threadId = sourceTextId(task.thread_id);
          const formId = sourceTextId(task.form_id);
          return (
            threadId !== undefined &&
            formId !== undefined &&
            verifiedFormPairs.has(JSON.stringify([threadId, formId]))
          );
        });
        return {
          sourceTool: remote,
          groupId: group,
          observedAt: new Date().toISOString(),
          sourceCompleteness: 'unknown',
          result: {
            ...(result.isError === undefined ? {} : { isError: result.isError }),
            content: [{ type: 'text', text: JSON.stringify(scopedTasks) }],
          },
        };
      }
      if (remote === 'sop_smartio_get_form') {
        const formRows = rows(result);
        if (
          formRows.length !== 1 ||
          sourceTextId(formRows[0].thread_id) !== sourceTextId(args.thread_id) ||
          sourceTextId(formRows[0].form_id) !== sourceTextId(args.form_id)
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      }
      if (remote === 'sop_smartio_get_submission') {
        const submissionRows = rows(result);
        if (
          submissionRows.length !== 1 ||
          !assertGroupFields(submissionRows[0], group) ||
          sourceTextId(submissionRows[0].thread_id) !== sourceTextId(args.thread_id) ||
          sourceTextId(submissionRows[0].form_id) !== sourceTextId(args.form_id) ||
          sourceOpaqueId(submissionRows[0].submission_id) !== sourceOpaqueId(args.submission_id)
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
      }
      if (remote === 'sop_smartio_list_submissions') {
        const submissionRows = rows(result);
        const expectedThreadId = sourceTextId(args.thread_id);
        const expectedFormId = sourceTextId(args.form_id);
        const isSingleForm = expectedThreadId !== undefined && expectedFormId !== undefined;
        if (
          !submissionRows.every((row) => {
            const rowThreadId = sourceTextId(row.thread_id);
            const rowFormId = sourceTextId(row.form_id);
            return (
              sourceGroupId(row.group_id) === group &&
              rowThreadId !== undefined &&
              rowFormId !== undefined &&
              (!isSingleForm ||
                (rowThreadId === expectedThreadId && rowFormId === expectedFormId)) &&
              (isSingleForm || sourceGroupId(row.form_group_id) === group)
            );
          })
        )
          throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
        if (!isSingleForm && submissionRows.length > 0) {
          const forms = rows(
            await this.rpc(true, 'sop_smartio_list_forms', {
              group_id: group,
              limit: wikiFormLookupLimit,
            }),
          );
          const verifiedPairs = new Set<string>();
          for (const submission of submissionRows) {
            const threadId = sourceTextId(submission.thread_id);
            const formId = sourceTextId(submission.form_id);
            if (!threadId || !formId) throw new FoundationError('WIKI_RESOURCE_SCOPE_NOT_VERIFIED');
            const pair = JSON.stringify([threadId, formId]);
            if (verifiedPairs.has(pair)) continue;
            assertWikiFormAccess(forms, group, threadId, formId, false);
            verifiedPairs.add(pair);
          }
        }
      }
      return { sourceTool: remote, groupId: group, observedAt: new Date().toISOString(), result };
    }

    if (args.id_group !== undefined && sourceGroupId(args.id_group) !== group)
      throw new FoundationError('GROUP_NOT_AUTHORIZED');
    const official = pmsCatalog.find((entry) => entry.name === remote);
    if (official && 'id_group' in official.inputSchema.properties) args.id_group = Number(group);
    if (remote === 'create_work_order') {
      const categoryId = args.id_category;
      const subcategoryId = args.sub_id_category;
      if (
        subcategoryId !== undefined &&
        subcategoryId !== 0 &&
        (categoryId === undefined || categoryId === 0)
      )
        throw new FoundationError('WORK_CATEGORY_PARENT_REQUIRED');
      if (categoryId !== undefined && categoryId !== 0) {
        const categories = rows(
          await this.rpc(false, 'get_main_category', {
            id_group: Number(group),
            include_global: true,
          }),
        );
        const matches = categories.filter(
          (row) => String(row.id_main_category) === String(categoryId),
        );
        const category = matches[0];
        if (
          matches.length !== 1 ||
          ![group, '0'].includes(sourceGroupScopeId(category.id_group) ?? '')
        )
          throw new FoundationError('WORK_CATEGORY_SCOPE_NOT_VERIFIED');
        if (subcategoryId !== undefined && subcategoryId !== 0) {
          const children = z.array(argumentsSchema).parse(category.subcategories);
          const selected = children.filter(
            (child) => String(child.id_sub_category) === String(subcategoryId),
          );
          if (
            selected.length !== 1 ||
            String(selected[0].id_main_category) !== String(categoryId) ||
            ![group, '0'].includes(sourceGroupScopeId(selected[0].id_group) ?? '')
          )
            throw new FoundationError('WORK_SUBCATEGORY_SCOPE_NOT_VERIFIED');
        }
      }
    }
    if (remote === 'get_ai_tasks')
      throw new FoundationError('PMS_TASK_LIST_GROUP_FILTER_UNAVAILABLE');
    if (remote === 'get_ai_task_details') {
      const result = await this.rpc(false, remote, args);
      const detailRows = rows(result);
      if (detailRows.length !== 1) throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      const task = argumentsSchema.safeParse(detailRows[0].ai_tasks);
      if (
        !task.success ||
        sourceOpaqueId(task.data.ai_tasks_id) !== sourceOpaqueId(args.ai_tasks_id) ||
        sourceGroupId(task.data.id_group) !== group ||
        !assertGroupFields(detailRows[0], group)
      )
        throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      return { sourceTool: remote, groupId: group, observedAt: new Date().toISOString(), result };
    }
    if (remote === 'update_ai_task' || remote === 'update_ai_subtask') {
      const taskId = remote === 'update_ai_task' ? args.ai_tasks_id : args.parent_ai_tasks_id;
      if (typeof taskId !== 'string' || !taskId.trim())
        throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      const cursorSet = new Set<string>();
      const seenSubtaskIds = new Set<string>();
      let cursor: string | null = null;
      let expectedTotal: number | undefined;
      let matchCount = 0;
      let seenSubtaskCount = 0;
      for (let pageNumber = 0; pageNumber < 100; pageNumber += 1) {
        const detail = await this.rpc(false, 'get_ai_task_details', {
          id_group: Number(group),
          ai_tasks_id: taskId,
          include_subtasks: remote === 'update_ai_subtask',
          subtask_limit: 200,
          ...(remote === 'update_ai_subtask' && cursor !== null ? { subtask_cursor: cursor } : {}),
        });
        const detailRows = rows(detail);
        const task =
          detailRows.length === 1 ? argumentsSchema.safeParse(detailRows[0].ai_tasks) : undefined;
        if (
          detailRows.length !== 1 ||
          !task?.success ||
          sourceOpaqueId(task.data.ai_tasks_id) !== sourceOpaqueId(taskId) ||
          sourceGroupId(task.data.id_group) !== group ||
          !assertGroupFields(detailRows[0], group)
        )
          throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
        if (remote === 'update_ai_task') break;
        const page = argumentsSchema.safeParse(detailRows[0].subtasks);
        const items = page.success ? page.data.items : undefined;
        const total = page.success ? page.data.total : undefined;
        const hasMore = page.success ? page.data.has_more : undefined;
        const nextCursor = page.success ? page.data.next_cursor : undefined;
        if (
          !Array.isArray(items) ||
          !Number.isSafeInteger(total) ||
          Number(total) < 0 ||
          typeof hasMore !== 'boolean' ||
          !(nextCursor === null || typeof nextCursor === 'string') ||
          (expectedTotal !== undefined && total !== expectedTotal) ||
          items.some((subtask) => {
            const subtaskId = sourceOpaqueId(subtask.ai_subtasks_id);
            if (
              sourceOpaqueId(subtask.ai_tasks_id) !== sourceOpaqueId(taskId) ||
              !subtaskId ||
              seenSubtaskIds.has(subtaskId)
            )
              return true;
            seenSubtaskIds.add(subtaskId);
            return false;
          }) ||
          (hasMore && (!nextCursor || nextCursor === cursor || items.length === 0)) ||
          (!hasMore && nextCursor !== null)
        )
          throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
        expectedTotal = Number(total);
        seenSubtaskCount += items.length;
        matchCount += items.filter(
          (subtask) =>
            sourceOpaqueId(subtask.ai_subtasks_id) === sourceOpaqueId(args.ai_subtasks_id),
        ).length;
        if (!hasMore) {
          if (matchCount !== 1 || seenSubtaskCount !== expectedTotal)
            throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
          delete args.parent_ai_tasks_id;
          break;
        }
        if (!nextCursor || cursorSet.has(nextCursor))
          throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
        cursorSet.add(nextCursor);
        cursor = nextCursor;
        if (pageNumber === 99) throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      }
    }
    if (remote === 'get_work_orders' && args.work_order_id !== undefined) {
      const reader = new LeafWorkOrderMcpReader(this.endpoint(false), this.fetchImpl);
      return reader.readExact(owner, group, Number(args.work_order_id));
    }
    if (remote === 'get_vendor_users_by_vendor') {
      const vendors = rows(
        await this.rpc(false, 'get_vendors_by_group', { id_group: Number(group) }),
      );
      if (
        !vendors.some(
          (row) =>
            String(row.id_vendor) === String(args.id_vendor) &&
            sourceGroupId(row.id_group) === group,
        )
      )
        throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
    }
    if (
      ['update_work_order', 'get_work_order_assignees', 'assign_work_order_assignees'].includes(
        remote,
      )
    ) {
      const reader = new LeafWorkOrderMcpReader(this.endpoint(false), this.fetchImpl);
      await reader.readExact(owner, group, Number(args.id_work_order));
      if (remote === 'assign_work_order_assignees') {
        if (
          args.parent_id_feedback_assignee !== undefined &&
          args.parent_id_feedback_assignee !== 0
        )
          throw new FoundationError('ASSIGNMENT_PARENT_SCOPE_NOT_VERIFIED');
        if (args.by_id_user !== undefined && String(args.by_id_user) !== leafUserId)
          throw new FoundationError('MCP_ACTOR_MISMATCH');
        args.by_id_user = authenticatedActorId;
        const users = rows(
          await this.rpc(false, 'get_users_by_group', {
            id_group: Number(group),
            for_work_order_assignee: 1,
            limit: 200,
          }),
        );
        if (
          !Array.isArray(args.user_ids) ||
          !args.user_ids.every((id) => users.some((user) => String(user.id_user) === String(id)))
        )
          throw new FoundationError('WORK_ASSIGNEE_SCOPE_NOT_VERIFIED');
      }
    }
    if (remote === 'create_category' || remote === 'update_category') {
      const category = argumentsSchema.parse(args.category);
      if (category.id_group !== undefined && sourceGroupId(category.id_group) !== group)
        throw new FoundationError('GROUP_NOT_AUTHORIZED');
      if (
        remote === 'create_category' &&
        (typeof category.category_name !== 'string' || !category.category_name.trim())
      )
        throw new FoundationError('MISSING_REQUIRED_FIELD');
      if (remote === 'update_category') {
        const categories = rows(
          await this.rpc(false, 'get_main_category', {
            id_group: Number(group),
            include_global: false,
          }),
        );
        if (
          !categories.some(
            (row) =>
              String(row.id_main_category) === String(args.id_category) &&
              sourceGroupId(row.id_group) === group,
          )
        )
          throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      }
      args.category = { ...category, id_group: Number(group) };
    }
    if (remote === 'create_facility_booking') {
      const items = rows(
        await this.rpc(false, 'get_eqp_items_by_group', { id_group: Number(group) }),
      );
      if (!items.some((row) => String(row.id_item) === String(args.id_item)))
        throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      if (args.id_house !== undefined && args.id_house !== null)
        throw new FoundationError('HOUSE_SCOPE_NOT_VERIFIED');
    }
    if (remote === 'update_facility_booking') {
      if (!parsed.verification || parsed.verification.dateFrom >= parsed.verification.dateTo)
        throw new FoundationError('BOOKING_VERIFICATION_WINDOW_REQUIRED');
      const response = rows(
        await this.rpc(false, 'get_eqp_bookings_by_group', {
          id_group: Number(group),
          date_from: parsed.verification.dateFrom,
          date_to: parsed.verification.dateTo,
          include_canceled: true,
        }),
      );
      const bookings = z.array(argumentsSchema).parse(response[0]?.bookings);
      if (!bookings.some((booking) => String(booking.id_booking) === String(args.id_booking)))
        throw new FoundationError('BOOKING_SCOPE_NOT_VERIFIED');
      const booking = argumentsSchema.parse(args.booking);
      if (booking.id_group !== undefined && sourceGroupId(booking.id_group) !== group)
        throw new FoundationError('GROUP_NOT_AUTHORIZED');
      if (booking.id_user !== undefined && String(booking.id_user) !== leafUserId)
        throw new FoundationError('MCP_ACTOR_MISMATCH');
      if (booking.id_item !== undefined) {
        const items = rows(
          await this.rpc(false, 'get_eqp_items_by_group', { id_group: Number(group) }),
        );
        if (!items.some((item) => String(item.id_item) === String(booking.id_item)))
          throw new FoundationError('MCP_RESOURCE_SCOPE_NOT_VERIFIED');
      }
      if (booking.id_house !== undefined) throw new FoundationError('HOUSE_SCOPE_NOT_VERIFIED');
    }
    if (
      remote === 'create_work_order' &&
      args.ai_subtasks_id !== undefined &&
      args.ai_subtasks_id !== null
    )
      throw new FoundationError('SUBTASK_SCOPE_VERIFICATION_REQUIRED');
    const result = await this.rpc(false, remote, args);
    if (remote === 'update_ai_task' || remote === 'update_ai_subtask') {
      const evidence = rows(result);
      if (
        evidence.length !== 1 ||
        evidence[0].ok !== true ||
        !Number.isSafeInteger(evidence[0].updated_rows) ||
        Number(evidence[0].updated_rows) < 1
      )
        throw new FoundationError('MCP_WRITE_OUTCOME_UNKNOWN');
    }
    return { sourceTool: remote, groupId: group, observedAt: new Date().toISOString(), result };
  }
}
