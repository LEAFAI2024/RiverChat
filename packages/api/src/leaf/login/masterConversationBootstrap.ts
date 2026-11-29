import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Request, RequestHandler, Response } from 'express';
import { resolveModelSpecEndpoint } from 'librechat-data-provider';
import type { TSpecsConfig } from 'librechat-data-provider';
import { leafModelSelectionError } from './models';

const rcSelection: z.ZodObject<
  {
    id: z.ZodEffects<z.ZodString, string, string>;
    version: z.ZodEffects<z.ZodNumber, number, number>;
  },
  'strict'
> = z
  .object({
    id: z
      .string()
      .min(1)
      .max(256)
      .refine((id) => id.trim() === id),
    version: z.number().int().nonnegative().refine(Number.isSafeInteger),
  })
  .strict();
const singleMasterScope: z.ZodObject<
  { type: z.ZodLiteral<'single'>; groupIds: z.ZodTuple<[z.ZodString]> },
  'strict'
> = z
  .object({
    type: z.literal('single'),
    groupIds: z.tuple([z.string().regex(/^[1-9]\d*$/)]),
  })
  .strict();
const allGroupMasterScope: z.ZodObject<
  {
    type: z.ZodLiteral<'all-group'>;
    groupIds: z.ZodEffects<z.ZodArray<z.ZodString>, string[], string[]>;
  },
  'strict'
> = z
  .object({
    type: z.literal('all-group'),
    groupIds: z
      .array(z.string().regex(/^[1-9]\d*$/))
      .min(1)
      .refine((ids) => new Set(ids).size === ids.length),
  })
  .strict();
const masterScope: z.ZodDiscriminatedUnion<
  'type',
  [typeof singleMasterScope, typeof allGroupMasterScope]
> = z.discriminatedUnion('type', [singleMasterScope, allGroupMasterScope]);
const masterRequestScope = z.discriminatedUnion('type', [
  singleMasterScope.extend({ rcSelection: rcSelection.optional() }),
  allGroupMasterScope.extend({ rcSelection: rcSelection.optional() }),
]);
const input = z.object({ leafRoom: masterRequestScope }).strict();

type MasterRequestScope = z.infer<typeof masterRequestScope>;

function masterPointerScope(room: MasterRequestScope): z.infer<typeof masterScope> {
  if (room.type === 'single') return { type: 'single', groupIds: room.groupIds };
  return { type: 'all-group', groupIds: room.groupIds };
}

function isSavedConversation(value: unknown, conversationId: string): boolean {
  return (
    value !== null &&
    typeof value === 'object' &&
    'conversationId' in value &&
    value.conversationId === conversationId
  );
}

export interface MasterConversationBootstrapOptions {
  isLeafUser: (req: Request) => boolean;
  getModelSpecs: (req: Request) => TSpecsConfig | undefined;
  getMasterAgentId: (req: Request) => Promise<string | null>;
  resolveAuthorizedAgentModel: (req: Request, agentId: string) => Promise<string | null>;
  canUseOpenAIModel: (req: Request, model: string) => Promise<boolean>;
  captureConversation: (
    req: Request,
    res: Response,
    conversationId: string,
    isNew: boolean,
    protocol: number,
  ) => Promise<boolean>;
  saveConversation: (req: Request, conversation: Record<string, unknown>) => Promise<unknown>;
  rollbackConversation: (req: Request, conversationId: string) => Promise<void>;
  claimMasterConversation: (
    req: Request,
    conversationId: string,
    room: z.infer<typeof masterScope>,
  ) => Promise<string>;
  resolveMasterConversation: (
    req: Request,
    room: z.infer<typeof masterScope>,
  ) => Promise<string | null>;
  getOwnedConversation: (req: Request, conversationId: string) => Promise<unknown | null>;
  reportFailure: (error: unknown) => void;
}

