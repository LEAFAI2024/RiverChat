import { z } from 'zod';
import { randomUUID } from 'node:crypto';
import { Permissions, PermissionTypes } from 'librechat-data-provider';
import type {
  BrowserPasswordCredentialScope,
  BrowserPasswordVaultMethods,
  IRole,
} from '@librechat/data-schemas';
import type { Response } from 'express';
import type { BrowserRole, BrowserRoleReader } from './role';
import type { BrowserProjectScope } from './projectAccess';
import type { ServerRequest } from '~/types';
import { createBrowserPasswordVaultCryptography } from './passwordVaultCrypto';
import { BROWSER_PROJECT_DISABLED } from './projectAccess';
import { readBrowserRole } from './role';

const conversationIdSchema = z.string().trim().min(1).max(256);
const inputSchema = z
  .object({
    site: z.string().trim().min(1).max(2048),
    username: z.string().trim().min(1).max(256),
    password: z.string().min(1).max(2048).optional(),
    conversationId: conversationIdSchema.optional(),
  })
  .strict();
const createSchema = inputSchema.extend({ password: z.string().min(1).max(2048) });
const idSchema = z.string().uuid();

type VaultScope = BrowserPasswordCredentialScope;

export interface BrowserPasswordVaultHandlerDependencies extends BrowserRoleReader {
  getRoleByName: (roleName: string) => Promise<IRole | null>;
  authorizeProject?: (
    req: ServerRequest,
    res: Response,
    conversationId: string,
  ) => Promise<BrowserProjectScope | null>;
  methods: BrowserPasswordVaultMethods;
  getEncryptionKey: () => string;
  withTenant: <T>(scope: VaultScope, operation: () => Promise<T>) => Promise<T>;
}

type AuthorizedRequest = {
  scope: VaultScope;
};

type BrowserPasswordVaultHandlers = {
  list: (req: ServerRequest, res: Response) => Promise<void>;
  create: (req: ServerRequest, res: Response) => Promise<void>;
  update: (req: ServerRequest, res: Response) => Promise<void>;
  remove: (req: ServerRequest, res: Response) => Promise<void>;
};

function normalizeSite(input: string): { origin: string; hostname: string } | null {
  const text = input.trim();
  if (!text || /\s/.test(text)) return null;
  const hasScheme = /^[a-z][a-z\d+.-]*:\/\//i.test(text);
  let url: URL;
  try {
    url = new URL(hasScheme ? text : `https://${text}`);
  } catch {
    return null;
  }
  if (
    url.protocol !== 'https:' ||
    !url.hostname ||
    url.username ||
    url.password
  ) {
    return null;
  }
  return { origin: url.origin, hostname: url.host };
}

function isDuplicateKeyError(error: unknown): boolean {
  return (
    error != null &&
    typeof error === 'object' &&
    'code' in error &&
    Reflect.get(error, 'code') === 11000
  );
}

function parseCredentialId(params: unknown) {
  const credentialId =
    params != null && typeof params === 'object'
      ? Reflect.get(params, 'credentialId')
      : undefined;
  return idSchema.safeParse(credentialId);
}

