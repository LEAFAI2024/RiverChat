import { bootstrapSQL } from './migration';

describe('Foundation bootstrap schema', () => {
  it('creates tenant-scoped Project assistant assignments and records schema version 11', () => {
    expect(bootstrapSQL).toContain(
      'CREATE TABLE IF NOT EXISTS leaf_foundation.project_assistant_assignments',
    );
    expect(bootstrapSQL).toContain(
      'CREATE TABLE IF NOT EXISTS leaf_foundation.project_assistant_assignment_events',
    );
    expect(bootstrapSQL).toContain(
      'PRIMARY KEY (tenant_id, group_id, river_user_id, assistant_id)',
    );
    expect(bootstrapSQL).toContain('CHECK (NOT enabled OR assigned)');
    expect(bootstrapSQL).toContain('INSERT INTO leaf_foundation.migrations (version) VALUES (11)');
  });

  it('creates native-scope bindings with scope and provenance constraints at version 12', () => {
    expect(bootstrapSQL).toContain(
      'CREATE TABLE IF NOT EXISTS leaf_foundation.native_scope_bindings',
    );
    expect(bootstrapSQL).toContain(
      'CREATE TABLE IF NOT EXISTS leaf_foundation.native_scope_events',
    );
    expect(bootstrapSQL).toContain("scope_kind IN ('tenant','absent')");
    expect(bootstrapSQL).toContain("registration_source IN ('verified_login','reviewed_legacy')");
    expect(bootstrapSQL).toContain('INSERT INTO leaf_foundation.migrations (version) VALUES (12)');
  });
});
