import { logger } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';
import {
  createLeafNativeNamespaceAuthority,
  NativeNamespaceAuthorityError,
} from '../leaf/login/namespace';
import { bindNativeDataScope, tenantContextMiddleware, nativePrincipalGuard } from './tenant';

/** Keeps the identity context while binding a separately verified native-content namespace. */
export function createNativeNamespaceTenantMiddleware(
  options: Parameters<typeof createLeafNativeNamespaceAuthority>[0],
): RequestHandler {
  const authority = createLeafNativeNamespaceAuthority(options);
  return (request, res, next) => {
    // requireJwtAuth has already loaded the native user; Express's base User has no application fields.
    const req = request as ServerRequest;
    const user = req.user;
    if (!user) return tenantContextMiddleware(req, res, next);
    const nativeUserId = user.id ?? user._id?.toString();
    if (!nativeUserId) {
      res.status(401).json({ error: 'NATIVE_NAMESPACE_PRINCIPAL_REQUIRED' });
      return;
    }
    const principalUnchanged = nativePrincipalGuard(req);
    void (async () => {
      const scope = await authority.resolve({
        nativeUserId,
        provider: user.provider,
        idOnTheSource: user.idOnTheSource,
        createdAt: user.createdAt,
        ...(Object.prototype.hasOwnProperty.call(user, 'tenantId')
          ? { tenantId: user.tenantId }
          : {}),
      });
      if (!principalUnchanged())
        throw new NativeNamespaceAuthorityError('NATIVE_NAMESPACE_AUTHORITY_INVALID');
      if (scope) bindNativeDataScope(req, scope);
      tenantContextMiddleware(req, res, next);
    })().catch((error: unknown) => {
      const invalid =
        error instanceof NativeNamespaceAuthorityError &&
        error.code === 'NATIVE_NAMESPACE_AUTHORITY_INVALID';
      const code = invalid
        ? 'NATIVE_NAMESPACE_AUTHORITY_INVALID'
        : 'NATIVE_NAMESPACE_AUTHORITY_UNAVAILABLE';
      logger.warn('[native-namespace] Could not establish authenticated content scope', { code });
      if (res.headersSent) {
        next(error);
        return;
      }
      res.status(invalid ? 403 : 503).json({ error: code });
    });
  };
}
