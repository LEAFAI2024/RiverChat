const fs = require('fs-extra');
const path = require('node:path');
const outputDirectory = path.resolve(process.argv[2] ?? 'dist');

async function postBuild() {
  try {
    await fs.copy(path.join(__dirname, '../public/assets'), path.join(outputDirectory, 'assets'));
    await fs.copy(path.join(__dirname, '../public/robots.txt'), path.join(outputDirectory, 'robots.txt'));
    console.log('PWA icons and robots.txt copied. This does not revalidate the service-worker precache.');
  } catch (err) {
    console.error('❌ Error copying files:', err);
    process.exit(1);
  }
}

postBuild();
