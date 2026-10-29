import { createNextcloudFilesCryptography } from './nextcloudFilesCrypto';

describe('Nextcloud Files credential cryptography', () => {
  const key = 'a'.repeat(64);

  it('encrypts and decrypts App Passwords with authenticated encryption', () => {
    const crypto = createNextcloudFilesCryptography(key);
    const encrypted = crypto.encrypt('private-app-password');

    expect(encrypted).not.toContain('private-app-password');
    expect(crypto.decrypt(encrypted)).toBe('private-app-password');
    expect(() => crypto.decrypt(`${encrypted.slice(0, -2)}00`)).toThrow();
  });

  it('rejects invalid encryption keys', () => {
    expect(() => createNextcloudFilesCryptography('invalid')).toThrow();
  });
});
