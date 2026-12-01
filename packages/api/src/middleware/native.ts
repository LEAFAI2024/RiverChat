import { logger } from '@librechat/data-schemas';
import type { RequestHandler } from 'express';
import type { ServerRequest } from '~/types/http';
import type { LeafNativeNamespaceAuthority } from '../leaf/login/namespace';
import { FoundationError } from '../leaf/foundation/types';
import {
  createLeafNativeNamespaceAuthority,
  NativeNamespaceAuthorityError,
} from '../leaf/login/namespace';
import { bindNativeDataScope, tenantContextMiddleware, nativePrincipalGuard } from './tenant';

/** Keeps the identity context while binding a separately verified native-content namespace. */
export function createNativeNamespaceTenantMiddleware(
  options: Parameters<typeof createLeafNativeNamespaceAuthority>[0] & {
    resolveRegisteredNamespace?: LeafNativeNamespaceAuthority['resolve'];
    resolveOtherProvidersWithAuthority?: boolean;
  },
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
    if (
      options.resolveRegisteredNamespace &&
      user.provider !== 'leaf' &&
      !options.resolveOtherProvidersWithAuthority
    )
      return tenantContextMiddleware(req, res, next);
    const principalUnchanged = nativePrincipalGuard(req);
    void (async () => {
      const resolve =
        user.provider === 'leaf' && options.resolveRegisteredNamespace
          ? options.resolveRegisteredNamespace
          : authority.resolve;
      const scope = await resolve({
        nativeUserId,
        provider: user.provider,
        idOnTheSource: user.idOnTheSource,
        createdAt: user.createdAt,
        ...(Object.prototype.hasOwnProperty.call(user, 'tenantId')
          ? { tenantId: user.tenantId }
          : {}),
      });
      if (user.provider === 'leaf' && options.resolveRegisteredNamespace && !scope)
        throw new NativeNamespaceAuthorityError('NATIVE_NAMESPACE_AUTHORITY_INVALID');
      if (!principalUnchanged())
        throw new NativeNamespaceAuthorityError('NATIVE_NAMESPACE_AUTHORITY_INVALID');
      if (scope) bindNativeDataScope(req, scope);
      tenantContextMiddleware(req, res, next);
    })().catch((error: unknown) => {
      const invalid =
        (error instanceof NativeNamespaceAuthorityError &&
          error.code === 'NATIVE_NAMESPACE_AUTHORITY_INVALID') ||
        (error instanceof FoundationError &&
          [
            'NATIVE_SCOPE_INVALID_PRINCIPAL',
            'NATIVE_SCOPE_IDENTITY_MISMATCH',
            'NATIVE_SCOPE_UNREGISTERED',
            'NATIVE_SCOPE_CONFLICT',
          ].includes(error.code));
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
