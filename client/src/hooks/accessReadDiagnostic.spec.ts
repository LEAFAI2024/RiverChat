import { accessReadRequestId } from './accessReadDiagnostic';

const id = '034b75fe-2f8b-4b00-b110-a65be6452745';
test('returns the actual request ID from a failed roles or user request', () => {
  expect(accessReadRequestId([{ config: { url: '/api/roles/USER' }, response: { headers: { 'x-request-id': id } } }])).toBe(id);
  expect(accessReadRequestId([{ config: { url: '/api/user' }, response: { headers: { 'x-request-id': id } } }])).toBe(id);
});
test('does not invent IDs for network or unrelated failures', () => {
  expect(accessReadRequestId([new Error('network')])).toBeUndefined();
  expect(accessReadRequestId([{ config: { url: '/api/auth/refresh' }, response: { headers: { 'x-request-id': id } } }])).toBeUndefined();
  expect(accessReadRequestId([{ config: { url: '/api/user' }, response: { headers: { 'x-request-id': 'untrusted' } } }])).toBeUndefined();
});
