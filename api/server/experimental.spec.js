const express = require('express');
const fs = require('fs');
const path = require('path');
const request = require('supertest');

describe('Experimental server configuration', () => {
  const source = fs.readFileSync(path.join(__dirname, 'experimental.js'), 'utf8');

  const loadDeclaration = (name) => {
    const start = source.indexOf(`const ${name} =`);
    const end = source.indexOf('\n};', start);
    expect(start).toBeGreaterThan(-1);
    expect(end).toBeGreaterThan(start);
    return new Function(`${source.slice(start, end + 3)}; return ${name};`)();
  };

  it('backs off and stops after the configured consecutive startup failure limit', () => {
    const createStartupRestartPolicy = loadDeclaration('createStartupRestartPolicy');
    const policy = createStartupRestartPolicy({ limit: 5, baseDelayMs: 1000, maxDelayMs: 8000 });

    expect(policy.onExit(false)).toEqual({
      shouldRestart: true,
      delayMs: 1000,
      consecutiveStartupFailures: 1,
    });
    expect(policy.onExit(false)).toEqual({
      shouldRestart: true,
      delayMs: 2000,
      consecutiveStartupFailures: 2,
    });
    expect(policy.onExit(false)).toEqual({
      shouldRestart: true,
      delayMs: 4000,
      consecutiveStartupFailures: 3,
    });
    expect(policy.onExit(false)).toEqual({
      shouldRestart: true,
      delayMs: 8000,
      consecutiveStartupFailures: 4,
    });
    expect(policy.onExit(false)).toEqual({
      shouldRestart: false,
      delayMs: null,
      consecutiveStartupFailures: 5,
    });
  });

  it('uses the computed backoff for startup failures and cancels pending retries on shutdown', () => {
    expect(source).toMatch(
      /const restartTimer = setTimeout\(\(\) => \{[\s\S]*?if \(!shuttingDown\) \{\s*cluster\.fork\(\);\s*\}[\s\S]*?\}, retry\.delayMs\);/,
    );
    expect(source).toContain('clearTimeout(restartTimer);');
    expect(source).toContain('pendingRestartTimers.clear();');
  });

  it('resets startup retry history only after readiness and immediately replaces a ready worker', () => {
    const createStartupRestartPolicy = loadDeclaration('createStartupRestartPolicy');
    const policy = createStartupRestartPolicy({ limit: 3, baseDelayMs: 100, maxDelayMs: 400 });

    expect(policy.onExit(false).consecutiveStartupFailures).toBe(1);
    expect(policy.onExit(true)).toEqual({
      shouldRestart: true,
      delayMs: 0,
      consecutiveStartupFailures: 1,
    });
    expect(policy.onExit(false).consecutiveStartupFailures).toBe(2);
    policy.markReady();
    expect(policy.onExit(false)).toEqual({
      shouldRestart: true,
      delayMs: 100,
      consecutiveStartupFailures: 1,
    });
  });

  it('serves 503 before initialization and 200 after the readiness transition', () => {
    const createReadinessHandler = loadDeclaration('createReadinessHandler');
    let ready = false;
    const handler = createReadinessHandler(() => ready);
    const res = {
      headers: {},
      set(name, value) {
        this.headers[name] = value;
        return this;
      },
      status(code) {
        this.statusCode = code;
        return this;
      },
      send(body) {
        this.body = body;
        return this;
      },
    };

    handler({}, res);
    expect(res.statusCode).toBe(503);
    expect(res.body).toBe('NOT_READY');
    expect(res.headers['Retry-After']).toBe('1');

    ready = true;
    handler({}, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toBe('READY');
  });

  it('allows only abort and steer-cancel controls before readiness', async () => {
    const createChatReadinessGate = loadDeclaration('createChatReadinessGate');
    let ready = false;
    const app = express();
    app.use(
      '/api/agents/chat',
      createChatReadinessGate(() => ready),
    );
    app.post('/api/agents/chat', (_req, res) => res.sendStatus(204));
    app.post('/api/agents/chat/abort', (_req, res) => res.sendStatus(204));
    app.post('/api/agents/chat/steer', (_req, res) => res.sendStatus(204));
    app.post('/api/agents/chat/steer/cancel', (_req, res) => res.sendStatus(204));

    const abortResponse = await request(app).post('/api/agents/chat/abort');
    expect(abortResponse.status).toBe(204);
    const steerCancelResponse = await request(app).post('/api/agents/chat/steer/cancel');
    expect(steerCancelResponse.status).toBe(204);

    for (const requestPath of [
      '/api/agents/chat',
      '/api/agents/chat/resume',
      '/api/agents/chat/steer',
      '/api/agents/chat/steer/deliver',
      '/api/agents/chat/steer/arm',
      '/api/agents/chat/steer/cancel/extra',
    ]) {
      const response = await request(app).post(requestPath);
      expect(response.status).toBe(503);
      expect(response.headers['retry-after']).toBe('1');
      expect(response.body).toEqual({
        code: 'SERVER_NOT_READY',
        error: 'Server is still starting. Please retry shortly.',
      });
    }

    ready = true;
    const readyResponse = await request(app).post('/api/agents/chat');
    expect(readyResponse.status).toBe(204);
  });

  it('keeps liveness at /health and mounts readiness at /readyz', () => {
    expect(source).toContain("app.get('/health', (_req, res) => res.status(200).send('OK'));");
    expect(source).toMatch(
      /app\.get\(\s*'\/readyz',\s*createReadinessHandler\(\(\) => serverReady\),\s*\);/,
    );
    expect(source).toMatch(
      /serverReady = true;[\s\S]*?process\.send\(\{ type: 'cluster-server-ready' \}\)/,
    );
  });

  it('configures HTTP timeouts for each cluster worker server', () => {
    const listenIndex = source.indexOf('const server = app.listen');
    const timeoutConfigIndex = source.indexOf('configureServerTimeouts(server);');

    expect(listenIndex).toBeGreaterThan(-1);
    expect(timeoutConfigIndex).toBeGreaterThan(-1);
    expect(listenIndex).toBeLessThan(timeoutConfigIndex);
  });

  it('does not start or reassign the retention sweep after cluster shutdown begins', () => {
    const assignIndex = source.indexOf('const assignRetentionSweepWorker = () => {');
    const connectedWorkersIndex = source.indexOf('const connectedWorkers', assignIndex);

    expect(assignIndex).toBeGreaterThan(-1);
    expect(connectedWorkersIndex).toBeGreaterThan(assignIndex);
    expect(source.slice(assignIndex, connectedWorkersIndex)).toMatch(
      /if \(shuttingDown\) \{\s*return;\s*\}/,
    );
  });

  it('lets each worker drain registered services before cluster shutdown', () => {
    const listenIndex = source.indexOf('const server = app.listen');
    const gracefulShutdownIndex = source.indexOf('setupGracefulShutdown(server);');

    expect(gracefulShutdownIndex).toBeGreaterThan(-1);
    expect(listenIndex).toBeLessThan(gracefulShutdownIndex);
    expect(source).toContain('if (shuttingDown) {');
    expect(source).toMatch(/if \(shuttingDown\) \{[\s\S]*?return;[\s\S]*?Starting a new worker/);
  });

  it("drains background tasks within the primary's cluster shutdown deadline", () => {
    expect(source).toMatch(
      /registerBackgroundTaskShutdown\(\{[\s\S]*?getBudgetMs: clusterShutdownBudgetMs,[\s\S]*?\}\);/,
    );
    expect(source).toMatch(
      /const clusterShutdownBudgetMs = \(\) =>\s*getClusterShutdownBudgetMs\(\{\s*deadlineAt: clusterShutdownDeadlineAt,\s*forceExitMs: CLUSTER_FORCE_EXIT_MS,\s*\}\);/,
    );
    expect(source).toMatch(
      /const destroyGenerationJobManager = \(\) => \{\s*const budgetMs = clusterShutdownBudgetMs\(\);/,
    );
  });

  it('starts approval expiry after installing the scheduled-run callback', () => {
    const handlerIndex = source.indexOf(
      'GenerationJobManager.setApprovalExpiredHandler(recordExpiredScheduleApproval);',
    );
    const initializeIndex = source.indexOf('GenerationJobManager.initialize();');

    expect(handlerIndex).toBeGreaterThan(-1);
    expect(initializeIndex).toBeGreaterThan(handlerIndex);
  });

  it('starts erasure-only schedule maintenance after connecting to Mongo, once per worker', () => {
    const connectIndex = source.indexOf('await connectDb();');
    const sweepIndex = source.indexOf('initializeScheduleErasureSweep();');

    expect(connectIndex).toBeGreaterThan(-1);
    expect(sweepIndex).toBeGreaterThan(-1);
    // Mongo must be up before the sweep reads soft-deleted rows.
    expect(sweepIndex).toBeGreaterThan(connectIndex);
    // Idempotent guard lives in the service; started exactly once from this entrypoint.
    expect(source.match(/initializeScheduleErasureSweep\(\);/g)).toHaveLength(1);
  });

  it('starts code-environment lifecycle reconciliation after Mongo connects in each worker', () => {
    const connectIndex = source.indexOf('await connectDb();');
    const reconcileIndex = source.indexOf('startCodeEnvironmentLifecycleReconciler({ mongoose });');
    const listenIndex = source.indexOf('const server = app.listen');

    expect(connectIndex).toBeGreaterThan(-1);
    expect(reconcileIndex).toBeGreaterThan(connectIndex);
    expect(listenIndex).toBeGreaterThan(reconcileIndex);
    expect(
      source.match(/startCodeEnvironmentLifecycleReconciler\(\{ mongoose \}\);/g),
    ).toHaveLength(1);
  });

  it('never arms the full schedule engine in a clustered worker', () => {
    // The clustered entrypoint runs erasure-only maintenance: arming the engine here
    // would claim/fire/absence-reconcile runs whose peer generations it cannot see.
    expect(source).not.toContain('initializeScheduleEngine(');
  });

  it('runs data seeding and role migrations in a background chain after listening', () => {
    const startupChecksIndex = source.indexOf('await performStartupChecks(appConfig);');
    const listenIndex = source.indexOf('const server = app.listen');
    const migrationsIndex = source.indexOf('await checkMigrations();');
    const dataInitIndex = source.indexOf(
      'const startupDataInitialization = initializeStartupData({',
    );
    const backgroundCatchIndex = source.indexOf(
      'void startupDataInitialization.catch(',
      dataInitIndex,
    );

    expect(startupChecksIndex).toBeGreaterThan(-1);
    expect(listenIndex).toBeGreaterThan(startupChecksIndex);
    expect(migrationsIndex).toBeGreaterThan(listenIndex);
    expect(dataInitIndex).toBeGreaterThan(migrationsIndex);
    expect(backgroundCatchIndex).toBeGreaterThan(dataInitIndex);
    expect(source).not.toContain('await startupDataInitialization;');
    expect(source.indexOf('await runAsSystem(seedDatabase);')).toBe(-1);
  });

  it('rejects new chat starts until each worker finishes post-listen initialization', () => {
    const listenIndex = source.indexOf('const server = app.listen');
    const triggerInitIndex = source.indexOf('await initializeAgentTriggerService({', listenIndex);
    const readyIndex = source.indexOf('serverReady = true;', triggerInitIndex);
    const gateMountIndex = source.indexOf(
      "app.use('/api/agents/chat', rejectChatStartsUntilReady);",
    );
    const agentsMountIndex = source.indexOf("app.use('/api/agents', routes.agents);");

    expect(source).toMatch(
      /res\.status\(503\)\.json\(\{\s*code: 'SERVER_NOT_READY',\s*error: 'Server is still starting\. Please retry shortly\.'/,
    );
    expect(gateMountIndex).toBeGreaterThan(-1);
    expect(agentsMountIndex).toBeGreaterThan(gateMountIndex);
    expect(source).toContain(
      'const rejectChatStartsUntilReady = createChatReadinessGate(() => serverReady);',
    );
    expect(triggerInitIndex).toBeGreaterThan(listenIndex);
    expect(readyIndex).toBeGreaterThan(triggerInitIndex);
    expect(source.slice(triggerInitIndex, readyIndex)).toContain(
      'await initializeAgentTriggerService({',
    );
  });

  it('configures routed subagent controls before a worker accepts requests', () => {
    const redisReadyIndex = source.indexOf('await waitForKeyvRedisClient();');
    const routingIndex = source.indexOf(
      'await configureSubagentTaskRouting(baseAppConfig?.endpoints?.agents?.subagentActivity);',
    );
    const listenIndex = source.indexOf('const server = app.listen');

    expect(redisReadyIndex).toBeGreaterThan(-1);
    expect(routingIndex).toBeGreaterThan(redisReadyIndex);
    expect(listenIndex).toBeGreaterThan(routingIndex);
  });

  it('projects base-only event rollout barriers before accepting requests', () => {
    const baseConfigIndex = source.indexOf(
      'const baseAppConfig = await getAppConfig({ baseOnly: true });',
    );
    const eventRuntimeIndex = source.indexOf(
      'configureAgentEventRuntime(baseAppConfig?.endpoints?.agents?.eventDriven);',
    );
    const listenIndex = source.indexOf('const server = app.listen');

    expect(baseConfigIndex).toBeGreaterThan(-1);
    expect(eventRuntimeIndex).toBeGreaterThan(baseConfigIndex);
    expect(listenIndex).toBeGreaterThan(eventRuntimeIndex);
  });

  it('passes the same idle recovery policy to both server startup paths', () => {
    const standard = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
    for (const [entrypoint, config] of [
      [source, 'baseAppConfig'],
      [standard, 'appConfig'],
    ]) {
      const start = entrypoint.indexOf('await initializeAgentTriggerService({');
      expect(start).toBeGreaterThan(-1);
      const call = entrypoint.slice(start, entrypoint.indexOf('});', start));
      expect(call).toContain(`idlePolling: ${config}?.endpoints?.agents?.eventDriven?.idlePolling`);
      expect(call.replace(/\s+/g, ' ')).toContain(
        `deadLetterRetentionDays: ${config}?.endpoints?.agents?.eventDriven?.deadLetterRetentionDays`,
      );
    }
  });

  it('matches the standard server pre-authentication tenant routes', () => {
    expect(source).toContain("app.use('/oauth', preAuthTenantMiddleware, routes.oauth);");
    expect(source).toContain("app.use('/api/auth', preAuthTenantMiddleware, routes.auth);");
    expect(source).toContain(
      "app.use('/api/config', preAuthTenantMiddleware, optionalJwtAuth, routes.config);",
    );
    expect(source).toContain("app.use('/api/share', preAuthTenantMiddleware, routes.share);");
  });

  it('mounts the standard admin and feature routes in the clustered entrypoint', () => {
    for (const route of [
      "app.use('/api/admin/config', routes.adminConfig);",
      "app.use('/api/admin/voice', routes.adminVoice);",
      "app.use('/api/admin/whatsapp-company-lines', routes.adminWhatsAppCompanyLines);",
      "app.use('/api/admin/rc-accounts', routes.adminRcAccounts);",
      "app.use('/api/admin/company-mailboxes', routes.adminCompanyMailboxes);",
      "app.use('/api/admin/nextcloud-files', routes.adminNextcloudFiles);",
      "app.use('/api/nextcloud-files', routes.nextcloudFiles);",
      "app.use('/api/admin/langfuse', routes.adminLangfuse);",
      "app.use('/api/admin/grants', routes.adminGrants);",
      "app.use('/api/admin/groups', routes.adminGroups);",
      "app.use('/api/admin/roles', routes.adminRoles);",
      "app.use('/api/admin/users', routes.adminUsers);",
      "app.use('/api/admin/audit-log', routes.adminAuditLog);",
      "app.use('/api/traces', routes.traces);",
      "app.use('/api/todos', routes.todos);",
      "app.use('/api/notebook', routes.notebook);",
      "app.use('/api/rum', routes.rum);",
    ]) {
      expect(source).toContain(route);
    }
  });

  it('leaves RUM request bodies unread for the authenticated proxy route', () => {
    expect(source).toContain('excludeRumBodyParser,');
    expect(source).toMatch(
      /app\.use\(excludeRumBodyParser\(express\.json\(\{ limit: '3mb' \}\)\)\);/,
    );
    expect(source).toContain(
      "app.use(excludeRumBodyParser(express.urlencoded({ extended: true, limit: '3mb' })));",
    );
  });

  it('does not clear shared Redis data during experimental startup', () => {
    expect(source).not.toContain("require('ioredis')");
    expect(source).not.toMatch(/flushRedisCache|flushall\s*\(/);
    expect(source).toContain(
      '// Redis is shared runtime state; experimental startup must never clear it.',
    );
  });

  it('stops the cluster when a worker cannot bind the shared API port', () => {
    expect(source).toMatch(/server\.on\('error',[\s\S]*?cluster-server-startup-failed/);
    expect(source).toMatch(
      /worker\.on\('message',[\s\S]*?cluster-server-startup-failed[\s\S]*?shutdown\(\)/,
    );
    expect(source).toContain('process.exit(primaryExitCode);');
  });

  it('keeps the experimental and standard API entrypoints on the same default port', () => {
    const standard = fs.readFileSync(path.join(__dirname, 'index.js'), 'utf8');
    const defaultPort = /const port = PORT === undefined \? 33080 : Number\(PORT\);/;

    expect(source).toMatch(defaultPort);
    expect(standard).toMatch(defaultPort);
  });
});
