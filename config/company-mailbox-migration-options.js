function readOption(args, index, name) {
  const value = args[index + 1];
  if (!value || value.startsWith('--')) {
    throw new Error(name);
  }
  return value;
}

function normalizeHost(host) {
  if (typeof host !== 'string' || !host || /[\s/@?#]/.test(host)) {
    throw new Error('MIGRATION_TARGET_HOST_REQUIRED');
  }
  return host.replace(/\.$/, '').toLowerCase();
}

function parseOptions(args) {
  const options = {
    mode: undefined,
    targetDatabaseName: undefined,
    targetHost: undefined,
  };

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (arg === '--dry-run' || arg === '--execute') {
      if (options.mode) {
        throw new Error('MIGRATION_ACTION_REQUIRED');
      }
      options.mode = arg === '--execute' ? 'execute' : 'dry-run';
    } else if (arg === '--target-db' || arg === '--target-host') {
      const key = arg === '--target-db' ? 'targetDatabaseName' : 'targetHost';
      const errorCode =
        key === 'targetDatabaseName'
          ? 'MIGRATION_TARGET_REQUIRED'
          : 'MIGRATION_TARGET_HOST_REQUIRED';
      if (options[key]) {
        throw new Error(errorCode);
      }
      options[key] = readOption(args, index, errorCode);
      index += 1;
    } else if (arg.startsWith('--target-db=')) {
      if (options.targetDatabaseName || !arg.slice('--target-db='.length)) {
        throw new Error('MIGRATION_TARGET_REQUIRED');
      }
      options.targetDatabaseName = arg.slice('--target-db='.length);
    } else if (arg.startsWith('--target-host=')) {
      if (options.targetHost || !arg.slice('--target-host='.length)) {
        throw new Error('MIGRATION_TARGET_HOST_REQUIRED');
      }
      options.targetHost = arg.slice('--target-host='.length);
    } else {
      throw new Error('MIGRATION_OPTIONS_INVALID');
    }
  }

  if (!options.mode) {
    throw new Error('MIGRATION_ACTION_REQUIRED');
  }
  if (!options.targetDatabaseName || !options.targetDatabaseName.trim()) {
    throw new Error('MIGRATION_TARGET_REQUIRED');
  }
  if (!options.targetHost) {
    throw new Error('MIGRATION_TARGET_HOST_REQUIRED');
  }
  options.targetHost = normalizeHost(options.targetHost);
  return options;
}

function assertTargetHost(connection, expectedHost) {
  const normalizedExpected = normalizeHost(expectedHost);
  const client = connection && typeof connection.getClient === 'function' && connection.getClient();
  const clientOptions = client && client.options;
  const configuredHosts = Array.isArray(clientOptions?.hosts)
    ? clientOptions.hosts.map((address) => address && address.host)
    : [];
  if (typeof clientOptions?.srvHost === 'string') {
    configuredHosts.push(clientOptions.srvHost);
  }
  const configured = configuredHosts
    .filter((host) => typeof host === 'string')
    .map((host) => normalizeHost(host));
  if (!configured.includes(normalizedExpected)) {
    throw new Error('MIGRATION_TARGET_HOST_MISMATCH');
  }
  return normalizedExpected;
}

module.exports = { assertTargetHost, parseOptions };
