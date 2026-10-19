const bcrypt = require('bcryptjs');
const express = require('express');
const passport = require('passport');
const request = require('supertest');
const mongoose = require('mongoose');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createModels, runAsSystem } = require('@librechat/data-schemas');

jest.mock('~/server/services/Config', () => ({
  getAppConfig: jest.fn().mockResolvedValue({}),
}));

createModels(mongoose);

const models = require('~/models');
const passportLogin = require('~/strategies/localStrategy');
const authRouter = require('~/server/routes/auth');
const initializeStartupData = require('./initializeStartupData');

describe('initializeStartupData', () => {
  const appConfig = { permissions: ['example'] };
  const getRoleByName = jest.fn();
  const updateAccessPermissions = jest.fn();
  const updateInterfacePermissions = jest.fn();
  const logger = { error: jest.fn() };

  beforeEach(() => {
    jest.clearAllMocks();
    updateInterfacePermissions.mockResolvedValue(undefined);
  });

  it('seeds persisted defaults before synchronizing interface permissions', async () => {
    const seedDatabase = jest.fn().mockResolvedValue(undefined);
    const runAsSystem = jest.fn(async (operation) => operation());

    await expect(
      initializeStartupData({
        runAsSystem,
        seedDatabase,
        updateInterfacePermissions,
        appConfig,
        getRoleByName,
        updateAccessPermissions,
        logger,
      }),
    ).resolves.toBe(true);

    expect(runAsSystem).toHaveBeenCalledTimes(2);
    expect(runAsSystem).toHaveBeenNthCalledWith(1, seedDatabase);
    expect(updateInterfacePermissions).toHaveBeenCalledWith({
      appConfig,
      getRoleByName,
      updateAccessPermissions,
    });
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('keeps startup seeding failure from rejecting the listener task and skips permission sync', async () => {
    const failure = new Error('database seed failed');
    const seedDatabase = jest.fn().mockRejectedValue(failure);
    const runAsSystem = jest.fn((operation) => operation());

    await expect(
      initializeStartupData({
        runAsSystem,
        seedDatabase,
        updateInterfacePermissions,
        appConfig,
        getRoleByName,
        updateAccessPermissions,
        logger,
      }),
    ).resolves.toBe(false);

    expect(runAsSystem).toHaveBeenCalledTimes(1);
    expect(updateInterfacePermissions).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('seeding may be incomplete'),
      { errorCode: 'STARTUP_DATABASE_SEED_FAILED' },
    );
    expect(logger.error.mock.calls.flat().join(' ')).not.toContain(failure.message);
  });

  it('reports permission synchronization failure without rejecting the listener task', async () => {
    const failure = new Error('permission sync failed');
    const seedDatabase = jest.fn().mockResolvedValue(undefined);
    const runAsSystem = jest.fn(async (operation) => operation());
    updateInterfacePermissions.mockRejectedValueOnce(failure);

    await expect(
      initializeStartupData({
        runAsSystem,
        seedDatabase,
        updateInterfacePermissions,
        appConfig,
        getRoleByName,
        updateAccessPermissions,
        logger,
      }),
    ).resolves.toBe(false);

    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Interface permission synchronization failed'),
      { errorCode: 'STARTUP_PERMISSION_SYNC_FAILED' },
    );
    expect(logger.error.mock.calls.flat().join(' ')).not.toContain(failure.message);
  });
});

