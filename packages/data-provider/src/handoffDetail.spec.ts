import { leafReceivedHandoffDetail } from './api-endpoints';

it('encodes the handoff ID in the received-detail path', () => {
  expect(leafReceivedHandoffDetail('id/a b')).toBe('/api/auth/leaf/handoffs/received/id%2Fa%20b');
});
