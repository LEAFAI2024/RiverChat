import { createHmac } from 'node:crypto';
import type { OpenIMClientConfig } from './openim';
import {
  createOpenIMClient,
  getSafeOpenIMErrorMetadata,
  logOpenIMFailure,
  OpenIMError,
} from './openim';

const config: OpenIMClientConfig = {
  apiUrl: 'http://openim.test/api',
  apiAddr: 'https://chat.test/api',
  wsAddr: 'wss://chat.test/msg_gateway',
  adminUserId: 'imAdmin',
  secret: 'server-secret',
  timeoutMs: 1_000,
};

function response<T>(body: T, ok = true): Response {
  return { ok, json: async () => body } as Response;
}

describe('OpenIM platform API client', () => {
  it.each([
    {
      stage: 'transport' as const,
      sendResponse: () => Promise.reject(new Error('private response detail')),
      metadata: { code: 'OPENIM_REQUEST_FAILED', requestStage: 'transport' },
    },
    {
      stage: 'http' as const,
      sendResponse: () => Promise.resolve({ ok: false, status: 502 } as Response),
      metadata: { code: 'OPENIM_REQUEST_FAILED', requestStage: 'http', httpStatus: 502 },
    },
    {
      stage: 'upstream' as const,
      sendResponse: () => Promise.resolve(response({ errCode: 1004 })),
      metadata: { code: 'OPENIM_REQUEST_FAILED', requestStage: 'upstream', upstreamCode: 1004 },
    },
  ])(
    'classifies safe request diagnostics for $stage failures',
    async ({ sendResponse, metadata }) => {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          response({ errCode: 0, data: { token: 'fixture-admin-token', expireTimeSeconds: 3600 } }),
        )
        .mockImplementationOnce(sendResponse);
      let caught: unknown;
      try {
        await createOpenIMClient(config, fetchImpl).sendTextMessage!({
          sendID: `rc_${'a'.repeat(32)}`,
          recvID: `rc_${'b'.repeat(32)}`,
          clientMsgID: '47d66fb3-78ad-4582-bbc6-0c1f427d0240',
          text: 'fixture only',
        });
      } catch (error) {
        caught = error;
      }
      expect(getSafeOpenIMErrorMetadata(caught)).toEqual(metadata);
      expect(JSON.stringify(getSafeOpenIMErrorMetadata(caught))).not.toContain(
        'private response detail',
      );
    },
  );

  it('logs the safe OpenIM failure fields without logging request details', () => {
    const logger = { error: jest.fn() };
    logOpenIMFailure(
      logger,
      'Agent message delivery failed',
      new OpenIMError('OPENIM_REQUEST_FAILED', 1004, { stage: 'upstream' }),
    );

    expect(logger.error).toHaveBeenCalledWith('Agent message delivery failed', {
      openIMFailure: {
        code: 'OPENIM_REQUEST_FAILED',
        requestStage: 'upstream',
        upstreamCode: 1004,
      },
    });
  });

  it('sends a direct OpenIM text message once as a one-way message', async () => {
    const sendID = `rc_${'a'.repeat(32)}`;
    const recvID = `rc_${'b'.repeat(32)}`;
    const clientMsgID = '47d66fb3-78ad-4582-bbc6-0c1f427d0240';
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { serverMsgID: 'server-1', sendTime: 1_700_000_000_000 },
        }),
      );

    await expect(
      createOpenIMClient(config, fetchImpl).sendTextMessage!({
        sendID,
        recvID,
        clientMsgID,
        text: 'hello',
      }),
    ).resolves.toEqual({
      serverMsgID: 'server-1',
      clientMsgID,
      sendTime: 1_700_000_000_000,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(new URL(String(fetchImpl.mock.calls[1]?.[0])).pathname).toBe('/api/msg/send_msg');
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      headers: expect.objectContaining({
        token: 'admin-token',
        operationID: expect.any(String),
      }),
      body: JSON.stringify({
        sendID,
        recvID,
        groupID: '',
        clientMsgID,
        ex: `riverchat-dm:${clientMsgID}`,
        sessionType: 1,
        contentType: 101,
        content: { content: 'hello' },
      }),
    });
  });

  it('keeps the request client ID when OpenIM returns a different echo', async () => {
    const clientMsgID = '47d66fb3-78ad-4582-bbc6-0c1f427d0240';
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'fixture-admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: {
            serverMsgID: 'fixture-server-id',
            clientMsgID: 'different-provider-echo',
            sendTime: 1_700_000_000_000,
          },
        }),
      );
    await expect(
      createOpenIMClient(config, fetchImpl).sendTextMessage!({
        sendID: `rc_${'a'.repeat(32)}`,
        recvID: `rc_${'b'.repeat(32)}`,
        clientMsgID,
        text: 'fixture only',
      }),
    ).resolves.toEqual({
      serverMsgID: 'fixture-server-id',
      clientMsgID,
      sendTime: 1_700_000_000_000,
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it.each([
    { errCode: 1, data: { serverMsgID: 'fixture-server-id', sendTime: 1_700_000_000_000 } },
    { errCode: 0, data: { sendTime: 1_700_000_000_000 } },
    { errCode: 0, data: { serverMsgID: 'fixture-server-id', sendTime: 1.5 } },
  ])('rejects an unaccepted or malformed direct-message acknowledgement %#', async (ack) => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'fixture-admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(response(ack));
    await expect(
      createOpenIMClient(config, fetchImpl).sendTextMessage!({
        sendID: `rc_${'a'.repeat(32)}`,
        recvID: `rc_${'b'.repeat(32)}`,
        clientMsgID: '47d66fb3-78ad-4582-bbc6-0c1f427d0240',
        text: 'fixture only',
      }),
    ).rejects.toBeInstanceOf(OpenIMError);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('requests force logout only after verifying RiverChat ownership for the target platform', async () => {
    const userID = `rc_${'a'.repeat(32)}`;
    const proof = `riverchat:v1:${createHmac('sha256', config.secret).update(userID).digest('hex')}`;
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { usersInfo: [{ userID, ex: proof }] } }))
      .mockResolvedValueOnce(response({ errCode: 0 }));
    const client = createOpenIMClient(config, fetchImpl);

    await expect(client.requestForceLogout({ userID, platformID: 5 })).resolves.toBeUndefined();
    expect(new URL(String(fetchImpl.mock.calls[2]?.[0])).pathname).toBe('/api/auth/force_logout');
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      headers: expect.objectContaining({ token: 'admin-token', operationID: expect.any(String) }),
      body: JSON.stringify({ userID, platformID: 5 }),
    });
  });

  it('never requests force logout for unowned, absent, or invalid identities', async () => {
    const userID = `rc_${'a'.repeat(32)}`;
    for (const usersInfo of [[{ userID, ex: 'other-owner' }], null]) {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
        )
        .mockResolvedValueOnce(response({ errCode: 0, data: { usersInfo } }));
      const client = createOpenIMClient(config, fetchImpl);
      await expect(client.requestForceLogout({ userID, platformID: 5 })).rejects.toBeInstanceOf(
        OpenIMError,
      );
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
    const fetchImpl = jest.fn();
    const client = createOpenIMClient(config, fetchImpl);
    await expect(client.requestForceLogout({ userID, platformID: 10 })).rejects.toMatchObject({
      code: 'OPENIM_CONFIGURATION_INVALID',
    });
    await expect(client.requestForceLogout({ userID, platformID: 13 })).rejects.toMatchObject({
      code: 'OPENIM_CONFIGURATION_INVALID',
    });
    await expect(
      client.requestForceLogout({ userID: 'untrusted', platformID: 5 }),
    ).rejects.toMatchObject({
      code: 'OPENIM_CONFIGURATION_INVALID',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([11, 12])(
    'accepts pinned OpenIM client platform %s after ownership verification',
    async (platformID) => {
      const userID = `rc_${'d'.repeat(32)}`;
      const proof = `riverchat:v1:${createHmac('sha256', config.secret).update(userID).digest('hex')}`;
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
        )
        .mockResolvedValueOnce(
          response({ errCode: 0, data: { usersInfo: [{ userID, ex: proof }] } }),
        )
        .mockResolvedValueOnce(response({ errCode: 0 }));
      await createOpenIMClient(config, fetchImpl).requestForceLogout({ userID, platformID });
      expect(fetchImpl.mock.calls[2]?.[1].body).toBe(JSON.stringify({ userID, platformID }));
    },
  );

  it('propagates a force logout rejection without claiming revocation', async () => {
    const userID = `rc_${'b'.repeat(32)}`;
    const proof = `riverchat:v1:${createHmac('sha256', config.secret).update(userID).digest('hex')}`;
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { usersInfo: [{ userID, ex: proof }] } }))
      .mockResolvedValueOnce(response({ errCode: 1004 }));
    await expect(
      createOpenIMClient(config, fetchImpl).requestForceLogout({ userID, platformID: 5 }),
    ).rejects.toMatchObject({ code: 'OPENIM_REQUEST_FAILED', upstreamCode: 1004 });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('does not automatically retry an ambiguous force logout transport failure', async () => {
    const userID = `rc_${'c'.repeat(32)}`;
    const proof = `riverchat:v1:${createHmac('sha256', config.secret).update(userID).digest('hex')}`;
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { usersInfo: [{ userID, ex: proof }] } }))
      .mockRejectedValueOnce(new Error('network diagnostic with secret'));
    await expect(
      createOpenIMClient(config, fetchImpl).requestForceLogout({ userID, platformID: 5 }),
    ).rejects.toMatchObject({ code: 'OPENIM_REQUEST_FAILED', message: 'OPENIM_REQUEST_FAILED' });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('uses web tokens by default and Linux tokens for Agent receivers', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'web', expireTimeSeconds: 600 } }),
      )
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'linux', expireTimeSeconds: 600 } }),
      );
    const client = createOpenIMClient(config, fetchImpl);
    await client.issueUserToken('web-user');
    await client.issueUserToken('agent-user', 7);
    expect(JSON.parse(String(fetchImpl.mock.calls[1]?.[1]?.body))).toEqual({
      platformID: 5,
      userID: 'web-user',
    });
    expect(JSON.parse(String(fetchImpl.mock.calls[2]?.[1]?.body))).toEqual({
      platformID: 7,
      userID: 'agent-user',
    });
  });

  it('registers only when the user is absent, then issues a user token', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(response({ errCode: 1004 }))
      .mockResolvedValueOnce(response({ errCode: 0 }))
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'user-token', expireTimeSeconds: 600 },
        }),
      );
    const client = createOpenIMClient(config, fetchImpl);

    await client.ensureUser({
      userID: 'rc_user',
      nickname: 'River User',
      faceURL: '',
    });
    const issued = await client.issueUserToken('rc_user');

    expect(issued).toEqual({ token: 'user-token', expireTimeSeconds: 600 });
    expect(fetchImpl).toHaveBeenCalledTimes(4);
    expect(fetchImpl.mock.calls.map(([url]) => new URL(String(url)).pathname)).toEqual([
      '/api/auth/get_admin_token',
      '/api/user/get_users_info',
      '/api/user/user_register',
      '/api/auth/get_user_token',
    ]);
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      headers: expect.objectContaining({
        token: 'admin-token',
        operationID: expect.any(String),
      }),
      body: JSON.stringify({
        users: [
          {
            userID: 'rc_user',
            nickname: 'River User',
            faceURL: '',
            ex: `riverchat:v1:${createHmac('sha256', config.secret).update('rc_user').digest('hex')}`,
          },
        ],
      }),
    });
  });

  it('registers a new user when OpenIM returns null usersInfo for a successful lookup', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { usersInfo: null } }))
      .mockResolvedValueOnce(response({ errCode: 0 }));
    const client = createOpenIMClient(config, fetchImpl);

    await expect(
      client.ensureUser({ userID: 'rc_user', nickname: 'River User', faceURL: '' }),
    ).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(new URL(String(fetchImpl.mock.calls[2]?.[0])).pathname).toBe('/api/user/user_register');
  });

  it('does not treat a non not-found lookup failure as an absent user', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(response({ errCode: 5000 }));
    const client = createOpenIMClient(config, fetchImpl);

    await expect(
      client.ensureUser({
        userID: 'rc_user',
        nickname: 'River User',
        faceURL: '',
      }),
    ).rejects.toMatchObject({ code: 'OPENIM_REQUEST_FAILED' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('refuses a pre-existing OpenIM ID without the matching RiverChat ownership proof', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { usersInfo: [{ userID: 'rc_user', ex: 'other-owner' }] },
        }),
      );
    const client = createOpenIMClient(config, fetchImpl);

    await expect(
      client.ensureUser({
        userID: 'rc_user',
        nickname: 'River User',
        faceURL: '',
      }),
    ).rejects.toMatchObject({ code: 'OPENIM_USER_ID_COLLISION' });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('reconciles an already-created OpenIM user after a registration error', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(response({ errCode: 1004 }))
      .mockResolvedValueOnce(response({ errCode: 4001 }))
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: {
            usersInfo: [
              {
                userID: 'rc_user',
                ex: `riverchat:v1:${createHmac('sha256', config.secret).update('rc_user').digest('hex')}`,
              },
            ],
          },
        }),
      );
    const client = createOpenIMClient(config, fetchImpl);

    await expect(
      client.ensureUser({
        userID: 'rc_user',
        nickname: 'River User',
        faceURL: '',
      }),
    ).resolves.toBeUndefined();
    expect(fetchImpl).toHaveBeenCalledTimes(4);
  });

  it('does not return successful credentials from malformed OpenIM responses', async () => {
    const fetchImpl = jest.fn().mockResolvedValue(response({ errCode: 0, data: { token: '' } }));
    const client = createOpenIMClient(config, fetchImpl);

    await expect(client.issueUserToken('rc_user')).rejects.toBeInstanceOf(OpenIMError);
    await expect(client.issueUserToken('rc_user')).rejects.toMatchObject({
      code: 'OPENIM_RESPONSE_INVALID',
    });
  });

  it('creates a working group without sending a creation message', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(response({ errCode: 1004 }))
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { groupInfo: { groupID: 'rcg_room', groupName: 'Room' } },
        }),
      );
    const client = createOpenIMClient(config, fetchImpl);

    await expect(
      client.ensureGroup({
        groupID: 'rcg_room',
        groupName: 'Room',
        ownerUserID: 'rc_owner',
      }),
    ).resolves.toEqual({ groupID: 'rcg_room', groupName: 'Room' });
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      body: expect.stringContaining('"groupType":2'),
    });
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      body: expect.stringContaining('"sendMessage":false'),
    });
  });

  it('creates a group when OpenIM returns null groupInfos for a successful lookup', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { groupInfos: null } }))
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { groupInfo: { groupID: 'rcg_room', groupName: 'Room' } },
        }),
      );
    const client = createOpenIMClient(config, fetchImpl);

    await expect(
      client.ensureGroup({ groupID: 'rcg_room', groupName: 'Room', ownerUserID: 'rc_owner' }),
    ).resolves.toEqual({ groupID: 'rcg_room', groupName: 'Room' });
    expect(fetchImpl).toHaveBeenCalledTimes(3);
  });

  it('invites only users missing from the OpenIM group on retries', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { token: 'admin-token', expireTimeSeconds: 3600 },
        }),
      )
      .mockResolvedValueOnce(
        response({
          errCode: 0,
          data: { members: [{ userID: 'rc_existing' }] },
        }),
      )
      .mockResolvedValueOnce(response({ errCode: 0 }));
    const client = createOpenIMClient(config, fetchImpl);

    await client.inviteGroupMembers({
      groupID: 'rcg_room',
      userIDs: ['rc_existing', 'rc_new'],
    });
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      body: JSON.stringify({
        groupID: 'rcg_room',
        invitedUserIDs: ['rc_new'],
        sendMessage: true,
      }),
    });
  });
  it('reads exact remote Agent membership without inviting or granting access', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { members: [{ userID: 'im_agent_a' }] } }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { members: null } }));
    const client = createOpenIMClient(config, fetchImpl);
    await expect(client.getGroupMember!({ groupID: 'group', userID: 'im_agent_a' })).resolves.toBe(
      true,
    );
    await expect(client.getGroupMember!({ groupID: 'group', userID: 'im_agent_b' })).resolves.toBe(
      false,
    );
    expect(fetchImpl).toHaveBeenCalledTimes(3);
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({ groupID: 'group', userIDs: ['im_agent_a'] }),
    });
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      body: JSON.stringify({ groupID: 'group', userIDs: ['im_agent_b'] }),
    });
  });
  it('does not interpret failed or malformed remote membership as absence', async () => {
    for (const lookup of [
      response({ errCode: 0, data: {} }),
      response({ errCode: 1004 }),
      response({ errCode: 0, data: { members: [{ userID: 'other' }] } }),
      response({
        errCode: 0,
        data: { members: [{ userID: 'im_agent_a' }, { userID: 'im_agent_a' }] },
      }),
      new Error('timeout'),
    ]) {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
        );
      if (lookup instanceof Error) fetchImpl.mockRejectedValueOnce(lookup);
      else fetchImpl.mockResolvedValueOnce(lookup);
      await expect(
        createOpenIMClient(config, fetchImpl).getGroupMember!({
          groupID: 'group',
          userID: 'im_agent_a',
        }),
      ).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
  });
  it('requests one exact removal without automatic reissue', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(response({ errCode: 0 }));
    await createOpenIMClient(config, fetchImpl).requestRemoveGroupMember!({
      groupID: 'group',
      userID: 'im_agent_a',
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(fetchImpl.mock.calls[1]?.[1]).toMatchObject({
      body: JSON.stringify({
        groupID: 'group',
        kickedUserIDs: ['im_agent_a'],
        reason: 'Membership removal requested',
      }),
    });
  });
  it('does not retry a removal whose response times out', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockRejectedValueOnce(new Error('timeout'));
    await expect(
      createOpenIMClient(config, fetchImpl).requestRemoveGroupMember!({
        groupID: 'group',
        userID: 'im_agent_a',
      }),
    ).rejects.toThrow('OPENIM_REQUEST_FAILED');
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('does not send a removal if admin-token acquisition fails', async () => {
    for (const failure of [new Error('timeout'), response({ errCode: 1001 })]) {
      const fetchImpl = jest.fn();
      if (failure instanceof Error) fetchImpl.mockRejectedValueOnce(failure);
      else fetchImpl.mockResolvedValueOnce(failure);
      await expect(
        createOpenIMClient(config, fetchImpl).requestRemoveGroupMember!({
          groupID: 'group',
          userID: 'im_agent_a',
        }),
      ).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(1);
    }
  });
  it('does not retry a removal after a nonzero or malformed response', async () => {
    for (const failure of [response({ errCode: 1004 }), response({})]) {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
        )
        .mockResolvedValueOnce(failure);
      await expect(
        createOpenIMClient(config, fetchImpl).requestRemoveGroupMember!({
          groupID: 'group',
          userID: 'im_agent_a',
        }),
      ).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
  });
  it('invites a missing member when OpenIM returns null for an empty result', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { members: null } }))
      .mockResolvedValueOnce(response({ errCode: 0 }));
    const client = createOpenIMClient(config, fetchImpl);
    await client.inviteGroupMembers({ groupID: 'rcg_room', userIDs: ['rc_new'] });
    expect(fetchImpl.mock.calls[2]?.[1]).toMatchObject({
      body: JSON.stringify({ groupID: 'rcg_room', invitedUserIDs: ['rc_new'], sendMessage: true }),
    });
  });
  it('does not resend an invite when the subsequent lookup finds the member', async () => {
    const fetchImpl = jest
      .fn()
      .mockResolvedValueOnce(
        response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
      )
      .mockResolvedValueOnce(response({ errCode: 0, data: { members: [{ userID: 'rc_new' }] } }));
    await createOpenIMClient(config, fetchImpl).inviteGroupMembers({
      groupID: 'rcg_room',
      userIDs: ['rc_new'],
    });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });
  it('does not invite when a membership lookup is malformed or times out', async () => {
    for (const lookup of [
      response({ errCode: 0, data: {} }),
      response({ errCode: 1004 }),
      response({ errCode: 0, data: { members: [null] } }),
      response({ errCode: 0, data: { members: [{ userID: 'other' }] } }),
      response({ errCode: 0, data: { members: [{ userID: 'rc_new' }, { userID: 'rc_new' }] } }),
      new Error('timeout'),
    ]) {
      const fetchImpl = jest
        .fn()
        .mockResolvedValueOnce(
          response({ errCode: 0, data: { token: 'admin-token', expireTimeSeconds: 3600 } }),
        );
      if (lookup instanceof Error) fetchImpl.mockRejectedValueOnce(lookup);
      else fetchImpl.mockResolvedValueOnce(lookup);
      await expect(
        createOpenIMClient(config, fetchImpl).inviteGroupMembers({
          groupID: 'rcg_room',
          userIDs: ['rc_new'],
        }),
      ).rejects.toThrow();
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    }
  });
});