describe('startup data failure and existing-account login', () => {
  let mongoServer;
  let app;
  const previousBanViolations = process.env.BAN_VIOLATIONS;

  beforeAll(async () => {
    // Keep the login integration focused on startup seeding; the ban middleware
    // has a separate req.ip mutation path that is not part of this regression.
    process.env.BAN_VIOLATIONS = 'false';
    mongoServer = await MongoMemoryServer.create();
    await mongoose.connect(mongoServer.getUri());

    app = express();
    app.use(express.json());
    app.use(passport.initialize());
    passport.use(passportLogin());
    app.use('/api/auth', authRouter);
  });

  afterAll(async () => {
    await mongoose.disconnect();
    await mongoServer.stop();
    if (previousBanViolations === undefined) {
      delete process.env.BAN_VIOLATIONS;
    } else {
      process.env.BAN_VIOLATIONS = previousBanViolations;
    }
  });

  it('keeps the real login route available while seeding is pending and after seeding fails', async () => {
    const password = 'existing-account-password';
    const existingUser = await mongoose.models.User.create({
      name: 'Existing Account',
      email: 'startup-existing@example.com',
      emailVerified: true,
      password: bcrypt.hashSync(password, 10),
      provider: 'local',
      role: 'USER',
    });
    let rejectSeed;
    const seedDatabase = jest.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectSeed = reject;
        }),
    );
    const updateInterfacePermissions = jest.fn();
    const logger = { error: jest.fn() };
    const initialization = initializeStartupData({
      runAsSystem,
      seedDatabase,
      updateInterfacePermissions,
      appConfig: {},
      getRoleByName: models.getRoleByName,
      updateAccessPermissions: models.updateAccessPermissions,
      logger,
    });

    expect(rejectSeed).toEqual(expect.any(Function));
    const login = () =>
      request(app).post('/api/auth/login').send({ email: existingUser.email, password });

    const pendingLogin = await login();
    expect(pendingLogin.status).toBe(200);
    expect(pendingLogin.body.user.email).toBe(existingUser.email);

    const seedFailure = new Error('seed failed');
    rejectSeed(seedFailure);
    await expect(initialization).resolves.toBe(false);

    expect(updateInterfacePermissions).not.toHaveBeenCalled();
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('seeding may be incomplete'),
      { errorCode: 'STARTUP_DATABASE_SEED_FAILED' },
    );
    expect(logger.error.mock.calls.flat().join(' ')).not.toContain(seedFailure.message);

    const loginAfterFailure = await login();
    expect(loginAfterFailure.status).toBe(200);
    expect(loginAfterFailure.body.user.email).toBe(existingUser.email);
  });

  it('keeps the real login route available while permission synchronization is pending and after it fails', async () => {
    const password = 'existing-account-password';
    const existingUser = await mongoose.models.User.create({
      name: 'Permission Sync Account',
      email: 'startup-permissions@example.com',
      emailVerified: true,
      password: bcrypt.hashSync(password, 10),
      provider: 'local',
      role: 'USER',
    });
    let rejectPermissionSync;
    let markPermissionSyncStarted;
    const permissionSyncStarted = new Promise((resolve) => {
      markPermissionSyncStarted = resolve;
    });
    const updateInterfacePermissions = jest.fn(
      () =>
        new Promise((_resolve, reject) => {
          rejectPermissionSync = reject;
          markPermissionSyncStarted();
        }),
    );
    const logger = { error: jest.fn() };
    const initialization = initializeStartupData({
      runAsSystem,
      seedDatabase: jest.fn().mockResolvedValue(undefined),
      updateInterfacePermissions,
      appConfig: {},
      getRoleByName: models.getRoleByName,
      updateAccessPermissions: models.updateAccessPermissions,
      logger,
    });

    await permissionSyncStarted;
    const login = () =>
      request(app).post('/api/auth/login').send({ email: existingUser.email, password });
    const pendingLogin = await login();
    expect(pendingLogin.status).toBe(200);
    expect(pendingLogin.body.user.email).toBe(existingUser.email);

    const syncFailure = new Error('permission sync failed');
    rejectPermissionSync(syncFailure);
    await expect(initialization).resolves.toBe(false);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('Interface permission synchronization failed'),
      { errorCode: 'STARTUP_PERMISSION_SYNC_FAILED' },
    );
    expect(logger.error.mock.calls.flat().join(' ')).not.toContain(syncFailure.message);

    const loginAfterFailure = await login();
    expect(loginAfterFailure.status).toBe(200);
    expect(loginAfterFailure.body.user.email).toBe(existingUser.email);
  });
});
