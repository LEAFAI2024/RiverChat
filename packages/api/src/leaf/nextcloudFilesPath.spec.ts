import { isSafeNextcloudPath } from './nextcloudFilesPath';

describe('isSafeNextcloudPath', () => {
  it('accepts literal percent signs without allowing encoded separators', () => {
    expect(isSafeNextcloudPath('Shared/100%.txt')).toBe(true);
    expect(isSafeNextcloudPath('Shared/100%25.txt')).toBe(true);
    expect(isSafeNextcloudPath('Shared/%252fsecret')).toBe(false);
    expect(isSafeNextcloudPath('Shared/%252e%252e')).toBe(false);
  });
  it('rejects traversal that becomes visible at the decoding limit', () => {
    let encodedTraversal = '%2e%2e';
    for (let depth = 1; depth < 5; depth++) {
      encodedTraversal = encodeURIComponent(encodedTraversal);
    }

    expect(isSafeNextcloudPath(`Shared/${encodedTraversal}`)).toBe(false);
    expect(isSafeNextcloudPath(`/Shared/${encodedTraversal}`, true)).toBe(false);
  });
});
