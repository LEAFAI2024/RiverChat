import getLoginError from './getLoginError';

describe('getLoginError', () => {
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
});
