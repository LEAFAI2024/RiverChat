import { inventoryWhatsAppOfflineSnapshot } from '../snapshot';

function main(argumentsList: readonly string[]): void {
  if (
    argumentsList.length !== 6 ||
    argumentsList[0] !== '--snapshot' ||
    argumentsList[2] !== '--sha256' ||
    argumentsList[4] !== '--reference'
  )
    throw new Error('SNAPSHOT_ARGUMENTS_INVALID');
  const result = inventoryWhatsAppOfflineSnapshot({
    filename: argumentsList[1],
    expectedSha256: argumentsList[3],
    snapshotReference: argumentsList[5],
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

try {
  main(process.argv.slice(2));
} catch (error) {
  const code =
    error instanceof Error && /^SNAPSHOT_[A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'SNAPSHOT_INSPECTION_FAILED';
  process.stderr.write(
    `${JSON.stringify({ success: false, error_code: code, write_allowed: false })}\n`,
  );
  process.exitCode = 1;
}
