import { classifySocialAgentSendError } from './errors';

function axiosError(response?: { status: number; data?: unknown }) {
  return Object.assign(new Error('PRIVATE_ERROR_MESSAGE'), {
    isAxiosError: true,
    ...(response ? { response } : {}),
  });
}

describe('classifySocialAgentSendError', () => {
  it('keeps a valid status and an approved Social error code', () => {
    expect(
      classifySocialAgentSendError(
        axiosError({
          status: 403,
          data: { error: 'HUB_AGENT_SEND_UNAUTHORIZED', message: 'PRIVATE_RESPONSE_BODY' },
        }),
      ),
    ).toEqual({ kind: 'http', status: 403, code: 'HUB_AGENT_SEND_UNAUTHORIZED' });
  });

  it('drops arbitrary server codes and response content', () => {
    expect(
      classifySocialAgentSendError(
        axiosError({ status: 503, data: { error: 'PRIVATE_CODE', message: 'PRIVATE_BODY' } }),
      ),
    ).toEqual({ kind: 'http', status: 503 });
  });

  it('classifies an Axios failure without a response as a network error', () => {
    expect(classifySocialAgentSendError(axiosError())).toEqual({ kind: 'network' });
  });

  it('rejects invalid statuses and non-Axios errors without exposing their messages', () => {
    expect(classifySocialAgentSendError(axiosError({ status: 700 }))).toEqual({ kind: 'unknown' });
    expect(classifySocialAgentSendError(new Error('PRIVATE_ERROR_MESSAGE'))).toEqual({
      kind: 'unknown',
    });
  });
});
