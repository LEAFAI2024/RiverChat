import { Router } from 'express';
import type { RequestHandler } from 'express';
import type { CapabilityCatalogHttpOptions } from './catalogHttp';
import { createCapabilityCatalogHttpHandlers } from './catalogHttp';

/** The caller supplies the real JWT middleware and source authority; no source is auto-registered. */
export function createCapabilityCatalogRouter(
  options: CapabilityCatalogHttpOptions & {
    requireJwtAuth: RequestHandler;
  },
): ReturnType<typeof Router> {
  if (
    !options ||
    typeof options.requireJwtAuth !== 'function' ||
    typeof options.withRequestContext !== 'function' ||
    typeof options.currentScope !== 'function' ||
    typeof options.selectAvailable !== 'function' ||
    typeof options.authorizeSource !== 'function' ||
    typeof options.reportUnavailable !== 'function' ||
    typeof options.store?.initializeIndexes !== 'function' ||
    typeof options.store?.read !== 'function' ||
    typeof options.store?.readMany !== 'function' ||
    typeof options.store?.list !== 'function' ||
    typeof options.store?.publish !== 'function' ||
    typeof options.store?.publishModule !== 'function' ||
    typeof options.store?.readModule !== 'function' ||
    typeof options.store?.listModules !== 'function'
  )
    throw new Error('CAPABILITY_CATALOG_AUTHORITY_UNAVAILABLE');
  const handlers = createCapabilityCatalogHttpHandlers(options);
  const router = Router();
  router.get('/', options.requireJwtAuth, handlers.list);
  router.get('/entry', options.requireJwtAuth, handlers.read);
  router.get('/modules', options.requireJwtAuth, handlers.listModules);
  router.get('/modules/entry', options.requireJwtAuth, handlers.readModule);
  router.post('/modules', options.requireJwtAuth, handlers.publishModule);
  router.post('/lookup', options.requireJwtAuth, handlers.lookup);
  router.post('/', options.requireJwtAuth, handlers.publish);
  return router;
}