async function saveMasterConversation(
  options: MasterConversationBootstrapOptions,
  req: Request,
  res: Response,
  conversation: {
    endpoint: string;
    model: string;
    agentId?: string;
    spec: string;
  },
  room: MasterRequestScope,
): Promise<void> {
  let capturedId: string | undefined;
  let saved: unknown;
  try {
    const conversationId = randomUUID();
    capturedId = conversationId;
    if (!(await options.captureConversation(req, res, conversationId, true, 2))) {
      try {
        await options.rollbackConversation(req, conversationId);
      } catch (error) {
        options.reportFailure(error);
      }
      return;
    }
    saved = await options.saveConversation(req, {
      conversationId,
      endpoint: conversation.endpoint,
      ...(conversation.agentId ? { agent_id: conversation.agentId } : {}),
      model: conversation.model,
      spec: conversation.spec,
      title: 'New Chat',
    });
    // saveConvo resolves with `{ message }` on persistence errors instead of rejecting.
    // Require its canonical saved record before creating the durable Master pointer.
    if (!isSavedConversation(saved, conversationId))
      throw new Error('MASTER_BOOTSTRAP_SAVE_FAILED');

    let claimedId: string;
    try {
      claimedId = await options.claimMasterConversation(
        req,
        conversationId,
        masterPointerScope(room),
      );
    } catch (error) {
      options.reportFailure(error);
      let resolvedId: string | null;
      try {
        resolvedId = await options.resolveMasterConversation(req, masterPointerScope(room));
      } catch (reconcileError) {
        options.reportFailure(reconcileError);
        res.status(503).json({ error_code: 'MASTER_BOOTSTRAP_RECONCILIATION_REQUIRED' });
        return;
      }
      if (!resolvedId) {
        try {
          await options.rollbackConversation(req, conversationId);
        } catch (rollbackError) {
          options.reportFailure(rollbackError);
          res.status(503).json({ error_code: 'MASTER_BOOTSTRAP_COMPENSATION_FAILED' });
          return;
        }
        res.status(503).json({ error_code: 'MASTER_BOOTSTRAP_UNAVAILABLE' });
        return;
      }
      claimedId = resolvedId;
    }

    if (claimedId === conversationId) {
      res.status(201).json(saved);
      return;
    }

    await options.rollbackConversation(req, conversationId);
    const existing = await options.getOwnedConversation(req, claimedId);
    if (!existing) {
      res.status(503).json({ error_code: 'MASTER_BOOTSTRAP_UNAVAILABLE' });
      return;
    }
    res.status(200).json(existing);
  } catch (error) {
    options.reportFailure(error);
    if (capturedId) {
      try {
        await options.rollbackConversation(req, capturedId);
      } catch (rollbackError) {
        options.reportFailure(rollbackError);
        res.status(503).json({ error_code: 'MASTER_BOOTSTRAP_COMPENSATION_FAILED' });
        return;
      }
    }
    res.status(503).json({ error_code: 'MASTER_BOOTSTRAP_UNAVAILABLE' });
  }
}

/** Resolve the Master model and Agent from server policy; the client supplies only Group scope. */
export function createMasterConversationBootstrapHandler(
  options: MasterConversationBootstrapOptions,
): RequestHandler {
  return async (req, res) => {
    const parsed = input.safeParse(req.body);
    if (!options.isLeafUser(req) || !parsed.success) {
      res.status(400).json({ error_code: 'MASTER_BOOTSTRAP_REQUEST_INVALID' });
      return;
    }

    const modelSpecs = options.getModelSpecs(req);
    const spec = modelSpecs?.list?.[0];
    const endpoint = spec && resolveModelSpecEndpoint(spec);
    const policyError = leafModelSelectionError('leaf', modelSpecs, { endpoint });
    if (policyError || !spec || !endpoint) {
      res.status(503).json({
        error_code: policyError ?? 'LEAF_MODEL_POLICY_REQUIRED',
        write_allowed: false,
      });
      return;
    }

    try {
      let model: string | null = null;
      let agentId: string | undefined;
      if (endpoint === 'agents') {
        const presetAgentId = spec.preset.agent_id;
        if (!presetAgentId) {
          res.status(503).json({ error_code: 'MASTER_AGENT_CONFIGURATION_UNAVAILABLE' });
          return;
        }
        const configuredMasterAgentId = await options.getMasterAgentId(req);
        if (!configuredMasterAgentId) {
          res.status(503).json({ error_code: 'MASTER_AGENT_CONFIGURATION_UNAVAILABLE' });
          return;
        }
        if (configuredMasterAgentId !== presetAgentId) {
          options.reportFailure(new Error('MASTER_AGENT_CONFIGURATION_MISMATCH'));
          res.status(503).json({ error_code: 'MASTER_AGENT_CONFIGURATION_MISMATCH' });
          return;
        }
        agentId = configuredMasterAgentId;
        model = await options.resolveAuthorizedAgentModel(req, agentId);
      } else if (endpoint === 'openAI') {
        const presetModel = spec.preset.model;
        if (!presetModel || spec.preset.agent_id) {
          res.status(503).json({ error_code: 'LEAF_MODEL_POLICY_REQUIRED' });
          return;
        }
        if (await options.canUseOpenAIModel(req, presetModel)) model = presetModel;
      } else {
        res.status(503).json({ error_code: 'LEAF_MODEL_POLICY_REQUIRED' });
        return;
      }

      if (!model) {
        res.status(403).json({
          error_code: endpoint === 'agents' ? 'MASTER_AGENT_DENIED' : 'MASTER_MODEL_DENIED',
        });
        return;
      }

      await saveMasterConversation(
        options,
        req,
        res,
        {
          endpoint,
          ...(agentId ? { agentId } : {}),
          model,
          spec: spec.name,
        },
        parsed.data.leafRoom,
      );
    } catch (error) {
      options.reportFailure(error);
      res.status(503).json({ error_code: 'MASTER_BOOTSTRAP_UNAVAILABLE' });
    }
  };
}
