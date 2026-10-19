async function initializeStartupData({
  runAsSystem,
  seedDatabase,
  updateInterfacePermissions,
  appConfig,
  getRoleByName,
  updateAccessPermissions,
  logger,
}) {
  try {
    await runAsSystem(seedDatabase);
  } catch {
    logger.error(
      '[startup-data] Database seeding failed after the HTTP listener started; seeding may be incomplete and role permission synchronization was skipped. The API listener remains active.',
      { errorCode: 'STARTUP_DATABASE_SEED_FAILED' },
    );
    return false;
  }

  try {
    await runAsSystem(() =>
      updateInterfacePermissions({ appConfig, getRoleByName, updateAccessPermissions }),
    );
    return true;
  } catch {
    logger.error(
      '[role-permissions] Interface permission synchronization failed after the HTTP listener started. The API listener remains active.',
      { errorCode: 'STARTUP_PERMISSION_SYNC_FAILED' },
    );
    return false;
  }
}

module.exports = initializeStartupData;
