import {
  editMentionText,
  emptyMentionDraft,
  hasVisibleMention,
  selectMentionMembers,
} from './composerMentions';

const alice = '60111111111@s.whatsapp.net';
const admin = '60222222222@lid';

test('only exact numeric source JIDs produce body tokens; source labels are never guessed', () => {
  const draft = selectMentionMembers(emptyMentionDraft(), [
    alice,
    admin,
    'Source Alice',
    'person/a',
  ]);
  expect(draft.text).toBe('@60111111111 @60222222222');
  expect(draft.mentions).toEqual([alice, admin]);
  expect(selectMentionMembers(draft, []).text).toBe('');
});

test.each([
  'x@60111111111',
  '@@60111111111',
  '_@60111111111',
  '中@60111111111',
  '@60111111111x',
  '@601111111110',
  '@60111111111_',
])('backend token boundaries reject %s', (text) =>
  expect(hasVisibleMention(text, alice)).toBe(false),
);

test.each(['@60111111111', 'Hi @60111111111!', '(@60111111111)', '\n@60111111111'])(
  'backend token boundaries accept %s',
  (text) => expect(hasVisibleMention(text, alice)).toBe(true),
);

test('multiple inserted spans survive edits and independent removal without deleting other content', () => {
  let draft = editMentionText(emptyMentionDraft(), 'Draft');
  draft = selectMentionMembers(draft, [alice, admin]);
  draft = editMentionText(draft, 'Prefix Draft @60111111111 @60222222222');
  draft = editMentionText(draft, `${draft.text} suffix`);
  draft = selectMentionMembers(draft, [admin]);
  expect(draft.text).toBe('Prefix Draft @60222222222 suffix');
  draft = selectMentionMembers(draft, []);
  expect(draft.text).toBe('Prefix Draft suffix');
});

test('a user edit touching an inserted span relinquishes deletion ownership', () => {
  let draft = selectMentionMembers(emptyMentionDraft(), [alice]);
  draft = editMentionText(draft, '(@60111111111');
  draft = editMentionText(draft, '(@60111111111)');
  expect(draft.mentions).toEqual([alice]);
  draft = editMentionText(draft, '(@60111111111)!');
  expect(selectMentionMembers(draft, []).text).toBe('()!');
  draft = selectMentionMembers(editMentionText(emptyMentionDraft(), 'Draft'), [alice]);
  draft = editMentionText(draft, 'Draft\n@60111111111');
  expect(selectMentionMembers(draft, []).text).toBe('Draft\n@60111111111');
});

test('two genuine JIDs with the same numeric token retain it until both are deselected', () => {
  const lid = '60111111111@lid';
  let draft = selectMentionMembers(emptyMentionDraft(), [alice, lid]);
  expect(draft.text).toBe('@60111111111');
  draft = selectMentionMembers(draft, [lid]);
  expect(draft.text).toBe('@60111111111');
  expect(draft.mentions).toEqual([lid]);
  expect(selectMentionMembers(draft, []).text).toBe('');
});
