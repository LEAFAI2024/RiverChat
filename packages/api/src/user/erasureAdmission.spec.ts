import { eraseUserData } from './erasure';
import type { UserErasureDeps } from './erasure';

describe('account erasure admission', () => {
  it.each(['ACCOUNT_ERASURE_REQUIRES_RETENTION_PLAN', 'policy database unavailable'])(
    'performs no cascade when admission fails: %s',
    async (message) => {
      const admission = jest.fn().mockRejectedValue(new Error(message));
      const unexpected = jest.fn((name: string) => {
        throw new Error(`Unexpected cleanup: ${name}`);
      });
      // No cleanup method may be read or invoked before the admission result.
      const deps = new Proxy(
        { assertAccountErasureAllowed: admission },
        {
          get(target, property) {
            if (property === 'assertAccountErasureAllowed')
              return target.assertAccountErasureAllowed;
            return unexpected(String(property));
          },
        },
      ) as unknown as UserErasureDeps;
      await expect(
        eraseUserData(
          {
            userId: '507f1f77bcf86cd799439011',
            nativeDataScope: { kind: 'absent' },
          },
          deps,
        ),
      ).rejects.toThrow(message);
      expect(admission).toHaveBeenCalledTimes(1);
      expect(unexpected).not.toHaveBeenCalled();
    },
  );
});
