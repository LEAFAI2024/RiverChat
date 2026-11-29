import { logger } from '@librechat/data-schemas';
import {
  STATEFUL_CODE_ENVIRONMENTS,
  resolveAllowedStatefulCodeEnvironments,
} from 'librechat-data-provider';
import type { StatefulCodeEnvironment } from 'librechat-data-provider';
import type { IUser } from '@librechat/data-schemas';
import type { Response } from 'express';
import type { ServerRequest } from '~/types';

interface UserPreferencesBody {
  statefulCodeEnvironment?: string;
  matterObservationMinimumScore?: number;
  matterDefaultAgentId?: string;
}

function isStatefulCodeEnvironment(value: string): value is StatefulCodeEnvironment {
  return STATEFUL_CODE_ENVIRONMENTS.some((environment) => environment === value);
}

type UserPreferencesRequest = Omit<ServerRequest, 'body' | 'user'> & {
  body: UserPreferencesBody;
  user?: IUser;
};

export interface UserPreferencesHandlerDeps {
  updateStatefulCodeEnvironment: (
    userId: string,
    environment: StatefulCodeEnvironment,
  ) => Promise<IUser | null>;
  updateMatterPreferences?: (
    userId: string,
    preferences: { matterObservationMinimumScore?: number; matterDefaultAgentId?: string },
  ) => Promise<IUser | null>;
}

export function createUserPreferencesHandler(
  deps: UserPreferencesHandlerDeps,
): (req: UserPreferencesRequest, res: Response) => Promise<Response> {
  return async (req: UserPreferencesRequest, res: Response): Promise<Response> => {
    const userId = req.user?.id;
    if (!userId) {
      return res.status(401).json({ message: 'Unauthorized' });
    }

    const body = req.body ?? {};
    const entries = Object.entries(body).filter(([, value]) => value !== undefined);
    const preferenceKey = entries[0]?.[0];
    if (
      entries.length !== 1 ||
      ![
        'statefulCodeEnvironment',
        'matterObservationMinimumScore',
        'matterDefaultAgentId',
      ].includes(preferenceKey ?? '')
    ) {
      return res.status(400).json({ message: 'Exactly one supported preference is required' });
    }

    const preferences: Record<string, string | number> = {};
    if (body.statefulCodeEnvironment !== undefined) {
      const environment = body.statefulCodeEnvironment;
      if (typeof environment !== 'string' || !isStatefulCodeEnvironment(environment)) {
        return res.status(400).json({
          message: `statefulCodeEnvironment must be one of: ${STATEFUL_CODE_ENVIRONMENTS.join(', ')}`,
        });
      }

      const allowedEnvironments = resolveAllowedStatefulCodeEnvironments(
        req.config?.endpoints?.agents?.statefulCodeSessions?.allowedEnvironments,
      );
      if (!allowedEnvironments.includes(environment)) {
        return res.status(403).json({
          message: `statefulCodeEnvironment is not allowed by this deployment: ${environment}`,
        });
      }
      preferences.statefulCodeEnvironment = environment;
    } else if (body.matterObservationMinimumScore !== undefined) {
      const score = body.matterObservationMinimumScore;
      if (!Number.isInteger(score) || score < 1 || score > 5) {
        return res.status(400).json({
          message: 'matterObservationMinimumScore must be an integer from 1 to 5',
        });
      }
      preferences.matterObservationMinimumScore = score;
    } else {
      const agentId = body.matterDefaultAgentId;
      if (typeof agentId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(agentId)) {
        return res.status(400).json({ message: 'matterDefaultAgentId is invalid' });
      }
      preferences.matterDefaultAgentId = agentId;
    }

    try {
      if (!('statefulCodeEnvironment' in preferences) && !deps.updateMatterPreferences)
        return res.status(503).json({ message: 'Matter preferences are unavailable' });
      const updatedUser =
        'statefulCodeEnvironment' in preferences
          ? await deps.updateStatefulCodeEnvironment(
              userId,
              preferences.statefulCodeEnvironment as StatefulCodeEnvironment,
            )
          : await deps.updateMatterPreferences!(userId, {
              ...(body.matterObservationMinimumScore === undefined
                ? {}
                : { matterObservationMinimumScore: body.matterObservationMinimumScore }),
              ...(body.matterDefaultAgentId === undefined
                ? {}
                : { matterDefaultAgentId: body.matterDefaultAgentId }),
            });
      if (!updatedUser) {
        return res.status(404).json({ message: 'User not found' });
      }

      return res.status(200).json({
        updated: true,
        preferences,
      });
    } catch (error) {
      logger.error('[UserPreferences] Error updating preferences:', error);
      return res.status(500).json({ message: 'Failed to update user preferences' });
    }
  };
}
