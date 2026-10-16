import type { AuthContext } from '../foundation/types';
import type { ExactWorkOrderCapture } from './store';

/**
 * Internal adapter boundary, not a LEAF MCP/API contract.
 * Implementations must read exactly the requested Group and Work Order and return
 * source identity separately from the opaque payload. Global list/filter adapters
 * are not compatible with this interface.
 */
export interface LeafWorkOrderReadPort {
  listIds(
    groupId: string,
    cursor: string | null,
  ): Promise<{
    ids: number[];
    nextCursor: string | null;
    hasMore: boolean;
    total: number;
    snapshotAt: string;
  }>;
  readExact(
    context: AuthContext,
    groupId: string,
    workOrderId: number,
  ): Promise<ExactWorkOrderCapture>;
}
