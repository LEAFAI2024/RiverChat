/** Stop resources owned by this test server before the process exits. */
async function finishWithCleanup(cleanup, exit, code, report) {
  try {
    await cleanup();
  } catch {
    report('[e2e] TEST_RESOURCE_CLEANUP_FAILED');
    exit(1);
    return;
  }
  exit(code);
}

module.exports = { finishWithCleanup };
