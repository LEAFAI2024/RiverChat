import { createStore } from 'jotai';
import {
  beginLeafSession,
  captureLeafSession,
  lockActiveLeafSession,
} from '~/data-provider/Leaf/session';
import { emailIntentAtom, matchesEmailIntent } from './intent';

it('binds Email intent to the account, session, pane and draft without persistence', () => {
  beginLeafSession('email-owner');
  const store = createStore();
  const token = Symbol('draft');
  expect(store.get(emailIntentAtom)).toBeNull();
  const intent = { ...captureLeafSession('email-owner'), index: 0, draftToken: token };
  store.set(emailIntentAtom, intent);
  expect(matchesEmailIntent(intent, 'email-owner', 0, token)).toBe(true);
  expect(matchesEmailIntent(intent, 'another-owner', 0, token)).toBe(false);
  expect(matchesEmailIntent(intent, 'email-owner', 1, token)).toBe(false);
  expect(matchesEmailIntent(intent, 'email-owner', 0, Symbol('new draft'))).toBe(false);
  lockActiveLeafSession();
  expect(matchesEmailIntent(intent, 'email-owner', 0, token)).toBe(false);
  beginLeafSession('email-owner');
  expect(matchesEmailIntent(intent, 'email-owner', 0, token)).toBe(false);
  lockActiveLeafSession();
});
