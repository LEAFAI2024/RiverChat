'use strict';

console.error(
  'DEPLOYED_UPDATE_RETIRED: Build and verify an immutable image, update the release with scripts/update-runtime-image.ps1 and an exact source hash, then use npm run start:deployed. Automatic git updates, image pruning and alternate Compose deployment are not supported.',
);
process.exitCode = 1;
