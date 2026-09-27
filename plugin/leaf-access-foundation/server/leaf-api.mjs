import { FoundationError, requireDate, requireString } from './contracts.mjs';

function isSuccessStatus(value) {
  return value === 1 || value === '1';
}

function requireObject(value, field) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new FoundationError('INVALID_LEAF_RESPONSE', `${field} is missing`);
  }
  return value;
}

function responseError(response) {
  if (isSuccessStatus(response?.status_code)) {
    return;
  }
  if (response?.status_code === 0 || response?.status_code === '0') {
    throw new FoundationError('LEAF_AUTHORIZATION_FAILED', 'LEAF authorization failed');
  }
  throw new FoundationError('LEAF_INVALID_RESPONSE', 'LEAF returned an invalid request response');
}

function parseRoles(value) {
  const roles = requireObject(value ?? {}, 'user_roles');
  return Object.fromEntries(Object.entries(roles).map(([groupId, entries]) => [
    requireString(groupId, 'role group id'),
    requireStringArray(entries, `user_roles.${groupId}`),
  ]));
}

function requireStringArray(value, field) {
  if (!Array.isArray(value) || value.some((entry) => typeof entry !== 'string' || entry.trim() === '')) {
    throw new FoundationError('INVALID_LEAF_RESPONSE', `${field} must be a string array`);
  }
  return [...new Set(value.map((entry) => entry.trim()))];
}

export class LeafApiClient {
  constructor({ baseUrl, appSecret, fetchImpl = globalThis.fetch }) {
    const url = new URL(requireString(baseUrl, 'baseUrl'));
    if (url.username || url.password || url.hash) {
      throw new FoundationError('INVALID_LEAF_ENDPOINT', 'baseUrl must not contain credentials or fragments');
    }
    if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '::1'].includes(url.hostname))) {
      throw new FoundationError('INVALID_LEAF_ENDPOINT', 'baseUrl must use HTTPS except for loopback tests');
    }
    if (typeof fetchImpl !== 'function') {
      throw new FoundationError('HTTP_CLIENT_UNAVAILABLE', 'fetch implementation is required');
    }
    this.baseUrl = `${url.toString().replace(/\/$/, '')}/`;
    this.appSecret = requireString(appSecret, 'appSecret');
    this.fetchImpl = fetchImpl;
  }

  async post(pathname, fields) {
    const body = new URLSearchParams({ app_secret: this.appSecret, ...fields });
    const requestUrl = new URL(pathname, this.baseUrl);
    const response = await this.fetchImpl(requestUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body,
      redirect: 'error',
    });
    if (response?.url && new URL(response.url).origin !== requestUrl.origin) {
      throw new FoundationError('LEAF_REDIRECT_REJECTED', 'LEAF response origin changed');
    }
    if (!response?.ok) {
      throw new FoundationError('LEAF_HTTP_FAILED', 'LEAF request failed');
    }
    let parsed;
    try {
      parsed = await response.json();
    } catch {
      throw new FoundationError('INVALID_LEAF_RESPONSE', 'LEAF response was not JSON');
    }
    responseError(parsed);
    return requireObject(parsed, 'response');
  }

  async login({ userEmail, userPassword }) {
    const response = await this.post('user/login', {
      user_email: requireString(userEmail, 'userEmail'),
      user_password: requireString(userPassword, 'userPassword'),
    });
    return {
      leafUserId: requireString(response.id_user, 'id_user'),
      userEmail: requireString(response.user_email, 'user_email'),
      userName: requireString(response.user_name, 'user_name'),
      userFullname: requireString(response.user_fullname, 'user_fullname'),
      sessionToken: requireString(response.session_token, 'session_token'),
    };
  }

  async view(sessionToken) {
    const response = await this.post('user/view', { session_token: requireString(sessionToken, 'sessionToken') });
    return {
      leafUserId: requireString(response.id_user, 'id_user'),
      userEmail: requireString(response.user_email, 'user_email'),
      userName: requireString(response.user_name, 'user_name'),
      userFullname: requireString(response.user_fullname, 'user_fullname'),
      rolesByGroup: parseRoles(response.user_roles),
    };
  }

  async groups(sessionToken) {
    const response = await this.post('user/group', { session_token: requireString(sessionToken, 'sessionToken') });
    if (!Array.isArray(response.group) || response.group.length === 0) {
      throw new FoundationError('GROUP_MEMBERSHIP_MISSING', 'LEAF returned no groups');
    }
    return response.group.map((group) => ({
      leafGroupId: requireString(group.id_group, 'id_group'),
      groupName: requireString(group.group_name, 'group_name'),
      effectiveFrom: requireDate(group.group_user_join_date, 'group_user_join_date'),
      sourceUpdatedAt: group.source_updated_at ? requireDate(group.source_updated_at, 'source_updated_at') : undefined,
    }));
  }

  async resetToken(sessionToken) {
    const response = await this.post('user/reset-token', { session_token: requireString(sessionToken, 'sessionToken') });
    return requireString(response.session_token, 'session_token');
  }
}
