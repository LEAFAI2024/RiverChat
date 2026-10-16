const connect = require('./connect');
const mongoose = require('mongoose');
const { runAsSystem, createMethods } = require('@librechat/data-schemas');
const { silentExit } = require('./helpers');

(async () => {
  await connect();
  const { countUsers } = createMethods(mongoose);
  const missing = await runAsSystem(() =>
    countUsers({
      termsAccepted: true,
      $or: [{ termsAcceptedAt: null }, { termsAcceptedAt: { $exists: false } }],
    }),
  );
  if (missing > 0) {
    console.error(
      'Terms timestamp migration refused: no authoritative acceptance timestamp exists for affected users. Account creation/current dates are not acceptance evidence. Use actual user re-acceptance; no documents were changed.',
    );
    silentExit(1);
    return;
  }
  console.log('No missing terms acceptance timestamps; no documents were changed.');
  silentExit(0);
})().catch(() => {
  console.error('Terms timestamp audit failed; no migration was performed.');
  silentExit(1);
});
