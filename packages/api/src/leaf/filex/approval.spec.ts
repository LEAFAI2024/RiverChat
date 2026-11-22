import {
  hasFilexWriteApproval,
  filexWriteToolNames,
  filexActionApprovalSatisfied,
} from './approval';

const allowed = { enabled: true, ask: [...filexWriteToolNames] };

it('permits requested file creation without an extra approval while retaining other write gates', () => {
  expect(filexActionApprovalSatisfied('create', false)).toBe(true);
  for (const operation of ['copy', 'move', 'delete', 'create_folder']) {
    expect(filexActionApprovalSatisfied(operation, false)).toBe(false);
    expect(filexActionApprovalSatisfied(operation, true)).toBe(true);
  }
});

it('requires the existing approval policy to list every FileX write tool', () => {
  expect(hasFilexWriteApproval(allowed, '/api/agents/chat/completions')).toBe(true);
  expect(
    hasFilexWriteApproval(
      { enabled: true, ask: filexWriteToolNames.slice(0, 2) },
      '/api/agents/chat/completions',
    ),
  ).toBe(false);
  expect(
    hasFilexWriteApproval({ ...allowed, enabled: false }, '/api/agents/chat/completions'),
  ).toBe(false);
});

it('does not authorize writes outside the interactive Agent chat route', () => {
  expect(hasFilexWriteApproval(allowed, '/api/agents/chat')).toBe(false);
  expect(hasFilexWriteApproval(allowed, '/api/agents/chat/completions/other')).toBe(true);
  expect(hasFilexWriteApproval(allowed, '/api/agents/headless')).toBe(false);
});
