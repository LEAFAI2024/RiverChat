import type { ActionLogPage } from './actionGovernance';
import { actionLogPageSchema } from './actionGovernance';
import * as endpoints from './api-endpoints';
import request from './request';

/** Reads only the owner selected by the authenticated server session. */
export async function getActionLog(cursor?: string, signal?: AbortSignal): Promise<ActionLogPage> {
  const query = cursor === undefined ? '' : `?cursor=${encodeURIComponent(cursor)}`;
  const response = await request.get<unknown>(`${endpoints.actionLog()}${query}`, { signal });
  const parsed = actionLogPageSchema.safeParse(response);
  if (!parsed.success) throw new Error('ACTION_LOG_RESPONSE_INVALID');
  return parsed.data;
}
