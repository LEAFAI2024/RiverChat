import { createHmac, randomUUID } from 'node:crypto';

type Fetch = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

type OpenIMEnvelope<T> = {
  errCode: number;
  data?: T;
};

type AdminToken = { token: string; expireTimeSeconds: number };
type UserToken = { token: string; expireTimeSeconds: number };
const FORCE_LOGOUT_PLATFORMS = new Set<number>([1, 2, 3, 4, 5, 6, 7, 8, 9, 11, 12]);

export type OpenIMClientConfig = {
  apiUrl: string;
  apiAddr: string;
  wsAddr: string;
  adminUserId: string;
  secret: string;
  timeoutMs: number;
};

export type OpenIMGroup = { groupID: string; groupName: string };
export type OpenIMSentMessage = {
  serverMsgID: string;
  clientMsgID: string;
  sendTime: number;
};

export type OpenIMClient = {
  apiAddr: string;
  wsAddr: string;
  ensureUser(input: { userID: string; nickname: string; faceURL: string }): Promise<void>;
  issueUserToken(userID: string, platformID?: 5 | 7): Promise<UserToken>;
  /** Sends a one-way direct text message. Success means OpenIM accepted it, not that it was read. */
  sendTextMessage?(input: {
    sendID: string;
    recvID: string;
    clientMsgID: string;
    text: string;
  }): Promise<OpenIMSentMessage>;
  /** Caller must resolve the user's authorized identity. Acceptance does not prove all gateways closed;
   * a transport failure can also leave the outcome unknown. */
  requestForceLogout(input: { userID: string; platformID: number }): Promise<void>;
  ensureGroup(input: {
    groupID: string;
    groupName: string;
    ownerUserID: string;
  }): Promise<OpenIMGroup>;
  inviteGroupMembers(input: { groupID: string; userIDs: string[] }): Promise<void>;
  /** Read-only observation. False means no matching row; it does not prove the group exists,
   * prior requests cannot still complete, membership was revoked, or access is authorized. */
  getGroupMember?(input: { groupID: string; userID: string }): Promise<boolean>;
  /** One remote removal request only. Success does not fence in-flight invites or revoke local
   * authority. A thrown error can mean it was accepted; never auto-retry. */
  requestRemoveGroupMember?(input: { groupID: string; userID: string }): Promise<void>;
};

export class OpenIMError extends Error {
  readonly requestStage?: 'transport' | 'http' | 'upstream';
  readonly httpStatus?: number;

  constructor(
    readonly code:
      | 'OPENIM_CONFIGURATION_INVALID'
      | 'OPENIM_REQUEST_FAILED'
      | 'OPENIM_RESPONSE_INVALID'
      | 'OPENIM_IDENTITY_NOT_FOUND'
      | 'OPENIM_USER_ID_COLLISION'
      | 'OPENIM_RESOURCE_COLLISION',
    readonly upstreamCode?: number,
    requestFailure?: { stage: 'transport' | 'http' | 'upstream'; httpStatus?: number },
  ) {
    super(code);
    this.name = 'OpenIMError';
    this.requestStage = requestFailure?.stage;
    this.httpStatus = requestFailure?.httpStatus;
  }
}

/** Safe OpenIM diagnostics for internal logs; never includes response bodies or request data. */
export function getSafeOpenIMErrorMetadata(error: unknown):
  | {
      code: OpenIMError['code'];
      requestStage?: 'transport' | 'http' | 'upstream';
      httpStatus?: number;
      upstreamCode?: number;
    }
  | undefined {
  if (!(error instanceof OpenIMError)) return undefined;
  return {
    code: error.code,
    ...(error.requestStage && { requestStage: error.requestStage }),
    ...(Number.isInteger(error.httpStatus) && { httpStatus: error.httpStatus }),
    ...(Number.isSafeInteger(error.upstreamCode) && { upstreamCode: error.upstreamCode }),
  };
}

/** Logs a classified OpenIM failure without exposing response or request contents. */
export function logOpenIMFailure(
  logger: { error: (message: string, metadata: unknown) => void },
  message: string,
  error: unknown,
): void {
  const metadata = getSafeOpenIMErrorMetadata(error);
  logger.error(message, metadata ? { openIMFailure: metadata } : error);
}

