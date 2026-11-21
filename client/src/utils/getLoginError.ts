import { ErrorTypes, TWO_FACTOR_FEDERATED_LOGIN_BLOCKED_CODE } from 'librechat-data-provider';
import { TranslationKeys } from '~/hooks';

const getLoginError = (errorText: string): TranslationKeys => {
  const defaultError: TranslationKeys = 'com_auth_error_login_unknown';

  if (!errorText) {
    return defaultError;
  }

  switch (true) {
    case errorText.includes('DEVICE_LIMIT_REACHED'):
      return 'com_auth_error_login_device_limit';
    case /^(?:INVALID_LOGIN_CREDENTIALS|Invalid credentials|Incorrect password\.)$/.test(errorText):
      return 'com_auth_error_login';
    case /LEAF_INTEGRATION_(?:FAILED|UNAVAILABLE)|LEAF_BOOTSTRAP_FAILED/.test(errorText):
      return 'com_auth_error_login_server';
    case /LEAF_(?:SESSION_|STARTUP_|AUTH_RETIRED|COMPOSER_RETIRED)/.test(errorText):
      return 'com_auth_error_login_session';
    case errorText.includes('LEAF_AUTHORIZATION_FAILED'):
      return 'com_auth_error_login_leaf_denied';
    case /ACCESS_SERVICE_AUTH_FAILED|ACCESS_TRANSPORT_FAILED|LEAF_REQUEST_REJECTED/.test(errorText):
      return 'com_auth_error_login_access';
    case errorText === ErrorTypes.AUTH_CROSS_ORIGIN:
      return 'com_auth_error_login_cross_origin';
    case errorText.includes(TWO_FACTOR_FEDERATED_LOGIN_BLOCKED_CODE):
      return 'com_auth_error_login_federated_two_factor';
    case errorText.includes('401'):
      return 'com_auth_error_login';
    case errorText.includes('429'):
      return 'com_auth_error_login_rl';
    case errorText.includes('403'):
      return 'com_auth_error_login_ban';
    case errorText.includes('500'):
      return 'com_auth_error_login_server';
    case errorText.includes('422'):
      return 'com_auth_error_login_unverified';
    default:
      return defaultError;
  }
};

export default getLoginError;
