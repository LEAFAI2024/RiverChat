import {
  getPrivateEmailSourceDetail,
  reviewPrivateEmailDraft,
  isPrivateEmailOpenAISelection,
  formatPrivateEmailSentResult,
  parsePrivateEmailSentResult,
  privateEmailSourcePreviewUrl,
  readPrivateEmailSourcePreview,
  privateEmailSentPreviewUrl,
  readPrivateEmailSentPreview,
} from './private-email';
import { EModelEndpoint } from './schemas';
import { Time } from './config';
import request from './request';

jest.mock('./request', () => ({
  __esModule: true,
  default: { post: jest.fn() },
}));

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
  source: {
    sourceId: 'email:v1:signed',
    sourceRevision: 'email-rev:v1:signed',
  },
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
  const selected = {
    endpoint: EModelEndpoint.openAI,
    spec: 'leaf-assistant',
    model: 'model',
  };
  expect(isPrivateEmailOpenAISelection('leaf', config, selected)).toBe(true);
  expect(isPrivateEmailOpenAISelection('local', config, selected)).toBe(false);
  expect(isPrivateEmailOpenAISelection('leaf', { ...config, enforce: false }, selected)).toBe(
    false,
  );
  expect(isPrivateEmailOpenAISelection('leaf', { ...config, list: [spec, spec] }, selected)).toBe(
    false,
  );
  expect(
    isPrivateEmailOpenAISelection('leaf', config, {
      ...selected,
      model: 'other',
    }),
  ).toBe(false);
  expect(
    isPrivateEmailOpenAISelection('leaf', config, {
      ...selected,
      spec: 'other',
    }),
  ).toBe(false);
  expect(
    isPrivateEmailOpenAISelection('leaf', config, {
      ...selected,
      endpoint: EModelEndpoint.agents,
    }),
  ).toBe(false);
  expect(
    isPrivateEmailOpenAISelection(
      'leaf',
      {
        ...config,
        list: [{ ...spec, preset: { ...spec.preset, agent_id: 'selected-agent' } }],
      },
      selected,
    ),
  ).toBe(false);
});

it('round-trips only an accepted, valid Sent result to a same-app preview URL', () => {
  const sent = {
    folder: 'INBOX.Sent',
    uid: '42',
    uidValidity: '12',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 1,
  };
  const reference = formatPrivateEmailSentResult(sent);
  expect(parsePrivateEmailSentResult('EMAIL_SEND_ACCEPTED\n' + reference)).toEqual(sent);
  expect(parsePrivateEmailSentResult('EMAIL_SEND_OUTCOME_UNCERTAIN\n' + reference)).toBeUndefined();
  expect(
    parsePrivateEmailSentResult(
      'EMAIL_SEND_ACCEPTED\n' + reference.replace('"42"', '"4294967296"'),
    ),
  ).toBeUndefined();
  const url = new URL(privateEmailSentPreviewUrl(sent), 'https://app.example.test');
  expect(url.pathname).toBe('/email');
  expect(url.origin).toBe('https://app.example.test');
  expect(readPrivateEmailSentPreview(url.hash)).toEqual(sent);
  expect(readPrivateEmailSentPreview('#sent=%')).toBeUndefined();
  expect(readPrivateEmailSentPreview(url.hash.replace('42', '4294967296'))).toBeUndefined();
});

it('round-trips a validated source email link', () => {
  const source = {
    folder: 'INBOX',
    uid: '42',
    uidValidity: '12',
    mailboxId: 'a'.repeat(24),
    mailboxRevision: 2,
  };
  const url = new URL(privateEmailSourcePreviewUrl(source), 'https://app.example.test');
  expect(url.pathname).toBe('/email');
  expect(readPrivateEmailSourcePreview(url.hash)).toEqual(source);
  expect(readPrivateEmailSourcePreview('#source=%')).toBeUndefined();
  expect(readPrivateEmailSourcePreview(url.hash.replace('42', '4294967296'))).toBeUndefined();
});

it('prepares only an edit bound to the exact source revision', async () => {
  const input = {
    draft: {
      folder: 'Drafts',
      mailboxId: 'a'.repeat(24),
      mailboxRevision: 1,
      projectId: null,
      conversationId: 'c1',
      uid: 1,
      uidValidity: 2,
    },
    revision: 'b'.repeat(64),
    edit: {
      to: ['person@example.test'],
      cc: [],
      subject: 'Subject',
      text: 'Body',
    },
  };
  const response = {
    sourceRevision: input.revision,
    editedRevision: 'c'.repeat(64),
  };
  jest.mocked(request.post).mockResolvedValueOnce(response);
  await expect(reviewPrivateEmailDraft(input)).resolves.toEqual(response);
  expect(request.post).toHaveBeenLastCalledWith(
    '/api/auth/leaf/email/private/drafts/preview/review',
    input,
  );
  jest.mocked(request.post).mockResolvedValueOnce({ ...response, sourceRevision: 'd'.repeat(64) });
  await expect(reviewPrivateEmailDraft(input)).rejects.toThrow('EMAIL_DRAFT_STALE');
  jest.mocked(request.post).mockResolvedValueOnce({ ...response, editedRevision: 'bad' });
  await expect(reviewPrivateEmailDraft(input)).rejects.toThrow();
});
