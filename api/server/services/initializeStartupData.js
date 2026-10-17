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
  } catch (error) {
    logger.error(
      '[startup-data] Database seeding failed after the HTTP listener started; seeding may be incomplete and role permission synchronization was skipped. The API listener remains active.',
      error,
    );
    return false;
  }

  try {
    await runAsSystem(() =>
      updateInterfacePermissions({ appConfig, getRoleByName, updateAccessPermissions }),
    );
    return true;
  } catch (error) {
    logger.error(
      '[role-permissions] Interface permission synchronization failed after the HTTP listener started. The API listener remains active.',
      error,
    );
    return false;
  }
}

module.exports = initializeStartupData;
