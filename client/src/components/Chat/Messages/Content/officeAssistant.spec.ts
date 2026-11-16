import { canApplyOfficeResponse, canApplyOfficeText } from './officeAssistant';

it('accepts complete spreadsheet edits up to 1,000 cells and rejects larger ranges', () => {
  const values = Array.from({ length: 100 }, (_, row) =>
    Array.from({ length: 10 }, (_, column) => `R${row + 1}C${column + 1}`),
  );
  const target = {
    kind: 'spreadsheet' as const,
    sheet: 'Checklist',
    range: '$A$1:$J$100',
    cellCount: 1000,
    captureRevision: 1,
    contextComplete: true,
    values,
    formulas: Array.from({ length: 100 }, () => Array.from({ length: 10 }, () => '')),
  };
  const response = Array.from({ length: 100 }, (_, row) =>
    Array.from({ length: 10 }, (_, column) => `Updated R${row + 1}C${column + 1}`).join('\t'),
  ).join('\n');

  expect(canApplyOfficeResponse(target)).toBe(true);
  expect(canApplyOfficeText(target, response)).toBe(true);
  expect(
    canApplyOfficeResponse({ ...target, cellCount: 1001, contextComplete: false }),
  ).toBe(false);
});
