import { createCompanyMailboxCryptography } from './companyMailboxCrypto';

const key = 'a'.repeat(64);

describe('company mailbox credential encryption', () => {
  it('uses authenticated encryption with a fresh nonce and round-trips the secret', () => {
    const crypto = createCompanyMailboxCryptography(key);
    const first = crypto.encrypt('mailbox-secret');
    const second = crypto.encrypt('mailbox-secret');

    expect(first).not.toBe(second);
    expect(crypto.decrypt(first)).toBe('mailbox-secret');
    expect(first).not.toContain('mailbox-secret');
  });

  it('rejects invalid keys and tampered ciphertext', () => {
    expect(() => createCompanyMailboxCryptography('invalid')).toThrow();
    const envelope = createCompanyMailboxCryptography(key).encrypt('secret');
    const tampered = `${envelope.slice(0, -2)}00`;

    expect(() => createCompanyMailboxCryptography(key).decrypt(tampered)).toThrow();
    expect(() => createCompanyMailboxCryptography('b'.repeat(64)).decrypt(envelope)).toThrow();
  });
});
