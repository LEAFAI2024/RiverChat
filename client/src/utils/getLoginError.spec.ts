import { ErrorTypes, TWO_FACTOR_FEDERATED_LOGIN_BLOCKED_CODE } from 'librechat-data-provider';
import getLoginError from './getLoginError';

describe('getLoginError', () => {
  it('explains the device limit before interpreting the HTTP error status', () => {
    expect(getLoginError('DEVICE_LIMIT_REACHED: Request failed with status code 409')).toBe(
      'com_auth_error_login_device_limit',
    );
  });
  it('does not describe an unavailable sign-in integration as a wrong password', () => {
    expect(getLoginError('LEAF_INTEGRATION_FAILED')).toBe('com_auth_error_login_server');
    expect(getLoginError('LEAF_INTEGRATION_UNAVAILABLE')).toBe('com_auth_error_login_server');
    expect(getLoginError('LEAF_BOOTSTRAP_FAILED')).toBe('com_auth_error_login_server');
  });
  it('does not describe failed session restoration as a wrong password', () => {
    expect(getLoginError('LEAF_STARTUP_RETIRED')).toBe('com_auth_error_login_session');
    expect(getLoginError('LEAF_SESSION_EXPIRED')).toBe('com_auth_error_login_session');
    expect(getLoginError('Invalid credentials')).toBe('com_auth_error_login');
    expect(getLoginError('INVALID_LOGIN_CREDENTIALS')).toBe('com_auth_error_login');
    expect(getLoginError('Incorrect password.')).toBe('com_auth_error_login');
    expect(getLoginError('LEAF_LOCK_METADATA_INVALID')).toBe('com_auth_error_login_unknown');
    expect(getLoginError('Unexpected refresh error')).toBe('com_auth_error_login_unknown');
  });
  it('distinguishes LEAF login denial from an unavailable access service', () => {
    expect(getLoginError('ACCESS_SERVICE_AUTH_FAILED')).toBe('com_auth_error_login_access');
    expect(getLoginError('LEAF_AUTHORIZATION_FAILED')).toBe('com_auth_error_login_leaf_denied');
  });

  it.each([
    [
      'LEAF_AUTHORIZATION_FAILED: Request failed with status code 403',
      'com_auth_error_login_leaf_denied',
    ],
    [
      'ACCESS_SERVICE_AUTH_FAILED: Request failed with status code 401',
      'com_auth_error_login_access',
    ],
    ['ACCESS_TRANSPORT_FAILED: Request failed with status code 403', 'com_auth_error_login_access'],
    ['LEAF_REQUEST_REJECTED: Request failed with status code 401', 'com_auth_error_login_access'],
    ['LEAF_INTEGRATION_FAILED: Request failed with status code 401', 'com_auth_error_login_server'],
    [
      'LEAF_INTEGRATION_UNAVAILABLE: Request failed with status code 403',
      'com_auth_error_login_server',
    ],
    ['LEAF_BOOTSTRAP_FAILED: Request failed with status code 401', 'com_auth_error_login_server'],
    ['LEAF_SESSION_EXPIRED: Request failed with status code 401', 'com_auth_error_login_session'],
    ['LEAF_STARTUP_RETIRED: Request failed with status code 403', 'com_auth_error_login_session'],
    ['LEAF_COMPOSER_RETIRED: Request failed with status code 401', 'com_auth_error_login_session'],
  ])('prioritizes the specific code in %p', (errorText, key) => {
    expect(getLoginError(errorText)).toBe(key);
  });

  it.each([
    [ErrorTypes.AUTH_CROSS_ORIGIN, 'com_auth_error_login_cross_origin'],
    [TWO_FACTOR_FEDERATED_LOGIN_BLOCKED_CODE, 'com_auth_error_login_federated_two_factor'],
    ['Request failed with status code 403', 'com_auth_error_login_ban'],
    ['Request failed with status code 429', 'com_auth_error_login_rl'],
    ['Request failed with status code 422', 'com_auth_error_login_unverified'],
    ['Request failed with status code 500', 'com_auth_error_login_server'],
    ['Request failed with status code 401', 'com_auth_error_login'],
  ])('maps %p to %p', (errorText, key) => {
    expect(getLoginError(errorText)).toBe(key);
  });

  it('uses the unknown error message when no error is available', () => {
    expect(getLoginError('')).toBe('com_auth_error_login_unknown');
  });
});
