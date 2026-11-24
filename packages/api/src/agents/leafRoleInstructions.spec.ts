import {
  LEAF_MASTER_ROLE_INSTRUCTIONS,
  LEAF_STAFF_ROLE_INSTRUCTIONS,
} from './leafRoleInstructions';

it.each([
  ['Master', LEAF_MASTER_ROLE_INSTRUCTIONS],
  ['Staff', LEAF_STAFF_ROLE_INSTRUCTIONS],
])('%s role guidance stays English and separate from communication transport', (_role, prompt) => {
  expect(prompt).not.toMatch(/[\u3400-\u9fff]/u);
  expect(prompt).not.toMatch(/JSON|#DM|OpenIM|tool_search|Capability Hub/i);
});
