/** Without a verified rejection, a failed write may already have reached PMS. */
export function writeOutcomeUnknown(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('response' in error)) return true;
  const response = error.response;
  if (!response || typeof response !== 'object' || !('data' in response)) return true;
  const data = response.data;
  if (!data || typeof data !== 'object') return true;
  return !(
    'success' in data &&
    data.success === false &&
    'write_allowed' in data &&
    data.write_allowed === false &&
    'error_code' in data &&
    typeof data.error_code === 'string' &&
    !('writeOutcome' in data && data.writeOutcome === 'unknown')
  );
}
