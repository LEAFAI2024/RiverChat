import {
  confirmWhatsAppPhoneIdentity,
  parseWacliPhoneIdentityObservation,
  type WhatsAppPhoneIdentityObservation,
} from './providerIdentity';
import { WhatsAppCompanyLineError } from './types';

const context = {
  providerAccountReference: 'account-fixture',
  observedAt: '2026-10-12T00:00:00.000Z',
};

function wacliSuccess(data: Record<string, unknown>) {
  return { success: true, data, error: null };
}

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
      wacliSuccess({
        authenticated: true,
        linked_jid: '60164154938@s.whatsapp.net',
        phone: '60164154938',
      }),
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

  test('requires an administrator to confirm the server-read candidate for this line generation', () => {
    const observation = parseWacliPhoneIdentityObservation(
      wacliSuccess({ authenticated: true, linked_jid: '12025550123@s.whatsapp.net' }),
      context,
    );
    const evidence = confirmWhatsAppPhoneIdentity(observation, {
      tenantId: 'tenant-a',
      lineId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      identityGeneration: 2,
      confirmedPhoneNumber: '+12025550123',
      confirmedByUserId: 'admin-a',
      verificationReference: 'pairing-confirmation-1',
      verifiedAt: '2026-10-12T00:00:01.000Z',
    });

    expect(evidence).toMatchObject({
      verificationStatus: 'verified',
      tenantId: 'tenant-a',
      identityGeneration: 2,
      observedPhoneNumber: '+12025550123',
      observedAt: context.observedAt,
      verifiedByUserId: 'admin-a',
      verificationReference: 'pairing-confirmation-1',
    });
  });

  test('does not mark an unconfirmed or differently scoped candidate as verified', () => {
    const observation = parseWacliPhoneIdentityObservation(
      wacliSuccess({ authenticated: true, linked_jid: '12025550123@s.whatsapp.net' }),
      context,
    );
    const confirmation = {
      tenantId: 'tenant-a',
      lineId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
      identityGeneration: 2,
      confirmedPhoneNumber: '+12025550124',
      confirmedByUserId: 'admin-a',
      verificationReference: 'pairing-confirmation-1',
      verifiedAt: '2026-10-12T00:00:01.000Z',
    };

    expectDomainError(
      () => confirmWhatsAppPhoneIdentity(observation, confirmation),
      'PHONE_NUMBER_MISMATCH',
    );
    expectDomainError(
      () =>
        confirmWhatsAppPhoneIdentity(observation, {
          ...confirmation,
          confirmedPhoneNumber: observation.phoneNumber,
          confirmedByUserId: ' ',
        }),
      'IDENTITY_EVIDENCE_INVALID',
    );
  });

  test('does not rely on the convenience phone field when the linked JID is a phone JID', () => {
    expect(
      parseWacliPhoneIdentityObservation(
        wacliSuccess({ authenticated: true, linked_jid: '12025550123@s.whatsapp.net' }),
        context,
      ).phoneNumber,
    ).toBe('+12025550123');
  });

  test('parses the provider command JSON text and rejects malformed JSON', () => {
    const raw = JSON.stringify(
      wacliSuccess({
        authenticated: true,
        linked_jid: '12025550123@s.whatsapp.net',
        phone: '12025550123',
      }),
    );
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
          wacliSuccess({
            authenticated: true,
            linked_jid: '12025550123@s.whatsapp.net',
            phone: '12025550124',
          }),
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
        parseWacliPhoneIdentityObservation(
          wacliSuccess({ authenticated: true, linked_jid: linkedJid }),
          context,
        ),
      'PHONE_IDENTITY_UNAVAILABLE',
    );
  });

  test('rejects unauthenticated or incomplete provider status', () => {
    expectDomainError(
      () => parseWacliPhoneIdentityObservation(wacliSuccess({ authenticated: false }), context),
      'PROVIDER_NOT_AUTHENTICATED',
    );
    expectDomainError(
      () => parseWacliPhoneIdentityObservation(wacliSuccess({ authenticated: true }), context),
      'PHONE_IDENTITY_UNAVAILABLE',
    );
    expectDomainError(
      () => parseWacliPhoneIdentityObservation(null, context),
      'PROVIDER_STATUS_INVALID',
    );
  });

  test('does not accept inherited authentication or linked identity fields', () => {
    const inheritedEnvelope = Object.create({
      success: true,
      data: { authenticated: true, linked_jid: '12025550123@s.whatsapp.net' },
      error: null,
    }) as Record<string, unknown>;
    const inheritedData = Object.create({
      linked_jid: '12025550123@s.whatsapp.net',
    }) as Record<string, unknown>;
    inheritedData.authenticated = true;

    expectDomainError(
      () => parseWacliPhoneIdentityObservation(inheritedEnvelope, context),
      'PROVIDER_STATUS_INVALID',
    );
    expectDomainError(
      () => parseWacliPhoneIdentityObservation(wacliSuccess(inheritedData), context),
      'PHONE_IDENTITY_UNAVAILABLE',
    );
    expectDomainError(
      () =>
        parseWacliPhoneIdentityObservation(
          wacliSuccess(
            Object.assign(Object.create({ authenticated: true }), {
              linked_jid: '12025550123@s.whatsapp.net',
            }) as Record<string, unknown>,
          ),
          context,
        ),
      'PROVIDER_STATUS_INVALID',
    );
  });

  test('rejects missing account reference and invalid observation time', () => {
    const status = wacliSuccess({ authenticated: true, linked_jid: '12025550123@s.whatsapp.net' });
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

  test('accepts only the successful v0.20.0 response envelope', () => {
    const data = { authenticated: true, linked_jid: '12025550123@s.whatsapp.net' };
    for (const invalid of [
      { data, error: null },
      { success: false, data, error: null },
      { success: true, data },
      { success: true, data, error: { message: 'provider error' } },
      { success: true, data: null, error: null },
      { success: true, data: { authenticated: 'true', linked_jid: data.linked_jid }, error: null },
    ]) {
      expectDomainError(
        () => parseWacliPhoneIdentityObservation(invalid, context),
        'PROVIDER_STATUS_INVALID',
      );
    }
  });
});
