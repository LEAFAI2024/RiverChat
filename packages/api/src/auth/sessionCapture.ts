type NativeSessionIdentity = { userId: string; sessionId: string };
type Capture = { session?: NativeSessionIdentity; invalid?: boolean };
const active = new WeakMap<object, Capture>();

/** The response is server-owned; no client-provided identity is accepted here. */
export async function captureIssuedNativeSession<T>(
  response: object,
  operation: () => Promise<T>,
): Promise<{ result: T; session?: NativeSessionIdentity; invalid?: boolean }> {
  if (active.has(response)) throw new Error('NATIVE_SESSION_CAPTURE_ALREADY_ACTIVE');
  const capture: Capture = {};
  active.set(response, capture);
  try {
    const result = await operation();
    return { result, session: capture.session, ...(capture.invalid ? { invalid: true } : {}) };
  } finally {
    active.delete(response);
  }
}

/** Called only by the native issuer after a fresh session has been minted. */
export function recordIssuedNativeSession(
  response: object,
  identity: NativeSessionIdentity,
  freshlyCreated = true,
): void {
  const capture = active.get(response);
  if (!capture || !freshlyCreated) return;
  if (
    capture.session ||
    !/^[a-f\d]{24}$/i.test(identity.userId) ||
    !/^[a-f\d]{24}$/i.test(identity.sessionId)
  ) {
    capture.invalid = true;
    capture.session = undefined;
    return;
  }
  capture.session = { ...identity };
}
