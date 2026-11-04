/** Read bounded UTF-8 without substituting invalid bytes or partial data. */
export async function readBoundedUtf8(
  response: Response,
  maxBytes: number,
  errorCode: string,
): Promise<string> {
  if (!response.body) throw new Error(errorCode);
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const item = await reader.read();
      if (item.done) break;
      length += item.value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new Error(errorCode);
      }
      chunks.push(item.value);
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch {
    throw new Error(errorCode);
  }
}
