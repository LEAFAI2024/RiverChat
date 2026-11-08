import { getPrivateEmailSourceDetail, isPrivateEmailOpenAISelection } from './private-email';
import { EModelEndpoint } from './schemas';
import { Time } from './config';
import request from './request';

jest.mock('./request', () => ({ __esModule: true, default: { post: jest.fn() } }));

const value = {
  data: {
    message: {
      uid: '42',
      subject: '會議',
      from: '',
      to: '',
      cc: '',
      date: '',
      size: null,
      flags: [],
    },
    body: 'Synthetic detail',
    bodyTruncated: false,
    bodyUnavailable: false,
    attachments: [],
    attachmentsTruncated: false,
  },
  source: { sourceId: 'email:v1:signed', sourceRevision: 'email-rev:v1:signed' },
};

it('uses the shared endpoint and passes cancellation with only the signed reference', async () => {
  const signal = new AbortController().signal;
  jest.mocked(request.post).mockResolvedValueOnce(value);
  await expect(
    getPrivateEmailSourceDetail({ handle: 'signed-reference' }, 'a'.repeat(24), signal),
  ).resolves.toEqual(value);
  expect(request.post).toHaveBeenLastCalledWith(
    '/api/auth/leaf/email/private/source-detail',
    { handle: 'signed-reference' },
    {
      signal,
      timeout: Time.THIRTY_SECONDS,
      headers: { 'X-Leaf-Private-Mailbox-Id': 'a'.repeat(24) },
    },
  );
});

it.each([{}, { ...value, data: { ...value.data, ownerUserId: 'injected' } }])(
  'rejects invalid responses without including private payload in the error',
  async (response) => {
    jest.mocked(request.post).mockResolvedValueOnce(response);
    await expect(
      getPrivateEmailSourceDetail({ handle: 'signed-reference' }, 'a'.repeat(24)),
    ).rejects.toThrow('EMAIL_RESPONSE_INVALID');
  },
);

it('preserves authorization and cancellation failures', async () => {
  const denied = new Error('403');
  jest.mocked(request.post).mockRejectedValueOnce(denied);
  await expect(
    getPrivateEmailSourceDetail({ handle: 'signed-reference' }, 'a'.repeat(24)),
  ).rejects.toBe(denied);
});

it('accepts only the enforced LEAF OpenAI spec and matching selection', () => {
  const spec = {
    name: 'leaf-assistant',
    label: 'LEAF',
    preset: { endpoint: 'openAI', model: 'model' },
  };
  const config = { enforce: true, list: [spec] };
  const selected = { endpoint: EModelEndpoint.openAI, spec: 'leaf-assistant', model: 'model' };
  expect(isPrivateEmailOpenAISelection('leaf', config, selected)).toBe(true);
  expect(isPrivateEmailOpenAISelection('local', config, selected)).toBe(false);
  expect(isPrivateEmailOpenAISelection('leaf', { ...config, enforce: false }, selected)).toBe(
    false,
  );
  expect(isPrivateEmailOpenAISelection('leaf', { ...config, list: [spec, spec] }, selected)).toBe(
    false,
  );
  expect(isPrivateEmailOpenAISelection('leaf', config, { ...selected, model: 'other' })).toBe(
    false,
  );
  expect(isPrivateEmailOpenAISelection('leaf', config, { ...selected, spec: 'other' })).toBe(false);
  expect(
    isPrivateEmailOpenAISelection('leaf', config, { ...selected, endpoint: EModelEndpoint.agents }),
  ).toBe(false);
  expect(
    isPrivateEmailOpenAISelection(
      'leaf',
      { ...config, list: [{ ...spec, preset: { ...spec.preset, agent_id: 'selected-agent' } }] },
      selected,
    ),
  ).toBe(false);
});
