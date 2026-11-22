import {
  admissionSchema,
  capabilitiesSchema,
  createSchema,
  joinSchema,
  requestSchema,
  sessionIdSchema,
  parseEngineResponse,
  readEngineError,
} from './schema';

export type EngineConfiguration = { baseUrl: string; serviceKey: string; timeoutMs: number };
export type EngineRequest = {
  contract_version: '1';
  request_id: string;
  principal_ref: string;
  tenant_ref: string;
  context_ref: string;
  browser_origin: string;
  language: 'en';
};
export type EngineAdmission = {
  contract_version: '1';
  voice_session_id: string;
  request_id: string;
  state: 'prepared' | 'closed';
  expires_at: string;
  expired: boolean;
  media_ready: false;
  join_allowed: false;
};
export type EngineJoin = {
  contract_version: '1';
  voice_session_id: string;
  server_url: string;
  participant_token: string;
  participant_identity: string;
  room_name: string;
  agent_name: 'leaf-external-voice';
  token_ttl_seconds: number;
  topic: 'leaf.voice.v1';
  media_ready: false;
  join_allowed: true;
  state: 'connecting';
};
export type EngineCapabilities = {
  contract_version: '1';
  admission_available: true;
  external_answer_supported: true;
  media_ready: false;
  supported_languages: ['en'];
  session_ttl_seconds: number;
  media_join_available: boolean;
  status:
    | 'WORKER_HEALTHY_NOT_CALL_READY'
    | 'EXTERNAL_VOICE_RUNTIME_NOT_CONFIGURED'
    | 'INVALID_EXTERNAL_VOICE_RUNTIME_CONFIG'
    | 'EXTERNAL_VOICE_WORKER_UNAVAILABLE'
    | 'WRONG_EXTERNAL_VOICE_WORKER'
    | 'EXTERNAL_WORKER_VERSION_MISMATCH';
};
export interface EngineClient {
  status: (sessionId: string) => Promise<EngineAdmission>;
  create: (input: EngineRequest) => Promise<EngineAdmission & { admission_ticket: string }>;
  join: (sessionId: string) => Promise<EngineJoin>;
  capabilities: () => Promise<EngineCapabilities>;
  close: (sessionId: string) => Promise<EngineAdmission>;
}

/** Server-only transport. Callers must authorize context before using this client. */
export function createEngineTransport(
  configuration: EngineConfiguration,
): (path: string, method: 'GET' | 'POST', body?: string) => Promise<Response> {
  configuration = Object.freeze({ ...configuration });
  const base = new URL(configuration.baseUrl);
  const loopback = base.hostname === '127.0.0.1' || base.hostname === '[::1]';
  if (
    (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) ||
    base.username ||
    base.password ||
    base.search ||
    base.hash ||
    base.pathname !== '/' ||
    !configuration.serviceKey.trim() ||
    /\s/.test(configuration.serviceKey) ||
    !Number.isInteger(configuration.timeoutMs) ||
    configuration.timeoutMs < 1 ||
    configuration.timeoutMs > 30000
  ) {
    throw new Error('VOICE_ENGINE_CONFIGURATION_INVALID');
  }

  const request = async (
    path: string,
    method: 'GET' | 'POST',
    body?: string,
  ): Promise<Response> => {
    const response = await fetch(new URL(path, base), {
      method,
      redirect: 'error',
      headers: {
        Authorization: `Bearer ${configuration.serviceKey}`,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body,
      signal: AbortSignal.timeout(configuration.timeoutMs),
    });
    if (!response.ok) {
      throw await readEngineError(response);
    }
    return response;
  };

  return request;
}

export function createEngineClient(configuration: EngineConfiguration): EngineClient {
  const request = createEngineTransport(configuration);
  return {
    status: (sessionId: string) => {
      if (!sessionIdSchema.safeParse(sessionId).success)
        throw new Error('VOICE_SESSION_ID_INVALID');
      return request(`/api/v1/sessions/${sessionId}`, 'GET').then(async (response) => {
        const admission = await parseEngineResponse(response, admissionSchema, 200);
        if (admission.voice_session_id !== sessionId)
          throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
        return admission;
      });
    },
    create: async (input: EngineRequest) => {
      const parsed = requestSchema.safeParse(input);
      if (!parsed.success) throw new Error('VOICE_ADMISSION_REQUEST_INVALID');
      const body = JSON.stringify(parsed.data);
      if (Buffer.byteLength(body, 'utf8') > 4096)
        throw new Error('VOICE_ADMISSION_REQUEST_INVALID');
      const admission = await parseEngineResponse(
        await request('/api/v1/sessions', 'POST', body),
        createSchema,
        201,
      );
      if (admission.request_id !== parsed.data.request_id)
        throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
      return admission;
    },
    join: (sessionId: string) => {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sessionId))
        throw new Error('VOICE_SESSION_ID_INVALID');
      return request(`/api/v1/sessions/${sessionId}/join`, 'POST').then(async (response) => {
        const grant = await parseEngineResponse(response, joinSchema, 200);
        if (grant.voice_session_id !== sessionId)
          throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
        return grant;
      });
    },
    capabilities: async () =>
      parseEngineResponse(await request('/api/v1/capabilities', 'GET'), capabilitiesSchema, 200),
    close: (sessionId: string) => {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(sessionId)) {
        throw new Error('VOICE_SESSION_ID_INVALID');
      }
      return request(`/api/v1/sessions/${sessionId}/close`, 'POST').then(async (response) => {
        const admission = await parseEngineResponse(response, admissionSchema, 200);
        if (admission.voice_session_id !== sessionId || admission.state !== 'closed') {
          throw new Error('VOICE_ENGINE_RESPONSE_BINDING_INVALID');
        }
        return admission;
      });
    },
  };
}
