const path = require('path');
const { execSync } = require('child_process');
const { askQuestion, deleteNodeModules } = require('./helpers');

const config = {
  bun: process.argv.includes('-b'),
  local: process.argv.includes('-l'),
  docker: process.argv.includes('-d'),
  singleCompose: process.argv.includes('-s'),
  useSudo: process.argv.includes('--sudo'),
  skipGit: process.argv.includes('-g'),
};

const rootDir = path.resolve(__dirname, '..');
const directories = [
  rootDir,
  path.resolve(rootDir, 'packages', 'data-provider'),
  path.resolve(rootDir, 'packages', 'data-schemas'),
  path.resolve(rootDir, 'packages', 'client'),
  path.resolve(rootDir, 'packages', 'api'),
  path.resolve(rootDir, 'client'),
  path.resolve(rootDir, 'api'),
];

(async () => {
  if (!config.local && !config.docker && !config.singleCompose && !config.useSudo) {
    config.docker = (await askQuestion('Are you using Docker? (y/n): '))
      .toLowerCase()
      .startsWith('y');
  }
  if (config.docker || config.singleCompose || config.useSudo) {
    console.error(
      'DOCKER_UPDATE_RETIRED: Build and verify an immutable image, update the release with scripts/update-runtime-image.ps1 and an exact source hash, then use npm run start:deployed. Use npm run stop:deployed to stop the formal runtime. Local dependency/build work remains available through npm run reinstall.',
    );
    process.exitCode = 1;
    return;
  }

  console.green('Updating local dependencies and build outputs.');
  if (!config.skipGit) {
    execSync('git fetch origin', { stdio: 'inherit' });
    execSync('git checkout main', { stdio: 'inherit' });
    execSync('git pull origin main', { stdio: 'inherit' });
  }
  directories.forEach(deleteNodeModules);
  execSync('npm cache clean --force', { stdio: 'inherit' });
  execSync('npm ci', { stdio: 'inherit' });
  execSync(config.bun ? 'bun b:client' : 'npm run frontend', { stdio: 'inherit' });
  console.green('Local build completed. Deployment requires a verified immutable image and release update.');
  console.purple('Formal startup: npm run start:deployed');
})().catch(() => {
  console.error('LOCAL_UPDATE_FAILED');
  process.exitCode = 1;
});
