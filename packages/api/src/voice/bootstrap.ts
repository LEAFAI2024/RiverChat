import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { Request, RequestHandler, Response } from 'express';
import type { TSpecsConfig } from 'librechat-data-provider';
import { leafModelSelectionError } from '../leaf/login/models';

const scope = z
  .object({ type: z.literal('single'), groupIds: z.tuple([z.string().regex(/^[1-9]\d*$/)]) })
  .strict();
const masterScope = z.discriminatedUnion('type', [
  scope,
  z
    .object({
      type: z.literal('all-group'),
      groupIds: z
        .array(z.string().regex(/^[1-9]\d*$/))
        .min(1)
        .refine((ids) => new Set(ids).size === ids.length),
    })
    .strict(),
]);
const model = z.string().trim().min(1);
const input = z.discriminatedUnion('endpoint', [
  z.object({ endpoint: z.literal('openAI'), model, leafRoom: scope }).strict(),
  z
    .object({
      endpoint: z.literal('agents'),
      agent_id: z.string().trim().min(1),
      model,
      leafRoom: scope,
    })
    .strict(),
]);

const masterInput = z
  .object({ endpoint: z.literal('openAI'), model, leafRoom: masterScope })
  .strict();

export interface VoiceBootstrapOptions {
  master?: boolean;
  isLeafUser: (req: Request) => boolean;
  getModelSpecs: (req: Request) => TSpecsConfig | undefined;
  resolveAuthorizedAgentModel: (req: Request, agentId: string) => Promise<string | null>;
  canUseOpenAIModel: (req: Request, model: string) => Promise<boolean>;
  captureConversation: (
    req: Request,
    res: Response,
    id: string,
    isNew: boolean,
    protocol: number,
  ) => Promise<boolean>;
  saveConversation: (req: Request, convo: Record<string, unknown>) => Promise<unknown>;
  rollbackConversation: (req: Request, conversationId: string) => Promise<void>;
  reportFailure: (error: unknown) => void;
}

/** The native conversation and immutable LEAF Group binding must both exist before voice admission. */
export function createVoiceBootstrapHandler(options: VoiceBootstrapOptions): RequestHandler {
  return async (req, res) => {
    const parsed = (options.master ? masterInput : input).safeParse(req.body);
    if (!options.isLeafUser(req) || !parsed.success) {
      res.status(400).json({ error_code: 'VOICE_BOOTSTRAP_REQUEST_INVALID' });
      return;
    }
    const body = parsed.data;
    const modelSpecs = options.getModelSpecs(req);
    const spec = modelSpecs?.list?.[0];
    const selectionError = leafModelSelectionError('leaf', modelSpecs, {
      spec: spec?.name,
      endpoint: body.endpoint,
      model: body.model,
      ...(body.endpoint === 'agents' ? { agent_id: body.agent_id } : {}),
    });
    if (selectionError || !spec || (options.master && spec.preset.model !== body.model)) {
      res.status(403).json({
        success: false,
        error_code:
          selectionError ?? (spec ? 'LEAF_MODEL_SELECTION_DENIED' : 'LEAF_MODEL_POLICY_REQUIRED'),
        write_allowed: false,
      });
      return;
    }
    let capturedId: string | undefined;
    try {
      let authorizedModel: string | null = null;
      if (body.endpoint === 'agents')
        authorizedModel = await options.resolveAuthorizedAgentModel(req, body.agent_id);
      else if (await options.canUseOpenAIModel(req, body.model)) authorizedModel = body.model;
      if (!authorizedModel || body.model !== authorizedModel) {
        res.status(403).json({
          error_code: body.endpoint === 'agents' ? 'VOICE_AGENT_DENIED' : 'VOICE_MODEL_DENIED',
        });
        return;
      }
      const conversationId = randomUUID();
      if (!(await options.captureConversation(req, res, conversationId, true, 2))) return;
      capturedId = conversationId;
      const saved = await options.saveConversation(req, {
        conversationId,
        endpoint: body.endpoint,
        ...(body.endpoint === 'agents' ? { agent_id: body.agent_id } : {}),
        model: authorizedModel,
        spec: spec.name,
        title: 'New Chat',
      });
      if (!saved) throw new Error('VOICE_BOOTSTRAP_SAVE_FAILED');
      res.status(201).json(saved);
    } catch (error) {
      options.reportFailure(error);
      if (capturedId) {
        try {
          await options.rollbackConversation(req, capturedId);
        } catch (rollbackError) {
          options.reportFailure(rollbackError);
          res.status(503).json({ error_code: 'VOICE_BOOTSTRAP_COMPENSATION_FAILED' });
          return;
        }
      }
      res.status(503).json({ error_code: 'VOICE_BOOTSTRAP_UNAVAILABLE' });
    }
  };
}