export function createBrowserPasswordVaultHandlers(
  dependencies: BrowserPasswordVaultHandlerDependencies,
): BrowserPasswordVaultHandlers {
  async function authorize(
    req: ServerRequest,
    res: Response,
  ): Promise<AuthorizedRequest | null> {
    const userId = req.user?.id;
    const tenantId = req.user?.tenantId;
    const isLeafUser = req.user?.provider === 'leaf';
    const localBrowser = req.config?.config.capabilityHub?.localPoc;
    const browserComposition = req.app?.locals?.capabilityHubMCPComposition;
    if (
      !userId ||
      (!tenantId && !isLeafUser) ||
      localBrowser?.enabled !== true ||
      !browserComposition
    ) {
      res.status(401).json({ code: 'BROWSER_PASSWORD_UNAVAILABLE' });
      return null;
    }
    let role: BrowserRole | null;
    try {
      role = await readBrowserRole(dependencies, req);
    } catch {
      res.status(503).json({ code: 'BROWSER_PASSWORD_UNAVAILABLE' });
      return null;
    }
    if (role?.permissions?.[PermissionTypes.BROWSER]?.[Permissions.USE] !== true) {
      res.status(403).json({ code: 'BROWSER_PASSWORD_FORBIDDEN' });
      return null;
    }
    if (!isLeafUser) {
      if (!tenantId) {
        res.status(401).json({ code: 'BROWSER_PASSWORD_UNAVAILABLE' });
        return null;
      }
      return { scope: { tenantId, userId } };
    }

    const conversationId = conversationIdSchema.safeParse(
      req.method === 'GET' || req.method === 'DELETE'
        ? req.query?.conversationId
        : req.body?.conversationId,
    );
    if (!conversationId.success || !dependencies.authorizeProject) {
      res.status(403).json({ code: 'BROWSER_PASSWORD_FORBIDDEN' });
      return null;
    }

    let projectScope: Awaited<ReturnType<NonNullable<typeof dependencies.authorizeProject>>>;
    try {
      projectScope = await dependencies.authorizeProject(req, res, conversationId.data);
    } catch {
      if (!res.headersSent) {
        res.status(503).json({ code: 'BROWSER_PASSWORD_UNAVAILABLE' });
      }
      return null;
    }
    if (res.headersSent) return null;
    if (
      !projectScope ||
      !projectScope.tenantId ||
      !projectScope.authorizeBrowserProject ||
      (tenantId !== undefined && projectScope.tenantId !== tenantId)
    ) {
      res.status(403).json({ code: 'BROWSER_PASSWORD_FORBIDDEN' });
      return null;
    }
    if (projectScope.browserEnabled === false) {
      res.status(403).json({ code: BROWSER_PROJECT_DISABLED });
      return null;
    }

    let projectAllowed: boolean;
    try {
      projectAllowed = await projectScope.authorizeBrowserProject('browser_password_vault');
    } catch {
      if (!res.headersSent) {
        res.status(503).json({ code: 'BROWSER_PASSWORD_UNAVAILABLE' });
      }
      return null;
    }
    if (res.headersSent) return null;
    if (!projectAllowed) {
      res.status(403).json({ code: 'BROWSER_PASSWORD_FORBIDDEN' });
      return null;
    }
    return { scope: { tenantId: projectScope.tenantId, userId } };
  }

  async function list(req: ServerRequest, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const authorized = await authorize(req, res);
    if (!authorized) return;
    try {
      const entries = await dependencies.withTenant(authorized.scope, async () =>
        dependencies.methods.listBrowserPasswordCredentials(authorized.scope),
      );
      res.status(200).json({ entries });
    } catch {
      res.status(503).json({ code: 'BROWSER_PASSWORD_UNAVAILABLE' });
    }
  }

  async function create(req: ServerRequest, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const authorized = await authorize(req, res);
    if (!authorized) return;
    const parsed = createSchema.safeParse(req.body);
    const site = parsed.success ? normalizeSite(parsed.data.site) : null;
    if (!parsed.success || !site) {
      res.status(400).json({ code: 'BROWSER_PASSWORD_INPUT_INVALID' });
      return;
    }

    const id = randomUUID();
    try {
      const cryptography = createBrowserPasswordVaultCryptography(
        dependencies.getEncryptionKey(),
      );
      const encryptedPassword = cryptography.encrypt(parsed.data.password, {
        tenantId: authorized.scope.tenantId,
        userId: authorized.scope.userId,
        credentialId: id,
        origin: site.origin,
      });
      const entry = await dependencies.withTenant(authorized.scope, async () =>
        dependencies.methods.createBrowserPasswordCredential({
          ...authorized.scope,
          id,
          ...site,
          username: parsed.data.username,
          encryptedPassword,
        }),
      );
      res.status(201).json({ entry });
    } catch (error) {
      res
        .status(isDuplicateKeyError(error) ? 409 : 503)
        .json({
          code: isDuplicateKeyError(error)
            ? 'BROWSER_PASSWORD_DUPLICATE'
            : 'BROWSER_PASSWORD_UNAVAILABLE',
        });
    }
  }

  async function update(req: ServerRequest, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const authorized = await authorize(req, res);
    if (!authorized) return;
    const id = parseCredentialId(req.params);
    const parsed = inputSchema.safeParse(req.body);
    const site = parsed.success ? normalizeSite(parsed.data.site) : null;
    if (!id.success || !parsed.success || !site) {
      res.status(400).json({ code: 'BROWSER_PASSWORD_INPUT_INVALID' });
      return;
    }

    try {
      const encryptedPassword =
        parsed.data.password === undefined
          ? undefined
          : createBrowserPasswordVaultCryptography(dependencies.getEncryptionKey()).encrypt(
              parsed.data.password,
              {
                tenantId: authorized.scope.tenantId,
                userId: authorized.scope.userId,
                credentialId: id.data,
                origin: site.origin,
              },
            );
      const entry = await dependencies.withTenant(authorized.scope, async () =>
        dependencies.methods.updateBrowserPasswordCredential({
          ...authorized.scope,
          id: id.data,
          ...site,
          username: parsed.data.username,
          ...(encryptedPassword === undefined ? {} : { encryptedPassword }),
        }),
      );
      if (entry.status === 'not_found') {
        res.status(404).json({ code: 'BROWSER_PASSWORD_NOT_FOUND' });
        return;
      }
      if (entry.status === 'password_required') {
        res.status(409).json({ code: 'BROWSER_PASSWORD_REQUIRED_FOR_SITE_CHANGE' });
        return;
      }
      res.status(200).json({ entry: entry.entry });
    } catch (error) {
      res
        .status(isDuplicateKeyError(error) ? 409 : 503)
        .json({
          code: isDuplicateKeyError(error)
            ? 'BROWSER_PASSWORD_DUPLICATE'
            : 'BROWSER_PASSWORD_UNAVAILABLE',
        });
    }
  }

  async function remove(req: ServerRequest, res: Response): Promise<void> {
    res.set('Cache-Control', 'no-store');
    const authorized = await authorize(req, res);
    if (!authorized) return;
    const id = parseCredentialId(req.params);
    if (!id.success) {
      res.status(400).json({ code: 'BROWSER_PASSWORD_INPUT_INVALID' });
      return;
    }
    try {
      const deleted = await dependencies.withTenant(authorized.scope, async () =>
        dependencies.methods.deleteBrowserPasswordCredential({
          ...authorized.scope,
          id: id.data,
        }),
      );
      res.status(deleted ? 204 : 404).end();
    } catch {
      res.status(503).json({ code: 'BROWSER_PASSWORD_UNAVAILABLE' });
    }
  }

  return { list, create, update, remove };
}
