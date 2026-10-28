import { strict as assert } from 'node:assert';
import { test } from 'node:test';
import {
  isRcSelectionValid,
  parseRcAccountsResponse,
  rcAccountLabel,
  resolveRcChoice,
} from '../client/src/components/Leaf/rcAccountChoice.ts';

const session = { accountId: 'user-1', generation: 1 };
const first = {
  id: 'RC003',
  projectId: 'P1',
  projectName: 'Hillcrest',
  version: 2,
};
const second = { id: 'RC008', projectId: 'P1', projectName: null, version: 5 };

test('same-site accounts have distinct labels and select the actual version', () => {
  const state = { status: 'ready', session, accounts: [first, second] };
  assert.equal(rcAccountLabel(first), 'Hillcrest · RC003');
  assert.equal(rcAccountLabel(second), 'P1 · RC008');
  assert.equal(rcAccountLabel({ ...second, projectId: '' }), 'RC008');
  assert.equal(resolveRcChoice(state, 'RC008'), second);
  assert.equal(
    resolveRcChoice({ status: 'ready', session, accounts: [{ ...first, projectId: '' }] }, 'RC003'),
    undefined,
  );
});

test('response mapping distinguishes empty, rejected, unavailable and conflicting results', () => {
  assert.deepEqual(parseRcAccountsResponse(200, { ok: true, value: [] }, session), {
    status: 'ready',
    accounts: [],
    session,
  });
  assert.deepEqual(parseRcAccountsResponse(200, { ok: true, value: [first] }, session), {
    status: 'ready',
    accounts: [first],
    session,
  });
  assert.equal(parseRcAccountsResponse(401, {}, session).status, 'unauthenticated');
  assert.equal(parseRcAccountsResponse(403, {}, session).status, 'forbidden');
  assert.equal(
    parseRcAccountsResponse(503, { error: 'RC_ACCESS_UNAVAILABLE' }, session).status,
    'unavailable',
  );
  assert.equal(
    parseRcAccountsResponse(409, { error: 'RC_ASSIGNMENT_CHANGED' }, session).status,
    'conflict',
  );
  assert.equal(
    parseRcAccountsResponse(200, { ok: true, value: [first, first] }, session).status,
    'unavailable',
  );
  assert.equal(
    parseRcAccountsResponse(
      200,
      {
        ok: true,
        value: [{ ...first, version: 1.5 }],
      },
      session,
    ).status,
    'unavailable',
  );
});

test('stale or unknown selections and ambiguous or invalid versions are rejected', () => {
  assert.equal(resolveRcChoice({ status: 'conflict' }, 'RC003'), undefined);
  assert.equal(resolveRcChoice({ status: 'unavailable' }, 'RC003'), undefined);
  assert.equal(resolveRcChoice({ status: 'unauthenticated' }, 'RC003'), undefined);
  assert.equal(resolveRcChoice({ status: 'forbidden' }, 'RC003'), undefined);
  assert.equal(resolveRcChoice({ status: 'loading' }, 'RC003'), undefined);
  assert.equal(resolveRcChoice({ status: 'ready', session, accounts: [] }, 'RC003'), undefined);
  assert.equal(
    resolveRcChoice({ status: 'ready', session, accounts: [first] }, 'other'),
    undefined,
  );
  assert.equal(
    resolveRcChoice({ status: 'ready', session, accounts: [first, first] }, 'RC003'),
    undefined,
  );
  assert.equal(
    resolveRcChoice({ status: 'ready', session, accounts: [{ ...first, version: -1 }] }, 'RC003'),
    undefined,
  );
});

test('a refreshed assignment requires an explicit new selection', () => {
  const selection = { rcId: first.id, assignmentVersion: first.version, session };
  assert.equal(isRcSelectionValid({ status: 'conflict' }, selection, session), false);
  assert.equal(
    isRcSelectionValid(
      { status: 'ready', session, accounts: [{ ...first, version: 3 }] },
      selection,
      session,
    ),
    false,
  );
  assert.equal(
    isRcSelectionValid(
      { status: 'ready', session, accounts: [{ ...first, version: 3 }] },
      { ...selection, assignmentVersion: 3 },
      session,
    ),
    true,
  );
});

test('an account or session generation change invalidates an otherwise identical selection', () => {
  const selection = { rcId: first.id, assignmentVersion: first.version, session };
  const state = { status: 'ready', session, accounts: [first] };
  assert.equal(isRcSelectionValid(state, selection, session), true);
  assert.equal(isRcSelectionValid(state, selection, null), false);
  assert.equal(isRcSelectionValid(state, selection, { ...session, generation: 2 }), false);
  assert.equal(isRcSelectionValid(state, selection, { ...session, accountId: 'user-2' }), false);
});
