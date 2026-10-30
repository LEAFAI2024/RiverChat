import { logger } from '@librechat/data-schemas';
import type { Response } from 'express';
import { FoundationError } from '../leaf/foundation/types';
import { getSafeErrorMetadata } from '../utils/errors';

/** Translate verified-session failures without exposing underlying provider or database errors. */
export function sendRoleReadError(res: Response, error: unknown): void {
  if (error instanceof FoundationError) {
    if (error.code === 'LEAF_ROLE_SCOPE_SESSION_INVALID') {
      res.status(401).json({ success: false, error_code: 'SESSION_INVALID', write_allowed: false });
      return;
    }
    if (
      error.code === 'LEAF_ROLE_SCOPE_IDENTITY_CHANGED' ||
      error.code === 'LEAF_ROLE_SCOPE_IDENTITY_INVALID'
    ) {
      res
        .status(403)
        .json({ success: false, error_code: 'LEAF_AUTHORIZATION_FAILED', write_allowed: false });
      return;
    }
  }
  logger.error('[GET /roles/:roleName] role lookup failed', getSafeErrorMetadata(error));
  res.status(500).send({ message: 'Failed to retrieve role' });
}
