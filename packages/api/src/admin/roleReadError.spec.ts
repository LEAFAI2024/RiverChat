import type { Response } from 'express';
import { FoundationError } from '../leaf/foundation/types';
import { sendRoleReadError } from './roleReadError';

it.each([
  ['LEAF_ROLE_SCOPE_SESSION_INVALID', 401, 'SESSION_INVALID'],
  ['LEAF_ROLE_SCOPE_IDENTITY_INVALID', 403, 'LEAF_AUTHORIZATION_FAILED'],
  ['LEAF_ROLE_SCOPE_IDENTITY_CHANGED', 403, 'LEAF_AUTHORIZATION_FAILED'],
] as const)('maps %s to safe auth error', (code, status, output) => {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    send: jest.fn(),
  } as unknown as Response;
  sendRoleReadError(res, new FoundationError(code));
  expect(res.status).toHaveBeenCalledWith(status);
  expect(res.json).toHaveBeenCalledWith({
    success: false,
    error_code: output,
    write_allowed: false,
  });
});

it.each([
  new FoundationError('LEAF_ROLE_SCOPE_UNAVAILABLE'),
  new Error('sensitive database error'),
])('does not turn operational failures into authentication errors or expose details', (error) => {
  const res = {
    status: jest.fn().mockReturnThis(),
    json: jest.fn(),
    send: jest.fn(),
  } as unknown as Response;
  sendRoleReadError(res, error);
  expect(res.status).toHaveBeenCalledWith(500);
  expect(res.send).toHaveBeenCalledWith({ message: 'Failed to retrieve role' });
});
