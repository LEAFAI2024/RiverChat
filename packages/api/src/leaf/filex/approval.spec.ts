import {
  filexCreateFileToolName,
  hasFilexCreateFileApproval,
  hasFilexWriteApproval,
  filexWriteToolNames,
} from './approval';

const allowed = { enabled: true, ask: [...filexWriteToolNames] };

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

it('requires explicit create-file approval or an enabled wildcard that matches it', () => {
  const url = '/api/agents/chat/completions';
  expect(hasFilexCreateFileApproval({ enabled: true, ask: [filexCreateFileToolName] }, url)).toBe(
    true,
  );
  expect(hasFilexCreateFileApproval({ enabled: true, ask: ['leaf_filex_*'] }, url)).toBe(true);
  expect(hasFilexCreateFileApproval({ enabled: true, ask: ['leaf_filex_copy'] }, url)).toBe(false);
});

it('fails closed for disabled, missing, or non-chat create-file approval', () => {
  const url = '/api/agents/chat/completions';
  expect(hasFilexCreateFileApproval({ enabled: false, ask: [filexCreateFileToolName] }, url)).toBe(
    false,
  );
  expect(hasFilexCreateFileApproval(undefined, url)).toBe(false);
  expect(
    hasFilexCreateFileApproval(
      { enabled: true, ask: [filexCreateFileToolName] },
      '/api/agents/headless',
    ),
  ).toBe(false);
});
