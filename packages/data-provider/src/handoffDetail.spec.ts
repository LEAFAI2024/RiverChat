import {
  leafCancelSentHandoff,
  leafPauseSentHandoff,
  leafResumeSentHandoff,
  leafReceivedHandoffDetail,
  leafClaimReceivedHandoff,
  leafSaveReceivedHandoffDraft,
  leafCompleteReceivedHandoff,
  leafSentHandoffs,
  leafSentHandoffDetail,
  leafSentHandoffResult,
  leafReviseSentHandoff,
  leafPrecreateEligibleRecipients,
  leafCreateHandoff,
} from './api-endpoints';

it('encodes the handoff ID in the received-detail path', () => {
  expect(leafReceivedHandoffDetail('id/a b')).toBe('/api/auth/leaf/handoffs/received/id%2Fa%20b');
  expect(leafClaimReceivedHandoff('id/a b')).toBe(
    '/api/auth/leaf/handoffs/received/id%2Fa%20b/claim',
  );
  expect(leafSaveReceivedHandoffDraft('id/a b')).toBe(
    '/api/auth/leaf/handoffs/received/id%2Fa%20b/drafts',
  );
  expect(leafCompleteReceivedHandoff('id/a b')).toBe(
    '/api/auth/leaf/handoffs/received/id%2Fa%20b/complete',
  );
});

it('encodes every pre-create recipient-discovery scope parameter', () => {
  expect(leafPrecreateEligibleRecipients('76/4', '11 64', 'agent&b')).toBe(
    '/api/auth/leaf/handoffs/recipients?groupId=76%2F4&workOrderId=11%2064&recipientAgentId=agent%26b',
  );
});
it('posts creation to the handoffs collection', () => {
  expect(leafCreateHandoff()).toBe('/api/auth/leaf/handoffs');
});

it('encodes sender list scope and cancellation ID', () => {
  expect(leafSentHandoffs('764', 'ab/c d')).toBe(
    '/api/auth/leaf/handoffs/sent?groupId=764&cursor=ab%2Fc%20d',
  );
  expect(leafCancelSentHandoff('id/a b')).toBe('/api/auth/leaf/handoffs/sent/id%2Fa%20b/cancel');
  expect(leafPauseSentHandoff('id/a b')).toBe('/api/auth/leaf/handoffs/sent/id%2Fa%20b/pause');
  expect(leafResumeSentHandoff('id/a b')).toBe('/api/auth/leaf/handoffs/sent/id%2Fa%20b/resume');
  expect(leafSentHandoffDetail('id/a b')).toBe('/api/auth/leaf/handoffs/sent/id%2Fa%20b');
  expect(leafSentHandoffResult('id/a b')).toBe('/api/auth/leaf/handoffs/sent/id%2Fa%20b/result');
  expect(leafReviseSentHandoff('id/a b')).toBe(
    '/api/auth/leaf/handoffs/sent/id%2Fa%20b/instruction',
  );
});
