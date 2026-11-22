import type { WorkspacePort } from './tools';
import { createWorkspaceTools, masterWorkspaceInstructions } from './tools';
import { WorkspaceError } from './service';

describe('Master workspace instructions', () => {
  it('keeps workspace dispatch separate from internal agent messaging', () => {
    expect(masterWorkspaceInstructions).toContain(
      "For work organized in the owner's ordinary chat windows",
    );
    expect(masterWorkspaceInstructions).toContain('When dispatching work to a window');
    expect(masterWorkspaceInstructions).not.toContain(
      'Cross-employee communication requires the separate authorized Message Board/PMS workflow.',
    );
    expect(masterWorkspaceInstructions).not.toContain(
      'Delegate actual business work to the selected window.',
    );
  });
});

describe('Master common workspace capability', () => {
  it('returns a typed failure without exposing backend exception content', async () => {
    const port: WorkspacePort = async () => {
      throw new Error('credential-secret SQL details');
    };
    const [tool] = createWorkspaceTools(port, 4000);
    const output = await tool.invoke({ operation: 'list' });
    expect(JSON.parse(output)).toEqual({ ok: false, error: { code: 'WORKSPACE_UNAVAILABLE' } });
    expect(output).not.toContain('credential-secret');
  });
  it('reports denied access as failure', async () => {
    const [tool] = createWorkspaceTools(async () => {
      throw new WorkspaceError('WINDOW_AGENT_FORBIDDEN', 403);
    }, 4000);
    expect(JSON.parse(await tool.invoke({ operation: 'list' }))).toEqual({
      ok: false,
      error: { code: 'WINDOW_AGENT_FORBIDDEN' },
    });
  });
  it('does not silently trim an oversized window list into a successful answer', async () => {
    const [tool] = createWorkspaceTools(async () => ({ description: 'x'.repeat(5000) }), 4000);
    expect(JSON.parse(await tool.invoke({ operation: 'list' }))).toMatchObject({
      ok: false,
      error: { code: 'WORKSPACE_RESULT_TOO_LARGE' },
    });
  });
});
