const path = require('node:path');
const { spawnSync } = require('node:child_process');

function dispatchMaintenance(command, options = {}) {
  const execArgv = options.execArgv ?? process.execArgv;
  if (execArgv.includes('/app/config/maintenance-gate.js')) return null;

  const run = options.run ?? spawnSync;
  const args = options.args ?? process.argv.slice(2);
  const result = run(process.execPath, [path.join(__dirname, 'maintenance.js'), command, ...args], {
    stdio: 'inherit',
    windowsHide: true,
  });
  return result.error || result.status === null ? 1 : (result.status ?? 1);
}

module.exports = dispatchMaintenance;
