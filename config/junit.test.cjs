const assert = require('node:assert/strict');
const test = require('node:test');
const { validateOutputPath } = require('./junit.cjs');

test('accepts a regular XML report path', () => {
  assert.equal(
    validateOutputPath('C:\\Temp\\librechat-junit.xml'),
    'C:\\Temp\\librechat-junit.xml',
  );
});

test('rejects Windows reserved names as filenames or path components', () => {
  for (const outputPath of [
    'NUL',
    'nul.xml',
    'C:\\Temp\\AUX.log',
    'reports\\COM1\\junit.xml',
    'LPT3. ',
  ]) {
    assert.throws(() => validateOutputPath(outputPath), /Windows reserved name/);
  }
});
