import { FoundationError } from '../foundation/types';
import type { ExactTaskCapture } from './store';

/**
 * The checked-in PMS catalog does not expose Group-scoped Task discovery or a complete,
 * paginated Task/Subtask detail contract. Keep local captures readable, but fail closed on
 * remote Task synchronization until that source contract is available in this repository.
 */
export const taskSourceContractUnavailableCode = 'WORK_TASK_SOURCE_CONTRACT_UNAVAILABLE';

export interface WorkTaskIdPage {
  ids: number[];
  nextCursor: string | null;
  hasMore: boolean;
  total: number;
  snapshotAt: string;
}

export class LeafWorkClient {
  constructor(
    /** Retained for runtime wiring; no remote Task request is safe under the current contract. */
    _endpoint: string,
    _fetchImpl?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>,
  ) {}

  async listTaskIds(groupId: string, cursor: string | null): Promise<WorkTaskIdPage> {
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      !Number.isSafeInteger(Number(groupId)) ||
      (cursor !== null && cursor.length === 0)
    )
      throw new FoundationError('INVALID_WORK_ID');
    throw new FoundationError(taskSourceContractUnavailableCode);
  }

  async getTask(groupId: string, taskId: number): Promise<ExactTaskCapture> {
    if (
      !/^[1-9]\d*$/.test(groupId) ||
      !Number.isSafeInteger(Number(groupId)) ||
      !Number.isSafeInteger(taskId) ||
      taskId < 1
    )
      throw new FoundationError('INVALID_WORK_ID');
    throw new FoundationError(taskSourceContractUnavailableCode);
  }
}
