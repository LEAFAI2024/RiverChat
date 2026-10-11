import {
  parseWacliPhoneIdentityObservation,
  type WhatsAppPhoneIdentityObservation,
} from './providerIdentity';
import { WhatsAppCompanyLineError } from './types';

const context = {
  providerAccountReference: 'account-fixture',
  observedAt: '2026-10-12T00:00:00.000Z',
};

function expectDomainError(action: () => unknown, code: WhatsAppCompanyLineError['code']): void {
  try {
    action();
    throw new Error(`Expected ${code} to be thrown`);
  } catch (error) {
    if (!(error instanceof WhatsAppCompanyLineError)) throw error;
    expect(error.code).toBe(code);
  }
}

describe('wacli auth status phone identity observation', () => {
  test('extracts a phone candidate from an authenticated phone JID without treating it as verified', () => {
    const observation: WhatsAppPhoneIdentityObservation = parseWacliPhoneIdentityObservation(
      {
        authenticated: true,
        linked_jid: '60164154938@s.whatsapp.net',
        phone: '60164154938',
      },
      context,
    );

    expect(observation).toEqual({
      providerAccountReference: context.providerAccountReference,
      phoneNumber: '+60164154938',
      source: 'wacli_auth_status_v0.20.0',
      observedAt: context.observedAt,
    });
    expect(observation).not.toHaveProperty('verificationStatus');
  });

  test('does not rely on the convenience phone field when the linked JID is a phone JID', () => {
    expect(
      parseWacliPhoneIdentityObservation(
        { authenticated: true, linked_jid: '12025550123@s.whatsapp.net' },
        context,
      ).phoneNumber,
    ).toBe('+12025550123');
  });

  test('parses the provider command JSON text and rejects malformed JSON', () => {
    const raw = JSON.stringify({
      authenticated: true,
      linked_jid: '12025550123@s.whatsapp.net',
      phone: '12025550123',
    });
    expect(parseWacliPhoneIdentityObservation(raw, context).phoneNumber).toBe('+12025550123');
    expectDomainError(
      () => parseWacliPhoneIdentityObservation('{not-json', context),
      'PROVIDER_STATUS_INVALID',
    );
  });

  test('rejects a contradictory convenience phone value', () => {
    expectDomainError(
      () =>
        parseWacliPhoneIdentityObservation(
          {
            authenticated: true,
            linked_jid: '12025550123@s.whatsapp.net',
            phone: '12025550124',
          },
          context,
        ),
      'PHONE_IDENTITY_AMBIGUOUS',
    );
  });

  test.each([
    ['LID JID', '123456789012345@lid'],
    ['group JID', '123456789012345@g.us'],
    ['device-qualified JID', '12025550123:3@s.whatsapp.net'],
    ['non-numeric user', 'abc@s.whatsapp.net'],
    ['too-long user', '1234567890123456@s.whatsapp.net'],
    ['leading-zero user', '012025550123@s.whatsapp.net'],
    ['whitespace-padded JID', ' 12025550123@s.whatsapp.net'],
  ])('rejects %s as phone evidence', (_description, linkedJid) => {
    expectDomainError(
      () =>
        parseWacliPhoneIdentityObservation({ authenticated: true, linked_jid: linkedJid }, context),
      'PHONE_IDENTITY_UNAVAILABLE',
    );
  });

  test('rejects unauthenticated or incomplete provider status', () => {
    expectDomainError(
      () => parseWacliPhoneIdentityObservation({ authenticated: false }, context),
      'PROVIDER_NOT_AUTHENTICATED',
    );
    expectDomainError(
      () => parseWacliPhoneIdentityObservation({ authenticated: true }, context),
      'PHONE_IDENTITY_UNAVAILABLE',
    );
    expectDomainError(
      () => parseWacliPhoneIdentityObservation(null, context),
      'PROVIDER_STATUS_INVALID',
    );
  });

  test('does not accept inherited authentication or linked identity fields', () => {
    const inherited = Object.create({
      authenticated: true,
      linked_jid: '12025550123@s.whatsapp.net',
    }) as Record<string, unknown>;
    const inheritedJid = Object.create({
      linked_jid: '12025550123@s.whatsapp.net',
    }) as Record<string, unknown>;
    inheritedJid.authenticated = true;

    expectDomainError(
      () => parseWacliPhoneIdentityObservation(inherited, context),
      'PROVIDER_STATUS_INVALID',
    );
    expectDomainError(
      () => parseWacliPhoneIdentityObservation(inheritedJid, context),
      'PHONE_IDENTITY_UNAVAILABLE',
    );
  });

  test('rejects missing account reference and invalid observation time', () => {
    const status = { authenticated: true, linked_jid: '12025550123@s.whatsapp.net' };
    expectDomainError(
      () =>
        parseWacliPhoneIdentityObservation(status, {
          ...context,
          providerAccountReference: ' ',
        }),
      'PROVIDER_ACCOUNT_REFERENCE_INVALID',
    );
    expectDomainError(
      () =>
        parseWacliPhoneIdentityObservation(status, {
          ...context,
          observedAt: 'not-a-timestamp',
        }),
      'OBSERVATION_TIMESTAMP_INVALID',
    );
  });
});
