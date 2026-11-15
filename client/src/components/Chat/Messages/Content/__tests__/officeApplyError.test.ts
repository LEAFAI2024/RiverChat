import { officeApplyErrorCode } from '../officeAssistant';

describe('office apply diagnostics', () => {
  it('retains known failure codes and rejects untrusted content', () => {
    expect(officeApplyErrorCode('SELECTION_CHANGED')).toBe('SELECTION_CHANGED');
    expect(officeApplyErrorCode('SELECTION_REVISION_CHANGED')).toBe('SELECTION_REVISION_CHANGED');
    expect(officeApplyErrorCode('HISTORY_CHECKPOINT_FAILED')).toBe('HISTORY_CHECKPOINT_FAILED');
    expect(officeApplyErrorCode('EDITOR_WRITE_FAILED')).toBe('EDITOR_WRITE_FAILED');
    expect(officeApplyErrorCode('private document content')).toBe('UNKNOWN_APPLY_FAILURE');
    expect(officeApplyErrorCode({ code: 'SELECTION_CHANGED' })).toBe('UNKNOWN_APPLY_FAILURE');
  });
});
