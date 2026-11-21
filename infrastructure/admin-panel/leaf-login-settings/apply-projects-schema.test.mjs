import assert from 'node:assert/strict';
import test from 'node:test';
import { updateProjectSchema } from './apply-projects-schema.mjs';

test('adds the API FileX field without relaxing the strict project contract', () => {
  const source = `var projectSchema = z.object({
    sourceScope: z.enum(["membership_observation", "authoritative_directory"]),
    memberUserIds: z.array(z.string())
  }).strict();
  var projectsResponseSchema = z.object({projects: z.array(projectSchema)}).strict();`;
  const result = updateProjectSchema(source);
  assert.match(result, /filexEnabled: z.boolean\(\)/);
  assert.equal((result.match(/\.strict\(\)/g) ?? []).length, 2);
  assert.equal(updateProjectSchema(result), result);
});

test('refuses a bundle whose project contract cannot be identified', () => {
  assert.throws(() => updateProjectSchema('unrelated module'), /PROJECT_SCHEMA_NOT_FOUND/);
  assert.throws(
    () => updateProjectSchema('var projectSchema = z.object({}); var projectsResponseSchema = z.object({});'),
    /PROJECT_SCHEMA_CONTRACT_CHANGED/,
  );
});