export function createOpenIMClient(
  config: OpenIMClientConfig,
  fetchImpl: Fetch = fetch,
): OpenIMClient {
  let cachedAdminToken: { token: string; expiresAt: number } | undefined;
  let adminTokenRequest: Promise<string> | undefined;

  function validateConfig(): void {
    let apiUrl: URL;
    let apiAddr: URL;
    let wsAddr: URL;
    try {
      apiUrl = new URL(config.apiUrl);
      apiAddr = new URL(config.apiAddr);
      wsAddr = new URL(config.wsAddr);
    } catch {
      throw new OpenIMError('OPENIM_CONFIGURATION_INVALID');
    }
    if (
      !['http:', 'https:'].includes(apiUrl.protocol) ||
      !['http:', 'https:'].includes(apiAddr.protocol) ||
      !['ws:', 'wss:'].includes(wsAddr.protocol) ||
      !config.adminUserId.trim() ||
      !config.secret.trim() ||
      !Number.isInteger(config.timeoutMs) ||
      config.timeoutMs < 1 ||
      config.timeoutMs > 60_000
    ) {
      throw new OpenIMError('OPENIM_CONFIGURATION_INVALID');
    }
  }

  async function request<T>(path: string, body: unknown, token?: string): Promise<T> {
    validateConfig();
    const operationID = randomUUID();
    let response: Response;
    try {
      response = await fetchImpl(new URL(path, `${config.apiUrl.replace(/\/$/, '')}/`), {
        method: 'POST',
        headers: {
          'content-type': 'application/json; charset=utf-8',
          operationID,
          ...(token ? { token } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(config.timeoutMs),
      });
    } catch {
      throw new OpenIMError('OPENIM_REQUEST_FAILED', undefined, { stage: 'transport' });
    }
    if (!response.ok) {
      throw new OpenIMError('OPENIM_REQUEST_FAILED', undefined, {
        stage: 'http',
        httpStatus: response.status,
      });
    }
    let envelope: OpenIMEnvelope<T>;
    try {
      envelope = (await response.json()) as OpenIMEnvelope<T>;
    } catch {
      throw new OpenIMError('OPENIM_RESPONSE_INVALID');
    }
    if (!envelope || !Number.isInteger(envelope.errCode)) {
      throw new OpenIMError('OPENIM_RESPONSE_INVALID');
    }
    if (envelope.errCode !== 0) {
      throw new OpenIMError('OPENIM_REQUEST_FAILED', envelope.errCode, { stage: 'upstream' });
    }
    return envelope.data as T;
  }

  async function getAdminToken(): Promise<string> {
    if (cachedAdminToken && cachedAdminToken.expiresAt > Date.now() + 30_000) {
      return cachedAdminToken.token;
    }
    if (adminTokenRequest) {
      return adminTokenRequest;
    }
    adminTokenRequest = (async () => {
      const tokenData = await request<AdminToken>('auth/get_admin_token', {
        secret: config.secret,
        userID: config.adminUserId,
      });
      if (
        !tokenData ||
        typeof tokenData.token !== 'string' ||
        tokenData.token.length === 0 ||
        !Number.isInteger(tokenData.expireTimeSeconds) ||
        tokenData.expireTimeSeconds <= 0
      ) {
        throw new OpenIMError('OPENIM_RESPONSE_INVALID');
      }
      cachedAdminToken = {
        token: tokenData.token,
        expiresAt: Date.now() + tokenData.expireTimeSeconds * 1000,
      };
      return tokenData.token;
    })();
    try {
      return await adminTokenRequest;
    } finally {
      adminTokenRequest = undefined;
    }
  }

  async function ensureUser(input: {
    userID: string;
    nickname: string;
    faceURL: string;
  }): Promise<void> {
    const adminToken = await getAdminToken();
    const identityProof = `riverchat:v1:${createHmac('sha256', config.secret)
      .update(input.userID)
      .digest('hex')}`;
    try {
      const result = await request<{
        usersInfo: Array<{ userID: string; ex?: string }> | null;
      }>('user/get_users_info', { userIDs: [input.userID] }, adminToken);
      if (result?.usersInfo !== null && !Array.isArray(result?.usersInfo)) {
        throw new OpenIMError('OPENIM_RESPONSE_INVALID');
      }
      const existing = result.usersInfo?.find((user) => user.userID === input.userID);
      if (existing) {
        if (existing.ex !== identityProof) {
          throw new OpenIMError('OPENIM_USER_ID_COLLISION');
        }
        return;
      }
    } catch (error) {
      if (
        !(error instanceof OpenIMError) ||
        error.code !== 'OPENIM_REQUEST_FAILED' ||
        error.upstreamCode !== 1004
      ) {
        throw error;
      }
      // OpenIM's documented not-found code means this identity needs registration.
    }

    try {
      await request(
        'user/user_register',
        {
          users: [
            {
              userID: input.userID,
              nickname: input.nickname,
              faceURL: input.faceURL,
              ex: identityProof,
            },
          ],
        },
        adminToken,
      );
    } catch (error) {
      if (error instanceof OpenIMError && error.code === 'OPENIM_REQUEST_FAILED') {
        // Reconcile a concurrent or previously completed registration before reporting failure.
        const result = await request<{
          usersInfo: Array<{ userID: string; ex?: string }> | null;
        }>('user/get_users_info', { userIDs: [input.userID] }, adminToken);
        if (result?.usersInfo !== null && !Array.isArray(result?.usersInfo)) {
          throw new OpenIMError('OPENIM_RESPONSE_INVALID');
        }
        const existing = result.usersInfo?.find((user) => user.userID === input.userID);
        if (existing?.ex === identityProof) {
          return;
        }
        if (existing) {
          throw new OpenIMError('OPENIM_USER_ID_COLLISION');
        }
        throw error;
      }
      throw error;
    }
  }

  async function issueUserToken(userID: string, platformID: 5 | 7 = 5): Promise<UserToken> {
    if (platformID !== 5 && platformID !== 7) throw new OpenIMError('OPENIM_CONFIGURATION_INVALID');
    const tokenData = await request<UserToken>(
      'auth/get_user_token',
      { platformID, userID },
      await getAdminToken(),
    );
    if (
      !tokenData ||
      typeof tokenData.token !== 'string' ||
      tokenData.token.length === 0 ||
      !Number.isInteger(tokenData.expireTimeSeconds) ||
      tokenData.expireTimeSeconds <= 0
    ) {
      throw new OpenIMError('OPENIM_RESPONSE_INVALID');
    }
    return tokenData;
  }

  async function sendTextMessage(input: {
    sendID: string;
    recvID: string;
    clientMsgID: string;
    text: string;
  }): Promise<OpenIMSentMessage> {
    if (
      !input.sendID.trim() ||
      !input.recvID.trim() ||
      input.sendID === input.recvID ||
      !input.clientMsgID.trim() ||
      !input.text.trim() ||
      Buffer.byteLength(input.text, 'utf8') > 4096
    ) {
      throw new OpenIMError('OPENIM_CONFIGURATION_INVALID');
    }
    const result = await request<Pick<OpenIMSentMessage, 'serverMsgID' | 'sendTime'>>(
      'msg/send_msg',
      {
        sendID: input.sendID,
        recvID: input.recvID,
        groupID: '',
        clientMsgID: input.clientMsgID,
        ex: `riverchat-dm:${input.clientMsgID}`,
        sessionType: 1,
        contentType: 101,
        content: { content: input.text },
      },
      await getAdminToken(),
    );
    if (
      !result ||
      typeof result.serverMsgID !== 'string' ||
      !result.serverMsgID ||
      !Number.isSafeInteger(result.sendTime)
    ) {
      throw new OpenIMError('OPENIM_RESPONSE_INVALID');
    }
    return { ...result, clientMsgID: input.clientMsgID };
  }

  async function requestForceLogout(input: { userID: string; platformID: number }): Promise<void> {
    if (
      !/^(?:[a-f\d]{24}|rc_[a-f\d]{32})$/i.test(input.userID) ||
      !FORCE_LOGOUT_PLATFORMS.has(input.platformID)
    ) {
      throw new OpenIMError('OPENIM_CONFIGURATION_INVALID');
    }
    const adminToken = await getAdminToken();
    const result = await request<{ usersInfo: Array<{ userID: string; ex?: string }> | null }>(
      'user/get_users_info',
      { userIDs: [input.userID] },
      adminToken,
    );
    if (result?.usersInfo !== null && !Array.isArray(result?.usersInfo)) {
      throw new OpenIMError('OPENIM_RESPONSE_INVALID');
    }
    const existing = result.usersInfo?.find((user) => user.userID === input.userID);
    if (!existing) throw new OpenIMError('OPENIM_IDENTITY_NOT_FOUND');
    const proof = `riverchat:v1:${createHmac('sha256', config.secret)
      .update(input.userID)
      .digest('hex')}`;
    if (existing.ex !== proof) throw new OpenIMError('OPENIM_USER_ID_COLLISION');
    await request('auth/force_logout', input, adminToken);
  }

  async function ensureGroup(input: {
    groupID: string;
    groupName: string;
    ownerUserID: string;
  }): Promise<OpenIMGroup> {
    const adminToken = await getAdminToken();
    const identityProof = `riverchat-room:v1:${createHmac('sha256', config.secret)
      .update(input.groupID)
      .digest('hex')}`;
    try {
      const result = await request<{
        groupInfos: Array<{ groupID: string; groupName: string; ex?: string }> | null;
      }>('group/get_groups_info', { groupIDs: [input.groupID] }, adminToken);
      if (result?.groupInfos !== null && !Array.isArray(result?.groupInfos)) {
        throw new OpenIMError('OPENIM_RESPONSE_INVALID');
      }
      const existing = result.groupInfos?.find((group) => group.groupID === input.groupID);
      if (existing) {
        if (existing.ex !== identityProof || existing.groupName !== input.groupName) {
          throw new OpenIMError('OPENIM_RESOURCE_COLLISION');
        }
        return { groupID: existing.groupID, groupName: existing.groupName };
      }
    } catch (error) {
      if (
        !(error instanceof OpenIMError) ||
        error.code !== 'OPENIM_REQUEST_FAILED' ||
        error.upstreamCode !== 1004
      ) {
        throw error;
      }
    }

    const body = {
      ownerUserID: input.ownerUserID,
      memberUserIDs: [],
      groupInfo: {
        groupID: input.groupID,
        groupName: input.groupName,
        ex: identityProof,
        groupType: 2,
        needVerification: 0,
        lookMemberInfo: 0,
        applyMemberFriend: 0,
      },
      sendMessage: false,
    };
    try {
      const result = await request<{
        groupInfo?: { groupID: string; groupName: string };
      }>('group/create_group', body, adminToken);
      if (result?.groupInfo?.groupID !== input.groupID) {
        throw new OpenIMError('OPENIM_RESPONSE_INVALID');
      }
      return result.groupInfo;
    } catch (error) {
      if (!(error instanceof OpenIMError) || error.code !== 'OPENIM_REQUEST_FAILED') {
        throw error;
      }
      const result = await request<{
        groupInfos: Array<{ groupID: string; groupName: string; ex?: string }> | null;
      }>('group/get_groups_info', { groupIDs: [input.groupID] }, adminToken);
      if (result?.groupInfos !== null && !Array.isArray(result?.groupInfos)) {
        throw new OpenIMError('OPENIM_RESPONSE_INVALID');
      }
      const existing = result.groupInfos?.find((group) => group.groupID === input.groupID);
      if (existing?.ex === identityProof && existing.groupName === input.groupName) {
        return { groupID: existing.groupID, groupName: existing.groupName };
      }
      if (existing) {
        throw new OpenIMError('OPENIM_RESOURCE_COLLISION');
      }
      throw error;
    }
  }

  async function lookupGroupMembers(input: {
    groupID: string;
    userIDs: string[];
  }): Promise<Set<string>> {
    if (
      typeof input.groupID !== 'string' ||
      !input.groupID.trim() ||
      !Array.isArray(input.userIDs) ||
      input.userIDs.length === 0 ||
      input.userIDs.length > 1000 ||
      input.userIDs.some((userID) => typeof userID !== 'string' || !userID.trim()) ||
      new Set(input.userIDs).size !== input.userIDs.length
    ) {
      throw new OpenIMError('OPENIM_CONFIGURATION_INVALID');
    }
    const adminToken = await getAdminToken();
    const result = await request<{ members: Array<{ userID: string }> | null }>(
      'group/get_group_members_info',
      { groupID: input.groupID, userIDs: input.userIDs },
      adminToken,
    );
    if (result?.members !== null && !Array.isArray(result?.members)) {
      throw new OpenIMError('OPENIM_RESPONSE_INVALID');
    }
    const returned = result.members ?? [];
    if (
      returned.some(
        (member) =>
          !member || typeof member.userID !== 'string' || !input.userIDs.includes(member.userID),
      ) ||
      new Set(returned.map((member) => member.userID)).size !== returned.length
    ) {
      throw new OpenIMError('OPENIM_RESPONSE_INVALID');
    }
    const currentUserIDs = new Set(returned.map((member) => member.userID));
    return currentUserIDs;
  }

  async function getGroupMember(input: { groupID: string; userID: string }): Promise<boolean> {
    const current = await lookupGroupMembers({ groupID: input.groupID, userIDs: [input.userID] });
    return current.has(input.userID);
  }

  async function requestRemoveGroupMember(input: {
    groupID: string;
    userID: string;
  }): Promise<void> {
    if (
      typeof input.groupID !== 'string' ||
      !input.groupID.trim() ||
      typeof input.userID !== 'string' ||
      !input.userID.trim()
    )
      throw new OpenIMError('OPENIM_CONFIGURATION_INVALID');
    const token = await getAdminToken();
    await request(
      'group/kick_group',
      {
        groupID: input.groupID,
        kickedUserIDs: [input.userID],
        reason: 'Membership removal requested',
      },
      token,
    );
  }

  async function inviteGroupMembers(input: { groupID: string; userIDs: string[] }): Promise<void> {
    const currentUserIDs = await lookupGroupMembers(input);
    const missingUserIDs = input.userIDs.filter((userID) => !currentUserIDs.has(userID));
    if (missingUserIDs.length === 0) {
      return;
    }
    await request(
      'group/invite_user_to_group',
      {
        groupID: input.groupID,
        invitedUserIDs: missingUserIDs,
        sendMessage: true,
      },
      await getAdminToken(),
    );
  }

  return {
    apiAddr: config.apiAddr,
    wsAddr: config.wsAddr,
    ensureUser,
    issueUserToken,
    sendTextMessage,
    requestForceLogout,
    ensureGroup,
    inviteGroupMembers,
    getGroupMember,
    requestRemoveGroupMember,
  };
}
